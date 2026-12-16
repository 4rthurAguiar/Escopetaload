/**
 * Validação de URLs: YouTube e Instagram (porte 1:1 de meu_video_downloader/src/utils/validators.py)
 * e qualquer outro site http(s) público. O backend repete a checagem resolvendo o DNS (proteção contra SSRF).
 */

// Identificadores de vídeo do YouTube (11 caracteres alfanuméricos com hífens/underscores)
const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

// Código de idioma aceito pelo backend (pt, en, pt-BR)
const LANG_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/;

/** "pt, en; pt-BR" -> ["pt", "en", "pt-BR"]: descarta inválidos e repetidos, no máximo 10 (limite do backend). */
export function parseLangs(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((lang) => LANG_REGEX.test(lang)))].slice(0, 10);
}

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

/** IPv4 de loopback, privados, link-local, CGNAT, multicast e reservados. */
const LOCAL_IPV4 = /^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./;

/** Hosts locais óbvios; nomes que resolvem para a rede local só o backend consegue barrar. */
function isLocalHost(host: string): boolean {
  if (host.startsWith('[')) {
    // URL normaliza IPv6: [::1], [::], [::ffff:7f00:1] (IPv4 mapeado), fc00::/7 e fe80::/10
    return /^\[(::1?|::ffff:.*|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*)\]$/.test(host);
  }
  return host === 'localhost' || /\.(localhost|local|internal)$/.test(host) || (/^[\d.]+$/.test(host) && LOCAL_IPV4.test(host + '.')) || !host.includes('.');
}

/** True se a URL for suportada: YouTube/Instagram ou qualquer http(s) de host público. */
export function isValidUrl(url: unknown): boolean {
  if (isYoutubeUrl(url) || isInstagramUrl(url)) return true;
  // Esquemas fora de http(s) (chrome://, about:, file://, edge://...) não podem virar "https://chrome://..."
  if (typeof url === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(url.trim()) && !/^https?:\/\//i.test(url.trim())) return false;
  const parsed = parse(url);
  return !!parsed && !isLocalHost(parsed.hostname.toLowerCase());
}

/** Domínio de uma URL; texto que não é URL (link colado sem "https://") volta como veio. */
export function hostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
