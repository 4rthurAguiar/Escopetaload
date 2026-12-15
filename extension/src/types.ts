/** Contratos compartilhados entre popup, service worker e backend. */

/** Preset ou um format_id devolvido pelo /api/probe. */
export type Quality = 'best' | '1080p' | '720p' | '480p' | 'audio' | (string & {});

export const PRESETS: string[] = ['best', '1080p', '720p', '480p', 'audio'];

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
  /** Miniatura do vídeo em download (prévia no rodapé do popup). */
  thumbnail?: string;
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
  /** Preferências salvas; ausentes = padrão do backend (mp4, sem legendas, sem limite). */
  container?: 'mp4' | 'mkv';
  audioLangs?: string[];
  preferOriginalAudio?: boolean;
  subtitles?: boolean;
  subtitleLangs?: string[];
  /** Limite em bytes/s (o popup só manda para URLs do YouTube). */
  throttleRate?: number;
  /** Prévia do vídeo (título/thumbnail do card escolhido) para o rodapé do popup; não vai ao backend. */
  title?: string;
  thumbnail?: string;
}

/** Mídia capturada pelo sniffer numa aba (chrome.storage.session, chave "media_<tabId>"). */
export interface MediaItem {
  url: string;
  ext: string;
  size?: number;
  headers: Record<string, string>;
}

/** Resposta de POST /api/probe (só os campos que o popup usa). */
export interface ProbeFormat {
  format_id?: string;
  ext?: string;
  height?: number;
  resolution?: string;
  vcodec?: string;
  acodec?: string;
  filesize?: number;
  tbr?: number;
}

export interface ProbeResult {
  title?: string;
  thumbnail?: string;
  duration?: number;
  is_live: boolean;
  has_drm: boolean;
  formats: ProbeFormat[];
  audio_langs?: string[];
  subtitles?: string[];
}

export const TERMINAL: JobStatus[] = ['completed', 'error'];

export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8765';

export async function getBackendUrl(): Promise<string> {
  const { backendUrl } = (await chrome.storage.local.get('backendUrl')) as { backendUrl?: string };
  return backendUrl || DEFAULT_BACKEND_URL;
}
