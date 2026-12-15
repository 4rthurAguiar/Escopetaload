import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCookiesNetscape, toNetscape } from '../cookies';
import { readSse } from '../sse';

const base: chrome.cookies.Cookie = {
  name: 'SID',
  value: 'abc',
  domain: '.youtube.com',
  hostOnly: false,
  path: '/',
  secure: true,
  httpOnly: false,
  session: false,
  expirationDate: 1893456000.75,
  sameSite: 'no_restriction',
  storeId: '0',
};

describe('toNetscape', () => {
  it('formata cookies de domínio, hostOnly, httpOnly e de sessão', () => {
    const text = toNetscape([
      base,
      { ...base, name: 'PREF', domain: 'www.youtube.com', hostOnly: true, secure: false, session: true, expirationDate: undefined },
      { ...base, name: 'HSID', httpOnly: true },
    ]);
    expect(text).toBe(
      [
        '# Netscape HTTP Cookie File',
        '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabc',
        'www.youtube.com\tFALSE\t/\tFALSE\t0\tPREF\tabc',
        '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tHSID\tabc',
        '',
      ].join('\n'),
    );
  });

  it('gera só o cabeçalho sem cookies', () => {
    expect(toNetscape([])).toBe('# Netscape HTTP Cookie File\n');
  });
});

describe('readSse', () => {
  it('junta eventos quebrados entre chunks', async () => {
    const chunks = ['data: {"status":"downloading","percent":5,', '"message":"a"}\n\ndata: {"status":"completed",', '"percent":100,"message":"ok"}\n\n'];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    });
    const events = [];
    for await (const e of readSse(body)) events.push(e);
    expect(events).toEqual([
      { status: 'downloading', percent: 5, message: 'a' },
      { status: 'completed', percent: 100, message: 'ok' },
    ]);
  });
});

describe('getCookiesNetscape', () => {
  afterEach(() => vi.unstubAllGlobals());
  const jar: Record<string, chrome.cookies.Cookie[]> = {
    'https://cdn.site.com/v.m3u8': [{ ...base, domain: '.cdn.site.com', name: 'CloudFront-Policy' }, { ...base, domain: '.site.com', name: 'sessao' }],
    'https://site.com/aula/1': [{ ...base, domain: '.site.com', name: 'sessao' }, { ...base, domain: 'site.com', hostOnly: true, name: 'csrf' }],
  };
  const stubCookies = () => {
    const getAll = vi.fn(async (q: chrome.cookies.GetAllDetails) => (q.url ? jar[q.url] ?? [] : [{ ...base, name: q.domain! }]));
    vi.stubGlobal('chrome', { cookies: { getAll } });
    return getAll;
  };
  const names = (text?: string) => text?.split('\n').slice(1, -1).map((l) => l.split('\t')[5]);

  it('sem a permissão cookies devolve undefined', async () => {
    vi.stubGlobal('chrome', {});
    expect(await getCookiesNetscape('https://site.com/aula/1')).toBeUndefined();
  });

  it('site genérico usa os cookies da URL e soma os da página sem duplicar', async () => {
    const getAll = stubCookies();
    expect(names(await getCookiesNetscape('https://cdn.site.com/v.m3u8'))).toEqual(['CloudFront-Policy', 'sessao']);
    expect(names(await getCookiesNetscape('https://cdn.site.com/v.m3u8', 'https://site.com/aula/1'))).toEqual([
      'CloudFront-Policy', 'sessao', 'csrf']);
    expect(getAll).toHaveBeenCalledWith({ url: 'https://site.com/aula/1' });
  });

  it('YouTube/Instagram continuam pelo domínio; sem cookies ou URL local devolve undefined', async () => {
    const getAll = stubCookies();
    expect(names(await getCookiesNetscape('https://youtu.be/dQw4w9WgXcQ', 'https://site.com/aula/1'))).toEqual(['youtube.com']);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(await getCookiesNetscape('https://outro.com/nada.mp4')).toBeUndefined();
    expect(await getCookiesNetscape('http://127.0.0.1:8765/x', 'http://192.168.0.1/')).toBeUndefined();
  });
});
