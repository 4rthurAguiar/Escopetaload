import { getCookiesNetscape } from '../cookies';
import { $, el, initAppearance } from '../dom';
import { loadHistory, updateHistoryPrefs } from '../history';
import { audioOnlyFor, matchSiteRule, normalizeDomain, sanitizeSubfolder } from '../naming';
import { getJobs, getMedia, sameMedia } from '../sniffer';
import { formatTime, parseTime, validateRange } from '../time';
import { hostname, isInstagramUrl, isValidUrl, isYoutubeUrl, parseLangs } from '../validators';
import {
  DEFAULT_BACKEND_URL,
  PRESETS,
  TERMINAL,
  YOUTUBE_THROTTLE,
  getBackendUrl,
  type BgMessage,
  type HistoryDays,
  type JobState,
  type MediaItem,
  type ProbeFormat,
  type ProbeResult,
  type Quality,
  type SiteRule,
  type StartMessage,
} from '../types';

const EXT_TAG: Record<string, string> = { m3u8: 'HLS', mpd: 'DASH', spalla: 'Spalla', m4a: 'Áudio', mpeg: 'Áudio' };
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
const tabUrl = (tab?: chrome.tabs.Tab) => (tab?.url && isValidUrl(tab.url) ? tab.url : ''); // chrome://, about: etc. ficam de fora
const httpsOnly = (url?: string) => (url?.startsWith('https://') ? url : undefined);

const urlInput = $<HTMLInputElement>('url');
const platform = $('platform');
const quality = $<HTMLSelectElement>('quality');
const useCookies = $<HTMLInputElement>('use-cookies');
const downloadBtn = $<HTMLButtonElement>('download');
const status = $('status'); // erro de validação do último clique em Baixar
const backendStatus = $('backend-status');
const offline = $('offline');
const settingsForm = $<HTMLFormElement>('settings');
const settingsToggle = $<HTMLButtonElement>('settings-toggle');
const backendUrlInput = $<HTMLInputElement>('backend-url');
const clip = $('clip');
const clipStart = $<HTMLInputElement>('clip-start');
const clipEnd = $<HTMLInputElement>('clip-end');
const clipFfmpeg = $('clip-ffmpeg');
const clipUnsupported = $('clip-unsupported');
const clipFeedback = $('clip-feedback');
const isClip = () => !clip.hidden; // painel de recorte aberto = baixar só o trecho
const manual = $<HTMLDetailsElement>('manual');
const activeFlags = $('active-flags');
const jobsSection = $('jobs');
const jobList = $('job-list');
const clearCompleted = $<HTMLButtonElement>('clear-completed');
const mediaList = $('media-list');
const probeStatus = $('probe-status');
const drm = $('drm');
const redetect = $<HTMLButtonElement>('redetect');
const details = $<HTMLDialogElement>('details');
const prefContainer = $<HTMLSelectElement>('pref-container');
const prefAudioLangs = $<HTMLInputElement>('pref-audio-langs');
const prefOriginalAudio = $<HTMLInputElement>('pref-original-audio');
const prefSubtitles = $<HTMLInputElement>('pref-subtitles');
const prefSubtitleLangs = $<HTMLInputElement>('pref-subtitle-langs');
const prefThrottle = $<HTMLInputElement>('pref-throttle-youtube');
const prefSound = $<HTMLInputElement>('pref-sound');
const audioOnlyRow = $('audio-only-row');
const audioOnlySite = $<HTMLInputElement>('audio-only-site');
const prefParallel = $<HTMLSelectElement>('pref-parallel');
const oldBackend = $('old-backend');
const prefHistory = $<HTMLInputElement>('pref-history');
const prefHistoryDays = $<HTMLSelectElement>('pref-history-days');
const dockToggle = $<HTMLButtonElement>('dock-toggle');
const prefSubfolder = $<HTMLInputElement>('pref-subfolder');
const ruleList = $('rule-list');
const ruleDomain = $<HTMLInputElement>('rule-domain');
const ruleSubfolder = $<HTMLInputElement>('rule-subfolder');
const ruleTemplate = $<HTMLInputElement>('rule-template');
const ruleAudio = $<HTMLInputElement>('rule-audio');
const appearance = [[$<HTMLSelectElement>('pref-theme'), 'theme'], [$<HTMLSelectElement>('pref-font'), 'fontSize'], [$<HTMLSelectElement>('pref-size'), 'popupSize']] as const;

// Mesmo bundle no popup e na barra lateral (side_panel abre popup.html?dock=sidebar)
const isSidebar = new URLSearchParams(location.search).get('dock') === 'sidebar';
document.body.dataset.dock = isSidebar ? 'sidebar' : 'popup';
initAppearance();

let tabId: number | undefined;
let windowId: number | undefined;
let pageUrl = '';
let probe: ProbeResult | null | undefined; // undefined = analisando; null = sem resultado
let selectedHeaders: Record<string, string> | undefined;
let selectedDirectMedia = false; // URL escolhida é um stream do sniffer (não página nem player Spalla)
let probeSeq = 0; // só a análise mais recente pode atualizar a tela
let streamDrm = false; // stream .m3u8/.mpd escolhido no sniffer tem DRM
let jobDrm = false; // download terminou recusado por DRM
let savedQuality: Quality = 'best'; // qualidade padrão salva (só presets, nunca format_id)
let audioOnlySites: string[] = [];
let siteRules: SiteRule[] = [];
// Renomear aberto num card: sobrevive ao redesenho dos cards (o sniffer atualiza a lista enquanto o vídeo toca)
let renaming: { url: string; value: string } | undefined;
let manualTouched = false; // usuário abriu/fechou "Colar link manualmente": não mexer mais sozinho
let openMenu: HTMLDetailsElement | undefined; // só um menu ⋯ aberto por vez
let renderSeq = 0; // getMedia é assíncrono: só o renderMedia mais recente mexe na tela
let tabMedia: MediaItem[] = [];
// Link colado em #url (fora da aba): analisado à parte para ganhar card e formatos
let manualUrl = '';
let manualProbe: ProbeResult | null | undefined; // undefined = analisando
let manualSeq = 0;
let manualTimer: ReturnType<typeof setTimeout> | undefined;
let formatsUrl = ''; // de qual URL são os "Formatos detectados" do seletor
let selected: Choice | undefined; // mídia escolhida: título e thumbnail viram a prévia do download
const failedThumbs = new Set<string>(); // thumbnails da lista de downloads que falharam ao carregar
// Nó de cada download: o progresso muda no lugar, sem recriar o botão que o usuário pode estar clicando
const jobViews = new Map<string, { key: string; node: HTMLElement; bar: HTMLElement; progress: HTMLElement; text: HTMLElement }>();
const send = (msg: BgMessage) => void chrome.runtime.sendMessage(msg);

function showDrm(): void {
  drm.hidden = !(probe?.has_drm || streamDrm || jobDrm);
}

interface Choice {
  title: string;
  url: string;
  meta: string;
  tags: string[];
  details: [string, string][];
  thumbnail?: string;
  ext?: string;
  headers?: Record<string, string>;
}

function describeFormat(f: ProbeFormat): string {
  return [
    f.resolution ?? (f.height ? `${f.height}p` : ''),
    f.ext,
    `${f.vcodec ?? '?'}/${f.acodec ?? '?'}`,
    f.tbr ? `${Math.round(f.tbr)} kbps` : '',
    f.filesize ? mb(f.filesize) : '',
  ].filter(Boolean).join(' · ');
}

function showDetails(choice: Choice): void {
  $('details-title').textContent = choice.title;
  $('details-list').replaceChildren(...choice.details.flatMap(([term, value]) => [el('dt', { textContent: term }), el('dd', { textContent: value })]));
  details.showModal();
}

async function copyUrl(url: string, btn: HTMLButtonElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = 'Copiado!';
  } catch {
    btn.textContent = 'Falhou';
  }
  setTimeout(() => (btn.textContent = 'Copiar URL'), 1500);
}

/** Variantes reais da página (ou do link colado) no seletor de qualidade: uma por resolução/extensão. */
function renderFormats(): void {
  const source = manualUrl ? manualProbe : probe;
  formatsUrl = manualUrl || pageUrl;
  quality.querySelector('optgroup')?.remove();
  const best = new Map<string, ProbeFormat>();
  // O yt-dlp lista do pior para o melhor: o último de cada resolução/ext é o de maior bitrate
  for (const f of source?.formats ?? []) if (f.format_id && f.height && f.vcodec !== 'none') best.set(`${f.height}-${f.ext}`, f);
  if (best.size) {
    const options = [...best.values()]
      .sort((a, b) => b.height! - a.height!)
      .map((f) => el('option', { value: f.format_id!, textContent: `${f.height}p · ${f.ext} (${f.format_id})` }));
    quality.append(el('optgroup', { label: 'Formatos detectados' }, ...options));
  }
  if (!quality.value) quality.value = savedQuality; // o format_id escolhido sumiu na nova análise
}

/** Card de uma URL analisada pelo /api/probe (página da aba ou link colado). */
function probeChoice(result: ProbeResult, url: string): Choice {
  const top = Math.max(0, ...result.formats.map((f) => f.height ?? 0));
  return {
    title: result.title ?? hostname(url),
    url,
    meta: result.duration ? formatTime(result.duration) : '',
    tags: [top ? `${top}p` : '', result.is_live ? 'AO VIVO' : ''].filter(Boolean),
    thumbnail: httpsOnly(result.thumbnail),
    details: [
      ['Duração', result.duration ? formatTime(result.duration) : '—'],
      ['Idiomas de áudio', result.audio_langs?.join(', ') || '—'],
      ['Legendas', result.subtitles?.join(', ') || '—'],
      ...result.formats.map((f): [string, string] => [f.format_id ?? '?', describeFormat(f)]),
      ['URL', url],
    ],
  };
}

/** Cards do link colado, da página (se o yt-dlp achou formatos) e das mídias que o sniffer capturou nesta aba. */
async function renderMedia(): Promise<void> {
  const seq = ++renderSeq;
  const media = tabId === undefined ? [] : await getMedia(tabId);
  if (seq !== renderSeq) return; // uma chamada mais nova já desenhou (ou vai desenhar) o estado atual
  tabMedia = media;
  const choices: Choice[] = [];
  if (manualUrl && manualProbe?.formats.length) choices.push(probeChoice(manualProbe, manualUrl));
  if (probe?.formats.length) choices.push(probeChoice(probe, pageUrl));
  for (const m of media) {
    choices.push({
      title: hostname(m.url),
      url: m.url,
      meta: m.size ? mb(m.size) : '',
      tags: [EXT_TAG[m.ext] ?? m.ext.toUpperCase()],
      ext: m.ext,
      headers: m.headers,
      details: [['Tipo', m.ext.toUpperCase()], ['Tamanho', m.size ? mb(m.size) : '—'], ...Object.entries(m.headers), ['URL', m.url]],
    });
  }
  const typing = document.activeElement?.closest('.rename') != null;
  mediaList.replaceChildren(
    ...choices.map((choice) => {
      const input = el('input', { type: 'radio', name: 'media', checked: sameMedia(choice.url, urlInput.value.trim()) });
      const select = () => {
        urlInput.value = choice.url;
        selectedHeaders = choice.headers;
        selectedDirectMedia = choice.ext !== undefined && choice.ext !== 'spalla';
        selected = choice;
      };
      // Já marcada (aba aberta direto no .m3u8, token renovado): URL, headers e tipo seguem a mídia capturada
      if (input.checked) select();
      const choose = () => {
        input.checked = true;
        select();
        if (manualUrl && choice.url !== manualUrl) clearManual(); // voltou para uma mídia da aba
        updatePlatform();
        streamDrm = false; // o aviso era do item anterior
        showDrm();
        if (choice.ext === 'm3u8' || choice.ext === 'mpd') void checkStreamDrm(choice.url, choice.headers);
      };
      input.addEventListener('change', choose);

      const thumbs = choice.thumbnail ? [el('img', { src: choice.thumbnail, alt: '', loading: 'lazy' })] : [];
      thumbs.forEach((img) => img.addEventListener('error', () => (img.hidden = true)));
      const info = el('span', { className: 'card-info' },
        el('span', { className: 'card-title', textContent: choice.title }),
        el('span', { className: 'card-meta' }, ...(choice.meta ? [choice.meta] : []),
          ...choice.tags.map((tag) => el('span', { className: 'tag', textContent: tag }))),
      );
      const menu = el('details', { className: 'card-menu' });
      menu.addEventListener('toggle', () => {
        if (!menu.open) return;
        if (openMenu && openMenu !== menu) openMenu.open = false;
        openMenu = menu;
      });
      const action = (text: string, run: (btn: HTMLButtonElement) => void, className = 'menu-item') => {
        const btn = el('button', { type: 'button', className, textContent: text, ariaLabel: `${text}: ${choice.title}` });
        btn.addEventListener('click', () => {
          if (className === 'menu-item' && text !== 'Copiar URL') menu.open = false; // Copiar fica aberto para mostrar "Copiado!"
          run(btn);
        });
        return btn;
      };
      // Renomear: campo no próprio card, pré-preenchido com o título; a extensão real vem do backend
      const isRenaming = !!renaming && sameMedia(renaming.url, choice.url);
      const nameInput = el('input', { type: 'text', value: isRenaming ? renaming!.value : choice.title, ariaLabel: `Nome do arquivo: ${choice.title}` });
      const rename = el('div', { className: 'rename', hidden: !isRenaming });
      const closeRename = () => ((renaming = undefined), (rename.hidden = true));
      const submitRename = () => {
        choose();
        startDownload(undefined, nameInput.value);
        closeRename();
      };
      nameInput.addEventListener('input', () => (renaming = { url: choice.url, value: nameInput.value }));
      nameInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault(); // Esc fecha só o campo, não o popup
        if (e.key === 'Enter') submitRename();
        else closeRename();
      });
      const renameDownload = el('button', { type: 'button', className: 'chip main', textContent: 'Baixar', ariaLabel: `Baixar com o novo nome: ${choice.title}` });
      const renameClose = el('button', { type: 'button', className: 'icon-btn', textContent: '✕', ariaLabel: 'Cancelar renomear' });
      renameDownload.addEventListener('click', submitRename);
      renameClose.addEventListener('click', closeRename);
      rename.append(nameInput, renameDownload, renameClose);
      menu.append(
        el('summary', { ariaLabel: `Mais ações: ${choice.title}`, title: 'Mais ações', textContent: '⋯' }),
        el('div', { className: 'menu' },
          action('Renomear', () => {
            renaming = { url: choice.url, value: nameInput.value };
            rename.hidden = false;
            nameInput.focus();
            nameInput.select();
          }),
          action('Só áudio (MP3)', () => (choose(), startDownload('audio'))),
          action('Recortar trecho', () => (choose(), openClip())),
          action('Copiar URL', (btn) => void copyUrl(choice.url, btn)),
          action('Detalhes', () => showDetails(choice)),
        ),
      );
      return el('div', { className: 'card' },
        el('label', { className: 'card-main', title: choice.url }, input, ...thumbs, info),
        el('div', { className: 'card-actions' }, action('Baixar', () => (choose(), startDownload()), 'chip main'), menu),
        rename,
      );
    }),
  );
  // O redesenho trocou o campo em que o usuário digitava por um novo: o foco volta para ele
  if (typing) mediaList.querySelector<HTMLInputElement>('.rename:not([hidden]) input')?.focus();
  showDrm();
  const analyzing = probe === undefined || (!!manualUrl && manualProbe === undefined);
  redetect.hidden = analyzing || choices.length > 0;
  // Sem nada detectado (ou aba sem URL válida) o caminho é colar o link; com mídias, os cards bastam
  if (!manualTouched && probe !== undefined) manual.open = !choices.length;
  probeStatus.textContent =
    choices.length ? ''
    : analyzing ? (manualUrl ? 'Analisando o link...' : 'Analisando a página...')
    : manualUrl ? 'Não foi possível analisar o link colado; ainda dá para tentar baixar.'
    : 'Nenhuma mídia detectada nesta aba.';
}

/** Analisa o link colado em #url, se for de fora da aba; link vazio ou da aba volta ao estado da aba. */
async function runManualProbe(force = false): Promise<void> {
  const typed = urlInput.value.trim();
  const fromTab = !typed || sameMedia(typed, pageUrl) || tabMedia.some((m) => sameMedia(m.url, typed));
  if (fromTab || !isValidUrl(typed)) {
    if (manualUrl) clearManual();
    return;
  }
  if (!force && sameMedia(typed, manualUrl)) return;
  const seq = ++manualSeq;
  manualUrl = typed;
  manualProbe = undefined;
  void renderMedia();
  const result = await fetchProbe(typed);
  if (seq !== manualSeq) return;
  manualProbe = result;
  renderFormats();
  await renderMedia();
}

function clearManual(): void {
  manualSeq++;
  manualUrl = '';
  manualProbe = undefined;
  renderFormats();
  void renderMedia();
}

/** POST /api/probe; null se o backend estiver offline, demorar demais ou não reconhecer a URL. */
async function fetchProbe(url: string, headers?: Record<string, string>, directMedia = false): Promise<ProbeResult | null> {
  try {
    const cookies_netscape = useCookies.checked ? await getCookiesNetscape(url, headers?.Referer) : undefined;
    const res = await fetch(`${await getBackendUrl()}/api/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, cookies_netscape, headers, direct_media: directMedia || undefined }),
      signal: AbortSignal.timeout(30000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Avisa DRM no stream escolhido antes de o usuário tentar baixar (o backend recusaria de todo jeito). */
async function checkStreamDrm(url: string, headers?: Record<string, string>): Promise<void> {
  streamDrm = false;
  showDrm();
  const result = await fetchProbe(url, headers, true);
  if (!sameMedia(urlInput.value.trim(), url)) return; // usuário já escolheu outra coisa
  streamDrm = !!result?.has_drm;
  showDrm();
}

async function runProbe(): Promise<void> {
  const seq = ++probeSeq;
  probe = undefined;
  void renderMedia();
  const result = await fetchProbe(pageUrl); // null: o sniffer ainda pode ter achado algo
  if (seq !== probeSeq) return;
  probe = result;
  renderFormats();
  await renderMedia();
}

function updatePlatform(): void {
  const url = urlInput.value;
  const name = isYoutubeUrl(url) ? 'YouTube' : isInstagramUrl(url) ? 'Instagram' : '';
  platform.hidden = !name;
  platform.textContent = name;
  platform.className = `badge ${name.toLowerCase()}`;
}

const jobStatusText = (job: JobState) =>
  job.status === 'error' ? `Erro: ${job.error ?? job.message}`
  : job.status === 'completed' ? 'Concluído'
  : job.status === 'cancelled' ? 'Cancelado'
  : job.message; // "Na fila...", "Baixando: 45.0% (2 MiB/s, ETA: 00:10)"...

/** Item da lista de downloads com só as ações que valem no estado dele. */
function buildJob(job: JobState, key: string) {
  const title = job.title ?? job.filename ?? 'Download';
  const thumb = httpsOnly(job.thumbnail);
  const thumbs = thumb && !failedThumbs.has(thumb) ? [el('img', { src: thumb, alt: '' })] : [];
  thumbs.forEach((img) => img.addEventListener('error', () => {
    failedThumbs.add(thumb!); // não volta a cada atualização
    img.hidden = true;
  }));
  const action = (text: string, run: () => void, label = text) => {
    const btn = el('button', { type: 'button', className: 'chip', textContent: text, ariaLabel: `${label}: ${title}` });
    btn.addEventListener('click', run);
    return btn;
  };
  const { id, downloadId } = job;
  const actions = !TERMINAL.includes(job.status) ? [action('Cancelar', () => send({ type: 'cancel', id }))] : [
    ...(job.status === 'completed' && downloadId !== undefined ? [
      action('Abrir', () => void chrome.downloads.open(downloadId)),
      action('Pasta', () => void chrome.downloads.show(downloadId), 'Mostrar na pasta'),
    ] : []),
    ...(job.status !== 'completed' && job.request ? [action('Repetir', () => send({ type: 'retry', id }))] : []),
    action('✕', () => send({ type: 'dismiss', id }), 'Esconder da lista'),
  ];
  const bar = el('div', { className: `bar ${job.status}` });
  const progress = el('div', {
    className: 'progress', role: 'progressbar', ariaLabel: `Progresso: ${title}`, ariaValueMin: '0', ariaValueMax: '100',
  }, bar);
  const text = el('p', { className: `job-status ${job.status}` });
  const node = el('li', { className: 'job' },
    ...thumbs, el('span', { className: 'job-title', title, textContent: title }), progress, text,
    el('div', { className: 'job-actions' }, ...actions));
  return { key, node, bar, progress, text };
}

/** Lista de downloads (do mais recente ao mais antigo), oculta quando vazia. */
function renderJobs(jobs: Record<string, JobState>): void {
  const list = Object.values(jobs).sort((a, b) => b.createdAt - a.createdAt);
  for (const id of jobViews.keys()) if (!jobs[id]) jobViews.delete(id);
  const nodes = list.map((job) => {
    const key = [job.status, job.title, job.thumbnail, job.downloadId, !!job.request].join('|');
    let view = jobViews.get(job.id);
    if (view?.key !== key) jobViews.set(job.id, (view = buildJob(job, key)));
    const percent = job.status === 'error' ? 100 : job.percent;
    view.bar.style.width = `${percent}%`;
    view.progress.ariaValueNow = String(Math.round(percent));
    view.text.textContent = jobStatusText(job);
    return view.node;
  });
  // Só troca os nós quando a lista muda: trocá-los no meio de um clique perderia o clique
  if (nodes.length !== jobList.children.length || nodes.some((node, i) => jobList.children[i] !== node)) {
    jobList.replaceChildren(...nodes);
  }
  jobsSection.hidden = !nodes.length;
  clearCompleted.hidden = !list.some((job) => job.status === 'completed');
  jobDrm = list[0]?.status === 'error' && /\bDRM\b/.test(list[0].error ?? ''); // aviso some no próximo download
  showDrm();
}

/** Manda ao backend o limite de downloads simultâneos salvo (lido do storage: pode rodar antes do init). */
async function syncParallel(): Promise<void> {
  const { maxParallel } = (await chrome.storage.local.get('maxParallel')) as { maxParallel?: number };
  await fetch(`${await getBackendUrl()}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ max_parallel_downloads: maxParallel ?? 2 }),
  }).catch(() => {}); // caiu entre o health e aqui: vale o padrão do backend
}

async function checkHealth(): Promise<void> {
  const backendUrl = await getBackendUrl();
  let health: { ffmpeg?: boolean; clip?: boolean; max_parallel_downloads?: number } | null = null;
  try {
    const res = await fetch(`${backendUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) health = await res.json();
  } catch {
    // offline
  }
  const ok = !!health;
  clipFfmpeg.hidden = health?.ffmpeg !== false;
  clipUnsupported.hidden = !health || health.clip === true;
  backendStatus.textContent = ok ? 'Conectado' : 'Offline';
  backendStatus.className = `pill ${ok ? 'online' : 'offline'}`;
  offline.hidden = ok;
  // Respondeu sem o campo da Fase 3: backend antigo ainda rodando (sem fila, PUT /api/settings daria 404/405)
  const queue = health?.max_parallel_downloads !== undefined;
  oldBackend.hidden = !ok || queue;
  if (queue) void syncParallel();
}

async function init(): Promise<void> {
  backendUrlInput.value = await getBackendUrl();
  void checkHealth();

  const prefs = await chrome.storage.local.get([
    'quality', 'useCookies', 'container', 'audioLangs', 'preferOriginalAudio', 'subtitles', 'subtitleLangs',
    'throttleYoutube', 'soundEnabled', 'audioOnlySites', 'maxParallel', 'defaultSubfolder', 'siteRules', ...appearance.map(([, key]) => key),
  ]);
  const { historyEnabled, historyDays } = await loadHistory();
  prefHistory.checked = historyEnabled;
  prefHistoryDays.value = String(historyDays);
  savedQuality = PRESETS.includes(prefs.quality as string) ? (prefs.quality as Quality) : 'best';
  quality.value = savedQuality;
  useCookies.checked = !!prefs.useCookies && (await chrome.permissions.contains({ permissions: ['cookies'] }));
  prefContainer.value = prefs.container === 'mkv' ? 'mkv' : 'mp4';
  prefAudioLangs.value = ((prefs.audioLangs as string[] | undefined) ?? []).join(', ');
  prefOriginalAudio.checked = !!prefs.preferOriginalAudio;
  prefSubtitles.checked = !!prefs.subtitles;
  prefSubtitleLangs.value = ((prefs.subtitleLangs as string[] | undefined) ?? []).join(', ');
  prefThrottle.checked = !!prefs.throttleYoutube;
  prefSound.checked = prefs.soundEnabled !== false; // ligado por padrão
  audioOnlySites = (prefs.audioOnlySites as string[] | undefined) ?? [];
  siteRules = (prefs.siteRules as SiteRule[] | undefined) ?? [];
  renderRules();
  prefSubfolder.value = (prefs.defaultSubfolder as string | undefined) ?? '';
  for (const [select, key] of appearance) if (prefs[key]) select.value = prefs[key] as string;
  prefParallel.value = String(prefs.maxParallel ?? 2);

  renderJobs(await getJobs());
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  windowId = tab?.windowId;
  loadTab(tab);
}

/** Contexto da aba ativa: link, "só áudio neste site", cards do sniffer e análise. A lista de downloads não muda. */
function loadTab(tab?: chrome.tabs.Tab): void {
  tabId = tab?.id;
  pageUrl = tabUrl(tab);
  // Escolha e link colado eram da aba anterior (barra lateral)
  urlInput.value = pageUrl;
  selected = selectedHeaders = undefined;
  selectedDirectMedia = streamDrm = false;
  if (manualUrl) clearManual();
  audioOnlyRow.hidden = !pageUrl;
  syncAudioOnly();
  updatePlatform();
  if (pageUrl) void runProbe();
  else {
    probeSeq++; // análise da aba anterior ainda em voo não desenha mais
    probe = null;
    renderFormats();
    void renderMedia();
  }
}

// A barra lateral fica aberta enquanto o usuário navega: segue a aba ativa da própria janela
if (isSidebar) {
  chrome.tabs.onActivated.addListener((info) => {
    if (info.windowId === windowId) chrome.tabs.get(info.tabId).then(loadTab, () => {}); // aba já fechada
  });
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    // "complete" sem troca de URL (ex.: depois do change.url) não reanalisa; Recarregar detecção cobre o resto
    if (id === tabId && (change.url || change.status === 'complete') && tabUrl(tab) !== pageUrl) loadTab(tab);
  });
}

$('open-history').addEventListener('click', () => void chrome.tabs.create({ url: chrome.runtime.getURL('history/history.html') }));

dockToggle.hidden = !chrome.sidePanel;
dockToggle.title = dockToggle.ariaLabel = isSidebar ? 'Voltar para popup' : 'Abrir na barra lateral';
if (isSidebar) dockToggle.textContent = '⧉';
dockToggle.addEventListener('click', async () => {
  try {
    // sidePanel.open só vale dentro do gesto do usuário: é chamado antes de qualquer await
    if (!isSidebar) await chrome.sidePanel.open({ windowId: windowId! });
    await chrome.storage.local.set({ dockMode: isSidebar ? 'popup' : 'sidebar' });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !isSidebar });
    window.close();
  } catch {
    status.textContent = 'Não foi possível abrir a barra lateral neste navegador.';
  }
});

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.jobs) renderJobs((changes.jobs.newValue ?? {}) as Record<string, JobState>);
  if (tabId !== undefined && changes[`media_${tabId}`]) void renderMedia();
});

clearCompleted.addEventListener('click', () => send({ type: 'clearCompleted' }));

urlInput.addEventListener('input', () => {
  selectedHeaders = undefined; // URL digitada não herda os headers da mídia capturada
  selectedDirectMedia = false;
  streamDrm = false;
  manualTouched = true; // usuário está usando o campo: não recolher sozinho
  updatePlatform();
  void renderMedia();
  clearTimeout(manualTimer);
  manualTimer = setTimeout(() => void runManualProbe(), 350);
});

redetect.addEventListener('click', async () => {
  if (tabId === undefined) return;
  // Recarregar refaz as requisições de mídia; o sniffer limpa a lista antiga na navegação.
  // O backend não guarda análise vazia em cache, então a nova análise roda de verdade.
  await chrome.tabs.reload(tabId);
  if (pageUrl) void runProbe();
});

function openClip(): void {
  clip.hidden = false;
  clipStart.focus();
}

$('manual-summary').addEventListener('click', () => (manualTouched = true));
$('manual-clip').addEventListener('click', openClip);
$('clip-close').addEventListener('click', () => (clip.hidden = true));
$('clip-download').addEventListener('click', () => startDownload());

/** Tags discretas do que está ligado no ⚙, para não precisar abri-lo. */
function renderFlags(): void {
  const flags = [
    useCookies.checked && 'Cookies ativos',
    audioOnlySite.checked && 'Só áudio neste site',
    prefContainer.value === 'mkv' && 'MKV',
    prefSubtitles.checked && 'Legendas',
  ].filter((flag): flag is string => !!flag);
  activeFlags.replaceChildren(...flags.map((flag) => el('span', { className: 'tag', textContent: flag })));
  activeFlags.hidden = !flags.length;
}
// use-cookies chama renderFlags depois de a permissão responder
[audioOnlySite, prefContainer, prefSubtitles].forEach((input) => input.addEventListener('change', renderFlags));

/** Mostra na hora como o tempo foi entendido: "1900" vira "19:00". */
function normalizeTime(input: HTMLInputElement): void {
  const seconds = parseTime(input.value);
  if (seconds !== null) input.value = formatTime(seconds);
}

[clipStart, clipEnd].forEach((input) => input.addEventListener('blur', () => normalizeTime(input)));

async function useVideoTime(input: HTMLInputElement): Promise<void> {
  clipFeedback.textContent = '';
  try {
    // activeTab libera a aba ativa enquanto o popup está aberto: sem permissão de host ampla
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => document.querySelector('video')?.currentTime ?? null,
    });
    const time = res?.result;
    if (typeof time === 'number' && Number.isFinite(time)) {
      input.value = formatTime(time);
      return;
    }
    clipFeedback.textContent = 'Nenhum vídeo encontrado nesta aba.';
  } catch {
    clipFeedback.textContent = 'Não foi possível ler o vídeo desta aba.';
  }
}

clip.querySelectorAll<HTMLButtonElement>('button[data-target]').forEach((btn) =>
  btn.addEventListener('click', () => void useVideoTime($<HTMLInputElement>(btn.dataset.target!))),
);

quality.addEventListener('change', () => {
  // format_id só vale para esta página: não vira padrão
  if (!PRESETS.includes(quality.value)) return;
  savedQuality = quality.value;
  void chrome.storage.local.set({ quality: quality.value });
});

/** "Só áudio neste site" da aba (lista antiga ou regra por site) no checkbox e no seletor de qualidade. */
function syncAudioOnly(): void {
  audioOnlySite.checked = !!pageUrl && audioOnlyFor(hostname(pageUrl), audioOnlySites, siteRules);
  quality.value = audioOnlySite.checked ? 'audio' : savedQuality;
  renderFlags();
}

audioOnlySite.addEventListener('change', () => {
  const host = hostname(pageUrl);
  audioOnlySites = audioOnlySites.filter((site) => site !== host).concat(audioOnlySite.checked ? [host] : []);
  // Desmarcar também desliga o "Só áudio" da regra por site que valia aqui (senão o checkbox não desmarcaria)
  const rule = matchSiteRule(siteRules, host);
  if (!audioOnlySite.checked && rule?.audioOnly) saveRules(siteRules.map((r) => (r === rule ? { ...r, audioOnly: undefined } : r)));
  quality.value = audioOnlySite.checked ? 'audio' : savedQuality;
  void chrome.storage.local.set({ audioOnlySites });
});

/** Lista de regras no ⚙: domínio → subpasta · template, tag Só áudio e ✕. */
function renderRules(): void {
  ruleList.replaceChildren(...siteRules.map((rule) => {
    const remove = el('button', { type: 'button', className: 'icon-btn', textContent: '✕', ariaLabel: `Remover regra: ${rule.domain}` });
    remove.addEventListener('click', () => saveRules(siteRules.filter((r) => r !== rule)));
    const summary = [rule.subfolder && `📁 ${rule.subfolder}`, rule.template].filter(Boolean).join(' · ');
    return el('li', {},
      el('span', { className: 'rule-text', textContent: `${rule.domain}${summary ? ` → ${summary}` : ''}` }),
      ...(rule.audioOnly ? [el('span', { className: 'tag', textContent: 'Só áudio' })] : []),
      remove);
  }));
}

function saveRules(rules: SiteRule[]): void {
  siteRules = rules.filter((r) => r.subfolder || r.template || r.audioOnly); // regra sem efeito não fica na lista
  renderRules();
  syncAudioOnly();
  void chrome.storage.local.set({ siteRules });
}

function addRule(): void {
  const domain = normalizeDomain(ruleDomain.value);
  const rule: SiteRule = {
    domain,
    subfolder: sanitizeSubfolder(ruleSubfolder.value) || undefined,
    template: ruleTemplate.value.trim() || undefined,
    audioOnly: ruleAudio.checked || undefined,
  };
  const error = !domain ? 'Informe um domínio, ex.: youtube.com.'
    : !rule.subfolder && !rule.template && !rule.audioOnly ? 'Defina subpasta, template ou Só áudio.' : '';
  ruleDomain.setCustomValidity(error);
  if (error) return void ruleDomain.reportValidity();
  // Mesmo domínio: atualiza a regra existente
  saveRules([...siteRules.filter((r) => r.domain !== domain), rule]);
  for (const input of [ruleDomain, ruleSubfolder, ruleTemplate]) input.value = '';
  ruleAudio.checked = false;
}

$('rule-add').addEventListener('click', addRule);
// Enter num campo da regra adiciona a regra em vez de enviar o formulário do ⚙ (URL do backend); botões seguem normais
$('rules').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key !== 'Enter' || (e.target as HTMLElement).tagName !== 'INPUT') return;
  e.preventDefault();
  addRule();
});
ruleDomain.addEventListener('input', () => ruleDomain.setCustomValidity(''));

prefSubfolder.addEventListener('change', () => {
  prefSubfolder.value = sanitizeSubfolder(prefSubfolder.value); // mostra o caminho que vai valer (sem .., drive nem barra invertida)
  void chrome.storage.local.set({ defaultSubfolder: prefSubfolder.value });
});
// initAppearance aplica a mudança (storage.onChanged), aqui e numa página de Histórico aberta
for (const [select, key] of appearance) select.addEventListener('change', () => void chrome.storage.local.set({ [key]: select.value }));

prefContainer.addEventListener('change', () => void chrome.storage.local.set({ container: prefContainer.value }));
prefHistory.addEventListener('change', () => void updateHistoryPrefs({ historyEnabled: prefHistory.checked }));
prefHistoryDays.addEventListener('change', () => void updateHistoryPrefs({ historyDays: Number(prefHistoryDays.value) as HistoryDays }));
prefParallel.addEventListener('change', async () => {
  await chrome.storage.local.set({ maxParallel: Number(prefParallel.value) });
  await syncParallel();
});
for (const [input, key] of [[prefAudioLangs, 'audioLangs'], [prefSubtitleLangs, 'subtitleLangs']] as const) {
  input.addEventListener('change', () => {
    const langs = parseLangs(input.value);
    input.value = langs.join(', '); // mostra o que foi entendido (inválidos somem)
    void chrome.storage.local.set({ [key]: langs });
  });
}
for (const [input, key] of [[prefOriginalAudio, 'preferOriginalAudio'], [prefSubtitles, 'subtitles'], [prefThrottle, 'throttleYoutube'], [prefSound, 'soundEnabled']] as const) {
  input.addEventListener('change', () => void chrome.storage.local.set({ [key]: input.checked }));
}

$('details-close').addEventListener('click', () => details.close());

useCookies.addEventListener('change', async () => {
  // permissions.request precisa ser a primeira chamada do gesto do usuário (sem await antes)
  if (useCookies.checked) {
    useCookies.checked = await chrome.permissions.request({ permissions: ['cookies'] });
  }
  renderFlags();
  await chrome.storage.local.set({ useCookies: useCookies.checked });
  // Com cookies, páginas que exigem login (ex.: Instagram) podem passar a mostrar mídia
  if (useCookies.checked) {
    if (pageUrl) void runProbe();
    if (manualUrl) void runManualProbe(true);
  }
});

/** Baixa a URL do campo com a qualidade escolhida (ou `override`) e as preferências salvas. */
/** Vários downloads podem rodar juntos: o service worker enfileira e o backend respeita o limite de simultâneos. */
function startDownload(override?: Quality, customName?: string): void {
  const url = urlInput.value.trim();
  if (!isValidUrl(url)) {
    status.textContent = 'URL inválida! Insira um link http(s) de um site público.';
    return;
  }
  if (isClip() && !clipUnsupported.hidden) {
    status.textContent = clipUnsupported.textContent ?? '';
    return;
  }
  if (isClip()) [clipStart, clipEnd].forEach(normalizeTime);
  const range = isClip() ? validateRange(clipStart.value, clipEnd.value) : null;
  if (range && !range.ok) {
    status.textContent = range.error;
    return;
  }
  status.textContent = '';
  const preview = selected && sameMedia(url, selected.url) ? selected : undefined;
  const title = preview?.title ?? hostname(url);
  const thumbnail = preview?.thumbnail;
  // Mídia desta aba (inclusive o .m3u8 do CDN): o histórico reabre a página; link de fora já é a própria origem
  const fromTab = sameMedia(url, pageUrl) || tabMedia.some((m) => sameMedia(m.url, url));
  // format_id veio da análise de uma URL: outra mídia usa a qualidade padrão
  const chosen = PRESETS.includes(quality.value) || sameMedia(url, formatsUrl) ? quality.value : savedQuality;
  const msg: StartMessage = {
    type: 'start',
    url,
    title,
    thumbnail,
    sourceUrl: fromTab && pageUrl ? pageUrl : undefined,
    quality: override ?? chosen,
    useCookies: useCookies.checked,
    startTime: range?.startTime,
    endTime: range?.endTime,
    headers: selectedHeaders,
    directMedia: selectedDirectMedia,
    container: prefContainer.value === 'mkv' ? 'mkv' : 'mp4',
    audioLangs: parseLangs(prefAudioLangs.value),
    preferOriginalAudio: prefOriginalAudio.checked,
    subtitles: prefSubtitles.checked,
    subtitleLangs: parseLangs(prefSubtitleLangs.value),
    throttleRate: prefThrottle.checked && isYoutubeUrl(url) ? YOUTUBE_THROTTLE : undefined,
    customName: customName?.trim() || undefined,
  };
  void chrome.runtime.sendMessage(msg);
}

downloadBtn.addEventListener('click', () => startDownload());

settingsToggle.addEventListener('click', () => {
  settingsForm.hidden = !settingsForm.hidden;
  settingsToggle.setAttribute('aria-expanded', String(!settingsForm.hidden));
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  let parsed: URL | null = null;
  try {
    parsed = new URL(backendUrlInput.value.trim() || DEFAULT_BACKEND_URL);
  } catch {
    // tratado abaixo
  }
  // host_permissions só cobrem o backend local
  if (!parsed || parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    backendUrlInput.setCustomValidity('Use http://127.0.0.1:<porta> ou http://localhost:<porta>.');
    backendUrlInput.reportValidity();
    return;
  }
  backendUrlInput.setCustomValidity('');

  await chrome.storage.local.set({ backendUrl: parsed.origin });
  backendUrlInput.value = parsed.origin;
  settingsForm.hidden = true;
  settingsToggle.setAttribute('aria-expanded', 'false');
  void checkHealth();
});

void init();
