import { describe, expect, it } from 'vitest';
import { toNetscape } from '../cookies';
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
