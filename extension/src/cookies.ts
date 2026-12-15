/** Exportação opcional dos cookies da sessão no formato Netscape aceito pelo yt-dlp. */

import { isInstagramUrl, isValidUrl, isYoutubeUrl } from './validators';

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

/**
 * Cookies que o navegador mandaria para a URL (YouTube/Instagram: o domínio inteiro, como antes).
 * `extraUrl` (a página de origem) soma os cookies dela aos do CDN da mídia, sem duplicar.
 * Vão só para o backend local, que grava num temporário apagado ao terminar.
 */
export async function getCookiesNetscape(url: string, extraUrl?: string): Promise<string | undefined> {
  if (!chrome.cookies) return undefined; // permissão opcional "cookies" não concedida
  const domain = isYoutubeUrl(url) ? 'youtube.com' : isInstagramUrl(url) ? 'instagram.com' : null;
  const queries: chrome.cookies.GetAllDetails[] = domain
    ? [{ domain }]
    : [url, extraUrl].filter((u): u is string => !!u && isValidUrl(u)).map((u) => ({ url: u }));
  const all = (await Promise.all(queries.map((q) => chrome.cookies.getAll(q)))).flat();
  const unique = [...new Map(all.map((c) => [`${c.domain}|${c.path}|${c.name}`, c])).values()];
  return unique.length ? toNetscape(unique) : undefined;
}
