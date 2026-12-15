/** Exportação opcional dos cookies da sessão no formato Netscape aceito pelo yt-dlp. */

import { isInstagramUrl, isYoutubeUrl } from './validators';

export function toNetscape(cookies: chrome.cookies.Cookie[]): string {
  const lines = cookies.map((c) =>
    [
      (c.httpOnly ? '#HttpOnly_' : '') + c.domain,
      // Cookies de domínio (não hostOnly) já vêm com "." inicial do Chrome, como o formato exige
      c.hostOnly ? 'FALSE' : 'TRUE',
      c.path,
      c.secure ? 'TRUE' : 'FALSE',
      c.session || !c.expirationDate ? 0 : Math.floor(c.expirationDate),
      c.name,
      c.value,
    ].join('\t'),
  );
  return ['# Netscape HTTP Cookie File', ...lines, ''].join('\n');
}

/** Só YouTube/Instagram têm permissão de cookies: outros sites seguem sem (undefined). */
export async function getCookiesNetscape(url: string): Promise<string | undefined> {
  const domain = isYoutubeUrl(url) ? 'youtube.com' : isInstagramUrl(url) ? 'instagram.com' : null;
  return domain ? toNetscape(await chrome.cookies.getAll({ domain })) : undefined;
}
