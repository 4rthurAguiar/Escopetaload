/**
 * Service worker: fila de downloads paralelos. Cria cada job no backend, acompanha o SSE, atualiza badge e dispara o
 * download. Roda aqui (e não no popup) para o download continuar se o popup for fechado. Também hospeda o sniffer.
 */

import { getCookiesNetscape } from './cookies';
import { recordHistory } from './history';
import { audioOnlyFor, matchSiteRule, resolveDownloadFilename } from './naming';
import { getJobs, getMedia, registerSniffer, sameMedia, serial, updateBadge } from './sniffer';
import { readSse } from './sse';
import {
  PRESETS, TERMINAL, YOUTUBE_THROTTLE, getBackendUrl,
  type BgMessage, type JobEvent, type JobState, type MediaItem, type Quality, type SiteRule, type Sound, type StartMessage,
} from './types';
import { hostname, isInstagramUrl, isValidUrl, isYoutubeUrl } from './validators';

registerSniffer();

// Barra lateral escolhida no popup: o clique no ícone abre o painel em vez do popup (vale a cada início do worker)
void chrome.storage.local.get('dockMode')
  .then(({ dockMode }) => chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: dockMode === 'sidebar' }))
  .catch(() => {}); // navegador sem sidePanel completo: segue só com o popup

// Clique direito num vídeo, áudio, link ou na página. Criados na instalação/atualização: o Chrome os guarda
if (chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'escopeta-download', title: 'Baixar com EscopetaLoad', contexts: ['video', 'audio', 'link', 'page'] });
      chrome.contextMenus.create({ id: 'escopeta-audio', title: 'Baixar áudio (MP3) com EscopetaLoad', contexts: ['video', 'audio', 'link', 'page'] });
    });
  });
  chrome.contextMenus.onClicked.addListener((info, tab) => void fromContextMenu(info, tab));
}
chrome.commands?.onCommand.addListener((command) => {
  if (command === 'download-main') void downloadMain();
});

// Um por download em andamento: Cancelar interrompe o fetch do SSE daquele job e de nenhum outro
const controllers = new Map<string, AbortController>();

chrome.runtime.onMessage.addListener((msg: BgMessage) => {
  if (msg?.type === 'start') void run(crypto.randomUUID(), msg);
  else if (msg?.type === 'cancel') void cancel(msg.id);
  else if (msg?.type === 'retry') void retry(msg.id);
  else if (msg?.type === 'dismiss') {
    void editJobs((jobs) => {
      if (jobs[msg.id] && TERMINAL.includes(jobs[msg.id].status)) delete jobs[msg.id]; // ativo só sai cancelando
    });
  } else if (msg?.type === 'clearCompleted') {
    void editJobs((jobs) => {
      for (const job of Object.values(jobs)) if (job.status === 'completed') delete jobs[job.id];
    });
  }
});

/** Lê-altera-grava "jobs" na fila do sniffer: SSEs paralelos nunca sobrescrevem a atualização um do outro. */
function editJobs(edit: (jobs: Record<string, JobState>) => void): Promise<void> {
  return serial(async () => {
    const jobs = await getJobs();
    edit(jobs);
    // Cada chamada de API da extensão também reinicia o timer de inatividade do service worker
    await chrome.storage.session.set({ jobs });
    await updateBadge();
  });
}

const patchJob = (id: string, patch: Partial<JobState>) =>
  editJobs((jobs) => {
    if (jobs[id]) jobs[id] = { ...jobs[id], ...patch };
  });

async function cancel(id: string): Promise<void> {
  controllers.get(id)?.abort(); // antes de gravar: run() não grava mais nada depois do abort
  let jobId: string | undefined;
  await editJobs((jobs) => {
    const job = jobs[id];
    if (!job || TERMINAL.includes(job.status)) return;
    jobId = job.jobId;
    jobs[id] = { ...job, status: 'cancelled', message: 'Cancelado' };
  });
  if (jobId) await deleteJob(jobId);
}

async function retry(id: string): Promise<void> {
  const job = (await getJobs())[id];
  if (job?.request && (job.status === 'error' || job.status === 'cancelled')) await run(id, job.request);
}

/** DELETE no backend: cancela de verdade (inclusive o FFmpeg) ou descarta o job; offline não importa aqui. */
async function deleteJob(jobId: string): Promise<void> {
  await fetch(`${await getBackendUrl()}/api/downloads/${jobId}`, { method: 'DELETE' }).catch(() => {});
}

let creatingOffscreen: Promise<void> | undefined; // downloads paralelos iniciando juntos criam um documento só

/** Toca um efeito no documento offscreen (o service worker não tem Audio); som nunca quebra um download. */
async function playSound(sound: Sound): Promise<void> {
  try {
    const { soundEnabled } = (await chrome.storage.local.get('soundEnabled')) as { soundEnabled?: boolean };
    if (soundEnabled === false || !chrome.offscreen) return;
    creatingOffscreen ??= (async () => {
      if (await chrome.offscreen.hasDocument?.()) return;
      await chrome.offscreen.createDocument({
        url: 'offscreen/offscreen.html', reasons: ['AUDIO_PLAYBACK'],
        justification: 'Tocar efeitos sonoros de início e conclusão de download',
      }).catch(() => {}); // já existe (outro contexto criou antes)
    })().finally(() => (creatingOffscreen = undefined));
    await creatingOffscreen;
    await chrome.runtime.sendMessage({ type: 'playSound', sound } satisfies BgMessage);
  } catch {
    // sem receptor ou API indisponível: segue sem som
  }
}

function notify(title: string, message: string): void {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon-128.png', title, message: message || ' ' });
}

async function errorDetail(res: Response): Promise<string> {
  try {
    const { detail } = await res.json();
    if (typeof detail === 'string') return detail;
  } catch {
    // corpo não-JSON
  }
  return `HTTP ${res.status}`;
}

type Watcher = {
  onEvent: (event: JobEvent) => Promise<void>;
  signal: AbortSignal;
  gen: number; // conexão compartilhada mais recente quando o job passou a ser seguido
  last?: string; // último evento já gravado: snapshot repetido não vira gravação
  resolve: (event: JobEvent | undefined) => void;
  reject: (err: unknown) => void;
};
// jobId do backend → run() que espera por ele
const watchers = new Map<string, Watcher>();
let shared: AbortController | undefined; // o SSE único da fila
let generation = 0;
let legacy = false; // backend da Fase 2 sem /api/downloads/events: um SSE por job, como antes

function closeShared(): void {
  shared?.abort();
  shared = undefined; // um job novo já abre outra conexão, sem esperar esta terminar de fechar
}

/**
 * Segue um job até o estado terminal pelo SSE único da fila: o Chrome só abre 6 conexões HTTP/1.1 por origem, e um
 * SSE por download travaria Cancelar, novos downloads e o probe com a fila cheia.
 */
function follow(base: string, jobId: string, signal: AbortSignal, onEvent: Watcher['onEvent']): Promise<JobEvent | undefined> {
  if (legacy) return followOne(base, jobId, signal, onEvent);
  return new Promise((resolve, reject) => {
    watchers.set(jobId, { onEvent, signal, gen: generation, resolve, reject });
    signal.addEventListener('abort', () => {
      watchers.delete(jobId);
      reject(signal.reason);
      if (!watchers.size) closeShared();
    });
    void ensureEventStream(base);
  });
}

/** Backend antigo: o SSE do próprio job. */
async function followOne(base: string, jobId: string, signal: AbortSignal, onEvent: Watcher['onEvent']): Promise<JobEvent | undefined> {
  const stream = await fetch(`${base}/api/downloads/${jobId}/events`, { signal });
  if (!stream.ok || !stream.body) throw new Error(await errorDetail(stream));
  let last: JobEvent | undefined;
  for await (const event of readSse(stream.body)) {
    last = event;
    await onEvent(event);
  }
  return last;
}

/** Abre o SSE único se ainda não houver um; reconecta enquanto houver jobs sendo seguidos. */
async function ensureEventStream(base: string): Promise<void> {
  if (shared) return;
  const controller = (shared = new AbortController());
  const gen = ++generation;
  const seen = new Set<string>();
  try {
    const res = await fetch(`${base}/api/downloads/events`, { signal: controller.signal });
    if (res.status === 404 || res.status === 405) {
      legacy = true;
      for (const [jobId, w] of watchers) {
        watchers.delete(jobId);
        followOne(base, jobId, w.signal, w.onEvent).then(w.resolve, w.reject);
      }
      return;
    }
    if (!res.ok || !res.body) throw new Error(await errorDetail(res));
    for await (const { jobs } of readSse<{ jobs: Record<string, JobEvent> }>(res.body)) {
      for (const [jobId, event] of Object.entries(jobs)) {
        seen.add(jobId);
        const w = watchers.get(jobId);
        const json = JSON.stringify(event);
        if (!w || w.last === json) continue;
        w.last = json;
        await w.onEvent(event);
        if (!TERMINAL.includes(event.status)) continue;
        watchers.delete(jobId);
        w.resolve(event);
        if (!watchers.size) closeShared();
      }
    }
    // O backend fecha quando tudo terminou. Job que já existia quando esta conexão abriu e não apareceu sumiu do
    // backend (reiniciado): erro em vez de ficar preso; os criados durante a conexão seguem na próxima
    for (const [jobId, w] of watchers) {
      if (w.gen >= gen || seen.has(jobId)) continue;
      watchers.delete(jobId);
      w.reject(new Error('Conexão com o backend interrompida.'));
    }
  } catch (err) {
    if (controller.signal.aborted) return; // fechado por não haver mais o que seguir
    // Backend caiu no meio: os jobs seguidos viram erro (Repetir resolve), nada fica "baixando" para sempre
    for (const [jobId, w] of watchers) {
      watchers.delete(jobId);
      w.reject(err);
    }
  } finally {
    if (shared === controller) shared = undefined;
  }
  if (watchers.size) void ensureEventStream(base);
}

async function run(id: string, request: StartMessage): Promise<void> {
  const {
    url, quality, useCookies, startTime, endTime, headers, directMedia,
    container, audioLangs, preferOriginalAudio, subtitles, subtitleLangs, throttleRate, title, thumbnail,
  } = request;
  const controller = new AbortController();
  controllers.set(id, controller);
  const { signal } = controller;
  // Depois de Cancelar nada mais é gravado: o "cancelled" não pode virar progresso ou erro
  const setState = (patch: Partial<JobState>) => (signal.aborted ? Promise.resolve() : patchJob(id, patch));
  void playSound('cock');
  const base = await getBackendUrl();
  let jobId: string | undefined;

  try {
    // Repetir reaproveita o id: a entrada é trocada inteira (sem jobId, erro ou downloadId do anterior).
    // Título/thumbnail são a prévia do popup; o título final do backend (evento SSE) substitui o do card
    await editJobs((jobs) => {
      jobs[id] = { id, createdAt: Date.now(), request, title, thumbnail, status: 'queued', percent: 0, message: 'Enviando para o backend...' };
    });
    if (startTime !== undefined || endTime !== undefined) {
      // Backend antigo ignora start_time/end_time e baixaria o vídeo inteiro em silêncio
      const health = await (await fetch(`${base}/api/health`)).json().catch(() => ({}));
      if (health?.clip !== true) {
        throw new Error('O backend conectado não suporta recorte de trecho. Atualize ou reinicie o backend.');
      }
    }
    // Mídia do sniffer: o Referer é a página, cujos cookies somam aos do CDN
    const cookies_netscape = useCookies ? await getCookiesNetscape(url, headers?.Referer) : undefined;

    const created = await fetch(`${base}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // JSON.stringify omite campos undefined: start_time/end_time só vão quando definidos
      body: JSON.stringify({
        url, quality, cookies_netscape, start_time: startTime, end_time: endTime, headers, direct_media: directMedia || undefined,
        // Valores padrão também ficam de fora: o backend já assume mp4, sem legendas e sem limite
        container: container === 'mkv' ? container : undefined,
        audio_langs: audioLangs?.length ? audioLangs : undefined,
        prefer_original_audio: preferOriginalAudio || undefined,
        subtitles: subtitles || undefined,
        subtitle_langs: subtitles && subtitleLangs?.length ? subtitleLangs : undefined,
        throttle_rate: throttleRate || undefined,
      }),
    });
    if (!created.ok) throw new Error(await errorDetail(created));
    jobId = (await created.json()).job_id as string;
    // Cancelado durante o POST (sem signal nele para o jobId não se perder): o job recém-criado também sai
    if (signal.aborted) return void (await deleteJob(jobId));
    await setState({ jobId });

    const last = await follow(base, jobId, signal, setState);

    if (last?.status === 'completed') {
      const sourceUrl = request.sourceUrl ?? headers?.Referer;
      const host = hostname(sourceUrl ?? url);
      const { defaultSubfolder, siteRules } = (await chrome.storage.local.get(['defaultSubfolder', 'siteRules'])) as {
        defaultSubfolder?: string; siteRules?: SiteRule[];
      };
      const filename = resolveDownloadFilename({
        backendFilename: last.filename, title: last.title ?? title, channel: last.channel, host, quality,
        customName: request.customName, rule: matchSiteRule(siteRules ?? [], host), defaultSubfolder,
      });
      const file = { url: `${base}/api/downloads/${jobId}/file` };
      // Nome recusado pelo Chrome (caractere ou caminho inválido): baixa com o nome do backend, nunca perde o arquivo
      const downloadId = await chrome.downloads.download(filename ? { ...file, filename } : file)
        .catch((err) => (filename ? chrome.downloads.download(file) : Promise.reject(err)));
      await setState({ downloadId });
      void playSound('fire');
      notify('Download concluído', last.title ?? last.filename ?? '');
      // Falha do histórico (ex.: storage cheio) não pode virar erro de um download que já terminou
      await recordHistory({
        id, url, sourceUrl, host, thumbnail, filename: last.filename, quality, downloadId,
        title: last.title ?? title ?? last.filename ?? url, completedAt: Date.now(), request,
      }).catch(() => {});
    } else if (last?.status === 'error') {
      notify('Erro no download', last.error ?? last.message);
    } else if (last?.status !== 'cancelled') {
      throw new Error('Conexão com o backend interrompida.');
    }
  } catch (err) {
    if (signal.aborted) return; // Cancelar: o estado "cancelled" já foi gravado, sem notificação de erro
    const message = (err as Error).message;
    const error = /failed to fetch|network/i.test(message) ? 'Backend offline ou inacessível.' : message;
    await setState({ status: 'error', percent: 0, message: 'Erro no download', error });
    notify('Erro no download', error);
  } finally {
    if (controllers.get(id) === controller) controllers.delete(id); // Repetir pode já ter posto outro
  }
}

/**
 * Pedido de download montado com as preferências salvas no popup (menu de contexto e atalho não abrem o popup).
 * `page` é a aba de origem da mídia; `media`, a captura do sniffer com os headers do site.
 */
async function startMessageFromPrefs(url: string, page?: string, media?: MediaItem, override?: Quality): Promise<StartMessage> {
  const p = (await chrome.storage.local.get([
    'quality', 'useCookies', 'container', 'audioLangs', 'preferOriginalAudio', 'subtitles', 'subtitleLangs',
    'throttleYoutube', 'audioOnlySites', 'siteRules',
  ])) as {
    quality?: string; useCookies?: boolean; container?: string; audioLangs?: string[]; preferOriginalAudio?: boolean;
    subtitles?: boolean; subtitleLangs?: string[]; throttleYoutube?: boolean; audioOnlySites?: string[]; siteRules?: SiteRule[];
  };
  const sourceUrl = page && isValidUrl(page) ? page : undefined;
  const audioOnly = [url, sourceUrl].some((u) => u && audioOnlyFor(hostname(u), p.audioOnlySites ?? [], p.siteRules ?? []));
  return {
    type: 'start',
    url,
    title: hostname(url),
    sourceUrl,
    quality: override ?? (audioOnly ? 'audio' : PRESETS.includes(p.quality ?? '') ? p.quality! : 'best'),
    useCookies: !!p.useCookies, // sem a permissão opcional getCookiesNetscape não lê nada
    headers: media?.headers,
    directMedia: !!media && media.ext !== 'spalla',
    container: p.container === 'mkv' ? 'mkv' : 'mp4',
    audioLangs: p.audioLangs,
    preferOriginalAudio: p.preferOriginalAudio,
    subtitles: p.subtitles,
    subtitleLangs: p.subtitleLangs,
    throttleRate: p.throttleYoutube && isYoutubeUrl(url) ? YOUTUBE_THROTTLE : undefined,
  };
}

async function fromContextMenu(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): Promise<void> {
  // Primeira URL válida: <video src="blob:..."> (players MSE) cai para a página, que o yt-dlp resolve
  const url = [info.srcUrl, info.linkUrl, tab?.url].find((u) => isValidUrl(u));
  if (!url) return notify('Nada para baixar', 'Este item não tem uma URL http(s) pública.');
  const media = tab?.id === undefined ? undefined : (await getMedia(tab.id)).find((m) => sameMedia(m.url, url));
  // Link aponta para outra página: a aba atual não é a origem dele
  const page = url === info.linkUrl && url !== info.srcUrl ? undefined : tab?.url;
  const override = info.menuItemId === 'escopeta-audio' ? 'audio' : undefined;
  await run(crypto.randomUUID(), await startMessageFromPrefs(url, page, media, override));
}

/** Alt+Down: YouTube/Instagram pela página; senão a mídia principal do sniffer (Spalla, HLS/DASH ou a mais recente). */
async function downloadMain(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const page = tab?.url && isValidUrl(tab.url) ? tab.url : undefined;
  const site = !!page && (isYoutubeUrl(page) || isInstagramUrl(page)); // a página dá formatos melhores que o sniffer
  const media = site || tab?.id === undefined ? [] : (await getMedia(tab.id)).reverse(); // mais recente primeiro
  const main = media.find((m) => m.ext === 'spalla') ?? media.find((m) => m.ext === 'm3u8' || m.ext === 'mpd') ?? media[0];
  const url = main?.url ?? page;
  if (!url) return notify('Nada para baixar', 'Nenhuma mídia detectada nesta aba.');
  await run(crypto.randomUUID(), await startMessageFromPrefs(url, page, main));
}
