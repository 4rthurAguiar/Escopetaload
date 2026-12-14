/**
 * Validação de URLs para YouTube e Instagram.
 * Porte 1:1 de meu_video_downloader/src/utils/validators.py.
 */

// Identificadores de vídeo do YouTube (11 caracteres alfanuméricos com hífens/underscores)
const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

// Códigos curtos (shortcodes) de posts/reels do Instagram
const INSTAGRAM_CODE_REGEX = /^[a-zA-Z0-9_-]+$/;

function parse(url: unknown): URL | null {
  if (!url || typeof url !== 'string') return null;
  let value = url.trim();
  if (!value) return null;
  // Adiciona scheme caso o usuário tenha colado sem 'http(s)://'
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Vídeos padrão, shorts, transmissões ao vivo, embeds ou links encurtados youtu.be. */
export function isYoutubeUrl(url: unknown): boolean {
  const parsed = parse(url);
  if (!parsed) return false;

  let domain = parsed.host.toLowerCase();
  for (const prefix of ['www.', 'm.', 'music.']) {
    if (domain.startsWith(prefix)) domain = domain.slice(prefix.length);
  }

  if (domain === 'youtu.be') {
    const videoId = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    return YOUTUBE_ID_REGEX.test(videoId);
  }

  if (domain === 'youtube.com') {
    const path = parsed.pathname.replace(/\/+$/, '');

    // Formato padrão: /watch?v=ID (parse_qs do Python ignora valores vazios)
    if (path === '/watch') {
      const v = parsed.searchParams.getAll('v').filter(Boolean);
      return v.length === 1 && YOUTUBE_ID_REGEX.test(v[0]);
    }

    // Formatos de caminho direto: /shorts/ID, /live/ID, /embed/ID
    const parts = path.split('/').filter(Boolean);
    if (parts.length >= 2 && ['shorts', 'live', 'embed'].includes(parts[0])) {
      return YOUTUBE_ID_REGEX.test(parts[1]);
    }
  }

  return false;
}

/** Post, reel ou TV do Instagram. */
export function isInstagramUrl(url: unknown): boolean {
  const parsed = parse(url);
  if (!parsed) return false;

  let domain = parsed.host.toLowerCase();
  if (domain.startsWith('www.')) domain = domain.slice(4);

  if (domain === 'instagram.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    // Padrões comuns: /p/CODE/, /reel/CODE/, /reels/CODE/, /tv/CODE/
    if (parts.length >= 2 && ['p', 'reel', 'reels', 'tv'].includes(parts[0])) {
      return INSTAGRAM_CODE_REGEX.test(parts[1]);
    }
  }

  return false;
}

/** True se a URL for suportada (YouTube ou Instagram). */
export function isValidUrl(url: unknown): boolean {
  return isYoutubeUrl(url) || isInstagramUrl(url);
}
