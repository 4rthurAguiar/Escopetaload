/**
 * Sniffer passivo: guarda por aba as mídias (HLS, DASH, MP4...) que a página baixa, para o popup oferecer.
 * Nada sai do navegador aqui: a lista fica em chrome.storage.session e só vai ao backend local quando o usuário baixa.
 */

import { TERMINAL, type JobState, type MediaItem } from './types';
import { isValidUrl } from './validators';

const MEDIA_EXT = /\.(m3u8|mpd|mp4|webm|m4a)$/i;
const MEDIA_TYPE = /^(video|audio)\//;
// Pedaços de stream sozinhos não servem: a playlist .m3u8/.mpd que os lista é que vale
const SEGMENT = /\.(ts|m4s|aac)$/i;
// Players que baixam em pedaços com URL assinada: a URL da página (via yt-dlp) é que funciona
const SKIP_HOST = /(^|\.)(googlevideo\.com|cdninstagram\.com|fbcdn\.net)$/i;
// Player Spalla embutido (aulas em portais): o backend resolve o HLS assinado; antes do Play não há .m3u8
const SPALLA_PLAYER = /^https:\/\/beyond\.spalla\.io\/player\/?\?(.*&)?video=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(&|#|$)/i;
// Parâmetros de sessão/assinatura/range (inclusive de CDNs como CloudFront e Akamai): mudam a cada requisição
const VOLATILE_PARAMS = new Set([
  'sjwt', 'jwt', 'token', 'uid', 'sig', 'signature', 'exp', 'expires', 'range', '_t',
  'policy', 'key-pair-id', 'hdnea', 'hdnts', 'auth', 'hash', 'hmac',
]);
// Content-Type genérico de download: aí o nome do arquivo no Content-Disposition diz se é mídia
const GENERIC_TYPE = /^(application\/(octet-stream|force-download|x-download)|binary\/octet-stream)?$/;
const DISPOSITION_EXT = /filename\*?=[^;]*?\.(mp4|webm|m4a|m3u8|mpd)["']?\s*(;|$)/i;
// Mesmos limites do backend (URLs assinadas longas; Referer até 4096)
const MAX_URL_LENGTH = 8192;
const MAX_REFERER_LENGTH = 4096;
const MAX_PER_TAB = 50;
const MAX_PENDING = 500;

type ResponseDetails = Pick<chrome.webRequest.OnHeadersReceivedDetails, 'url' | 'initiator' | 'responseHeaders'> &
  Partial<Pick<chrome.webRequest.OnHeadersReceivedDetails, 'type' | 'statusCode'>>;

/**
 * Converte uma resposta de rede em mídia detectada, ou null se não for mídia baixável.
 * `sent` são os Referer/Origin/User-Agent que o navegador mandou de verdade nessa requisição.
 */
export function mediaFromResponse(d: ResponseDetails, sent: Record<string, string> = {}): MediaItem | null {
  if (d.url.length > MAX_URL_LENGTH || !isValidUrl(d.url)) return null;
  // Redirect (a URL final chega depois, com o mesmo requestId) ou erro: não é mídia que tocou
  if (d.statusCode !== undefined && (d.statusCode < 200 || d.statusCode >= 300)) return null;
  // Iframe só interessa se for o player Spalla; sem Referer/Origin do portal: o backend usa o da Spalla
  if (SPALLA_PLAYER.test(d.url)) return { url: d.url, ext: 'spalla', headers: { 'User-Agent': navigator.userAgent } };
  if (d.type === 'sub_frame') return null;
  const url = new URL(d.url);
  if (SKIP_HOST.test(url.hostname)) return null;
  const header = (name: string) => d.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  const type = header('content-type').split(';')[0].trim().toLowerCase();

  const ext =
    url.pathname.match(MEDIA_EXT)?.[1].toLowerCase() ??
    (/^(application\/(vnd\.apple\.|x-)|audio\/(x-)?)mpegurl$/.test(type) ? 'm3u8'
      : type === 'application/dash+xml' ? 'mpd'
      : MEDIA_TYPE.test(type) && type !== 'video/mp2t' && !SEGMENT.test(url.pathname) ? type.split('/')[1]
      : GENERIC_TYPE.test(type) ? header('content-disposition').match(DISPOSITION_EXT)?.[1].toLowerCase()
      : null) ??
    null;
  if (!ext) return null;

  // Em respostas 206 o Content-Length é só do pedaço; o total vem em "Content-Range: bytes 0-99/12345"
  const size = Number(header('content-range').split('/')[1]) || Number(header('content-length')) || undefined;
  const headers: Record<string, string> = { 'User-Agent': sent['User-Agent'] ?? navigator.userAgent };
  if (sent.Referer && sent.Referer.length <= MAX_REFERER_LENGTH) {
    headers.Referer = sent.Referer;
    if (sent.Origin) headers.Origin = sent.Origin;
  } else if (d.initiator?.startsWith('http')) {
    // Sem Referer capturado (service worker reiniciou, política no-referrer): a origem de quem pediu basta para a maioria
    Object.assign(headers, { Origin: d.initiator, Referer: `${d.initiator}/` });
  }
  return { url: d.url, ext, size, headers };
}

const SENT_NAMES: Record<string, string> = { referer: 'Referer', origin: 'Origin', 'user-agent': 'User-Agent' };

/** Só Referer/Origin/User-Agent dos headers enviados pelo navegador (nada de cookies ou Authorization). */
export function pickSentHeaders(requestHeaders: chrome.webRequest.HttpHeader[] = []): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const { name, value } of requestHeaders) {
    const canonical = SENT_NAMES[name.toLowerCase()];
    if (canonical && value) picked[canonical] = value;
  }
  return picked;
}

// Headers enviados por requestId, até a resposta chegar; teto para nunca crescer sem limite
export const pendingHeaders = new Map<string, Record<string, string>>();

const key = (tabId: number) => `media_${tabId}`;

/** Mesma mídia com outro token/range conta uma vez só; ?id=1 e ?id=2 continuam diferentes. */
export function identity(url: string): string {
  const { origin, pathname, searchParams } = new URL(url);
  const kept = [...searchParams].filter(([name]) => !VOLATILE_PARAMS.has(name.toLowerCase()));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return origin + pathname + (kept.length ? `?${new URLSearchParams(kept)}` : '');
}

/** True se as duas URLs forem a mesma mídia (URL digitada inválida nunca casa). */
export function sameMedia(a: string, b: string): boolean {
  try {
    return identity(a) === identity(b);
  } catch {
    return false;
  }
}

export async function getMedia(tabId: number): Promise<MediaItem[]> {
  const stored = await chrome.storage.session.get(key(tabId));
  return (stored[key(tabId)] as MediaItem[] | undefined) ?? [];
}

export async function getJobs(): Promise<Record<string, JobState>> {
  const { jobs } = (await chrome.storage.session.get('jobs')) as { jobs?: Record<string, JobState> };
  return jobs ?? {};
}

// Eventos (mídias e progresso de downloads paralelos) chegam em rajada: ler-e-gravar em fila para um não apagar o do outro
let queue: Promise<unknown> = Promise.resolve();
export function serial(fn: () => Promise<void>): Promise<void> {
  const next = queue.then(fn);
  queue = next.catch(() => {});
  return next;
}

export const addMedia = (tabId: number, item: MediaItem) =>
  serial(async () => {
    const items = await getMedia(tabId);
    const index = items.findIndex((i) => sameMedia(i.url, item.url));
    // Repetida: troca pela mais recente (token assinado novo, tamanho atualizado) mantendo a posição na lista
    if (index >= 0) items[index] = item;
    else if (items.length < MAX_PER_TAB) items.push(item);
    else return;
    await chrome.storage.session.set({ [key(tabId)]: items });
    await updateBadge();
  });

export const clearMedia = (tabId: number) =>
  serial(async () => {
    await chrome.storage.session.remove(key(tabId));
    await updateBadge();
  });

/** Badge: % de um download, "N↓" de vários em paralelo ou, sem downloads ativos, o total de mídias da aba ativa. */
export async function updateBadge(): Promise<void> {
  const active = Object.values(await getJobs()).filter((job) => !TERMINAL.includes(job.status));
  if (active.length) {
    await chrome.action.setBadgeText({ text: active.length === 1 ? `${Math.round(active[0].percent)}%` : `${active.length}↓` });
    await chrome.action.setBadgeBackgroundColor({ color: '#f97316' });
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const count = tab?.id === undefined ? 0 : (await getMedia(tab.id)).length;
  await chrome.action.setBadgeText({ text: count ? String(count) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#0ea5e9' });
}

/** Precisa rodar no topo do service worker: listeners registrados depois de um await perdem eventos. */
export function registerSniffer(): void {
  const filter: chrome.webRequest.RequestFilter = {
    urls: ['http://*/*', 'https://*/*'],
    types: ['main_frame', 'sub_frame', 'media', 'xmlhttprequest', 'object', 'other'],
  };
  // Só leitura (sem 'blocking'): extraHeaders é o que expõe o Referer real ao listener
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (d) => {
      if (d.tabId < 0) return undefined;
      if (pendingHeaders.size >= MAX_PENDING) pendingHeaders.delete(pendingHeaders.keys().next().value!);
      pendingHeaders.set(d.requestId, pickSentHeaders(d.requestHeaders));
      return undefined;
    },
    filter,
    ['requestHeaders', 'extraHeaders'],
  );
  chrome.webRequest.onHeadersReceived.addListener(
    (d) => {
      const sent = pendingHeaders.get(d.requestId);
      // Num 3xx o mesmo requestId ainda vai receber a resposta final: os headers ficam para ela
      if (!(d.statusCode >= 300 && d.statusCode < 400)) pendingHeaders.delete(d.requestId);
      if (d.tabId < 0) return undefined; // requisições sem aba (service workers, a própria extensão)
      if (d.type === 'main_frame') void clearMedia(d.tabId); // navegou: lista da página anterior não vale mais
      const item = mediaFromResponse(d, sent); // main_frame também: aba aberta direto num .mp4
      if (item) void addMedia(d.tabId, item);
      return undefined;
    },
    filter,
    ['responseHeaders'],
  );
  const forget = (d: { requestId: string }) => void pendingHeaders.delete(d.requestId);
  chrome.webRequest.onErrorOccurred.addListener(forget, filter);
  chrome.webRequest.onCompleted.addListener(forget, filter);
  chrome.tabs.onRemoved.addListener((tabId) => void clearMedia(tabId));
  chrome.tabs.onActivated.addListener(() => void updateBadge());
}
