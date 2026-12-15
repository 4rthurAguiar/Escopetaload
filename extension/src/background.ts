/**
 * Service worker: fila de downloads paralelos. Cria cada job no backend, acompanha o SSE, atualiza badge e dispara o
 * download. Roda aqui (e não no popup) para o download continuar se o popup for fechado. Também hospeda o sniffer.
 */

import { getCookiesNetscape } from './cookies';
import { getJobs, registerSniffer, serial, updateBadge } from './sniffer';
import { readSse } from './sse';
import { TERMINAL, getBackendUrl, type BgMessage, type JobEvent, type JobState, type StartMessage } from './types';

registerSniffer();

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

    const stream = await fetch(`${base}/api/downloads/${jobId}/events`, { signal });
    if (!stream.ok || !stream.body) throw new Error(await errorDetail(stream));

    let last: JobEvent | undefined;
    for await (const event of readSse(stream.body)) {
      last = event;
      await setState(event);
    }

    if (last?.status === 'completed') {
      const downloadId = await chrome.downloads.download({ url: `${base}/api/downloads/${jobId}/file` });
      await setState({ downloadId });
      notify('Download concluído', last.title ?? last.filename ?? '');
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
