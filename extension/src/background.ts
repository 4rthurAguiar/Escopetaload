/**
 * Service worker: cria o job no backend, acompanha o SSE, atualiza badge e dispara o download.
 * Roda aqui (e não no popup) para o download continuar se o popup for fechado. Também hospeda o sniffer de mídias.
 */

import { getCookiesNetscape } from './cookies';
import { registerSniffer } from './sniffer';
import { readSse } from './sse';
import { getBackendUrl, type JobEvent, type JobState, type StartMessage } from './types';

registerSniffer();

chrome.runtime.onMessage.addListener((msg: StartMessage) => {
  if (msg?.type === 'start') void run(msg);
});

async function setState(state: JobState): Promise<void> {
  // Cada chamada de API da extensão também reinicia o timer de inatividade do service worker
  await chrome.storage.session.set({ job: state });
  const [text, color] =
    state.status === 'completed' ? ['✓', '#16a34a']
    : state.status === 'error' ? ['!', '#dc2626']
    : [`${Math.round(state.percent)}%`, '#f97316'];
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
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

async function run({
  url, quality, useCookies, startTime, endTime, headers, directMedia,
  container, audioLangs, preferOriginalAudio, subtitles, subtitleLangs, throttleRate, title, thumbnail,
}: StartMessage): Promise<void> {
  const base = await getBackendUrl();
  let jobId: string | undefined;
  // Prévia do popup; o título final do backend (evento SSE) substitui o do card
  const preview = { title, thumbnail };

  try {
    await setState({ ...preview, status: 'queued', percent: 0, message: 'Enviando para o backend...' });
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

    const stream = await fetch(`${base}/api/downloads/${jobId}/events`);
    if (!stream.ok || !stream.body) throw new Error(await errorDetail(stream));

    let last: JobEvent | undefined;
    for await (const event of readSse(stream.body)) {
      last = event;
      await setState({ ...preview, ...event, jobId });
    }

    if (last?.status === 'completed') {
      await chrome.downloads.download({ url: `${base}/api/downloads/${jobId}/file` });
      notify('Download concluído', last.title ?? last.filename ?? '');
    } else if (last?.status === 'error') {
      notify('Erro no download', last.error ?? last.message);
    } else {
      throw new Error('Conexão com o backend interrompida.');
    }
  } catch (err) {
    const message = (err as Error).message;
    const error = /failed to fetch|network/i.test(message) ? 'Backend offline ou inacessível.' : message;
    await setState({ ...preview, status: 'error', percent: 0, message: 'Erro no download', error, jobId });
    notify('Erro no download', error);
  }
}
