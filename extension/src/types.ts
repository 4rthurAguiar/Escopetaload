/** Contratos compartilhados entre popup, service worker e backend. */

export type Quality = 'best' | '720p' | 'audio';

export type JobStatus = 'queued' | 'downloading' | 'processing' | 'completed' | 'error';

/** Evento SSE emitido por GET /api/downloads/{id}/events. */
export interface JobEvent {
  status: JobStatus;
  percent: number;
  message: string;
  title?: string;
  filename?: string;
  error?: string;
}

/** Estado do job ativo guardado em chrome.storage.session (chave "job"). */
export interface JobState extends JobEvent {
  jobId?: string;
}

export interface StartMessage {
  type: 'start';
  url: string;
  quality: Quality;
  useCookies: boolean;
  /** Trecho em segundos; ambos ausentes = download completo. */
  startTime?: number;
  endTime?: number;
  /** Referer/Origin/User-Agent capturados pelo sniffer, para streams diretos. */
  headers?: Record<string, string>;
  /** URL de stream do sniffer (não de página): o backend usa só o extrator genérico do yt-dlp. */
  directMedia?: boolean;
}

/** Mídia capturada pelo sniffer numa aba (chrome.storage.session, chave "media_<tabId>"). */
export interface MediaItem {
  url: string;
  ext: string;
  size?: number;
  headers: Record<string, string>;
}

/** Resposta de POST /api/probe (só os campos que o popup usa). */
export interface ProbeResult {
  title?: string;
  duration?: number;
  is_live: boolean;
  has_drm: boolean;
  formats: unknown[];
}

export const TERMINAL: JobStatus[] = ['completed', 'error'];

export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8765';

export async function getBackendUrl(): Promise<string> {
  const { backendUrl } = (await chrome.storage.local.get('backendUrl')) as { backendUrl?: string };
  return backendUrl || DEFAULT_BACKEND_URL;
}
