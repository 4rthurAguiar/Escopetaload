import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobState, StartMessage } from '../types';

// Service worker com chrome.* e fetch simulados: o recorte nunca pode virar download completo em silêncio
let listener: (msg: StartMessage) => void;
let onHeaders: (d: Partial<chrome.webRequest.OnHeadersReceivedDetails>) => void;
let onRemoved: (tabId: number) => void;
type Sent = { tabId: number; requestId: string; requestHeaders?: chrome.webRequest.HttpHeader[] };
let onSend: (d: Sent) => void;
let sendOptions: string[] = [];
let onError: (d: { requestId: string }) => void;
let onCompleted: (d: { requestId: string }) => void;
let state: JobState | undefined;
let session: Record<string, unknown> = {};
let badge = '';
let activeTab = 1;
const fetchMock = vi.fn();

vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('chrome', {
  runtime: { onMessage: { addListener: (fn: typeof listener) => (listener = fn) } },
  storage: {
    local: { get: async () => ({}) },
    session: {
      get: async (key: string) => (key in session ? { [key]: session[key] } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(session, items);
        if (items.job) state = items.job as JobState;
      },
      remove: async (key: string) => void delete session[key],
    },
  },
  action: { setBadgeText: async ({ text }: { text: string }) => void (badge = text), setBadgeBackgroundColor: async () => {} },
  notifications: { create: () => {} },
  downloads: { download: async () => {} },
  webRequest: {
    onHeadersReceived: { addListener: (fn: typeof onHeaders) => (onHeaders = fn) },
    onBeforeSendHeaders: {
      addListener: (fn: typeof onSend, _filter: unknown, options: string[]) => ((onSend = fn), (sendOptions = options)),
    },
    onErrorOccurred: { addListener: (fn: typeof onError) => (onError = fn) },
    onCompleted: { addListener: (fn: typeof onCompleted) => (onCompleted = fn) },
  },
  tabs: {
    query: async () => [{ id: activeTab }],
    onRemoved: { addListener: (fn: typeof onRemoved) => (onRemoved = fn) },
    onActivated: { addListener: () => {} },
  },
});
await import('../background');
const { pendingHeaders } = await import('../sniffer');

const clipMsg: StartMessage = { type: 'start', url: 'https://youtu.be/jNQXAC9IVRw', quality: 'best', useCookies: false, startTime: 5, endTime: 12 };

async function settle(): Promise<JobState | undefined> {
  await vi.waitFor(() => expect(['error', 'completed']).toContain(state?.status));
  return state;
}

describe('background: proteção do recorte', () => {
  beforeEach(() => {
    state = undefined;
    session = {};
    fetchMock.mockReset();
  });

  it('não cria o job quando o backend não anuncia clip', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'ok', ffmpeg: true })));
    listener(clipMsg);
    expect((await settle())?.error).toBe('O backend conectado não suporta recorte de trecho. Atualize ou reinicie o backend.');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(['http://127.0.0.1:8765/api/health']);
  });

  it('envia start_time/end_time quando o backend suporta recorte', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok', clip: true })))
      .mockResolvedValueOnce(new Response('{"detail":"parou aqui"}', { status: 400 }));
    listener(clipMsg);
    expect((await settle())?.error).toBe('parou aqui');
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('http://127.0.0.1:8765/api/downloads');
    expect(JSON.parse(init.body)).toEqual({ url: clipMsg.url, quality: 'best', start_time: 5, end_time: 12 });
  });

  it('repassa as preferências da Fase 2 e omite as que estão no padrão', async () => {
    fetchMock.mockResolvedValue(new Response('{"detail":"parou aqui"}', { status: 400 }));
    const base: StartMessage = { type: 'start', url: clipMsg.url, quality: '1080p', useCookies: false };
    listener({
      ...base, container: 'mkv', audioLangs: ['pt', 'en'], preferOriginalAudio: true, subtitles: true,
      subtitleLangs: ['pt-BR'], throttleRate: 2_000_000,
    });
    await settle();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      url: clipMsg.url, quality: '1080p', container: 'mkv', audio_langs: ['pt', 'en'], prefer_original_audio: true,
      subtitles: true, subtitle_langs: ['pt-BR'], throttle_rate: 2_000_000,
    });

    state = undefined;
    fetchMock.mockResolvedValue(new Response('{"detail":"parou aqui"}', { status: 400 }));
    listener({
      ...base, quality: '137', container: 'mp4', audioLangs: [], preferOriginalAudio: false, subtitles: false,
      subtitleLangs: ['en'], throttleRate: undefined,
    });
    await settle();
    // legendas desligadas não mandam idiomas de legenda
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ url: clipMsg.url, quality: '137' });
  });

  it('guarda título e thumbnail no estado do job do início ao fim (título final do backend prevalece)', async () => {
    const sse = [
      { status: 'downloading', percent: 45, message: 'Baixando [MP4]: 45.0%' },
      { status: 'completed', percent: 100, message: 'Concluído', title: 'Título real', filename: 'x.mp4' },
    ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    fetchMock
      .mockResolvedValueOnce(new Response('{"job_id":"j1"}', { status: 202 }))
      .mockResolvedValueOnce(new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } }));
    const set = vi.spyOn(chrome.storage.session, 'set');
    const thumbnail = 'https://i.ytimg.com/vi/x/hq.jpg';
    listener({ type: 'start', url: clipMsg.url, quality: 'best', useCookies: false, title: 'Título do card', thumbnail });
    expect((await settle())?.status).toBe('completed');
    const jobs = set.mock.calls.map(([items]) => (items as { job?: JobState }).job).filter((j): j is JobState => !!j);
    expect(jobs.map((j) => [j.status, j.title, j.thumbnail])).toEqual([
      ['queued', 'Título do card', thumbnail],
      ['downloading', 'Título do card', thumbnail],
      ['completed', 'Título real', thumbnail],
    ]);
    // prévia não vai ao backend
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: clipMsg.url, quality: 'best' });
    set.mockRestore();
  });

  it('download completo não consulta o health', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"parou aqui"}', { status: 400 }));
    listener({ ...clipMsg, startTime: undefined, endTime: undefined });
    await settle();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8765/api/downloads');
    expect(JSON.parse(init.body)).toEqual({ url: clipMsg.url, quality: 'best' });
  });
});

describe('background: sniffer de mídias', () => {
  const media = (tabId: number, url: string, type = 'other') =>
    onHeaders({ tabId, type: type as chrome.webRequest.ResourceType, url, initiator: 'https://site.com', responseHeaders: [] });
  const stored = (tabId: number) => ((session[`media_${tabId}`] ?? []) as { url: string }[]).map((m) => m.url);

  beforeEach(() => {
    session = {};
    badge = '';
    activeTab = 1;
    state = undefined;
    fetchMock.mockReset();
  });

  it('guarda por aba, deduplica, conta no badge e limpa ao navegar/fechar', async () => {
    media(1, 'https://cdn.site.com/a/master.m3u8?token=1');
    media(1, 'https://cdn.site.com/a/master.m3u8?token=2'); // mesma mídia, outro token
    media(1, 'https://cdn.site.com/b/video.mp4');
    media(1, 'https://site.com/app.js');
    media(2, 'https://outro.com/v.webm');
    media(-1, 'https://cdn.site.com/sem-aba.mp4');
    media(1, 'https://portal.edu.br/aula', 'sub_frame'); // iframe comum não entra
    media(2, 'https://beyond.spalla.io/player/?video=01a155f9-02dc-714d-837d-9749fbfbc8fb', 'sub_frame');
    media(1, 'https://cdn.site.com/play.mp4?id=1');
    media(1, 'https://cdn.site.com/play.mp4?id=2'); // id diferente: outra mídia
    await vi.waitFor(() => expect(stored(1)).toHaveLength(4));
    expect(badge).toBe('4');
    // repetida troca pela mais recente (token novo) sem sair do lugar
    expect(stored(1)).toEqual([
      'https://cdn.site.com/a/master.m3u8?token=2',
      'https://cdn.site.com/b/video.mp4',
      'https://cdn.site.com/play.mp4?id=1',
      'https://cdn.site.com/play.mp4?id=2',
    ]);
    expect(stored(2)).toEqual(['https://outro.com/v.webm', 'https://beyond.spalla.io/player/?video=01a155f9-02dc-714d-837d-9749fbfbc8fb']);

    media(1, 'https://site.com/outra-pagina', 'main_frame');
    await vi.waitFor(() => expect(badge).toBe(''));
    expect(stored(1)).toEqual([]);

    onRemoved(2);
    await vi.waitFor(() => expect(session).not.toHaveProperty('media_2'));
  });

  it('usa o Referer/Origin reais capturados e limpa o mapa temporário', async () => {
    expect(sendOptions).toEqual(['requestHeaders', 'extraHeaders']); // só leitura: sem 'blocking'
    onSend({ tabId: 1, requestId: 'r1', requestHeaders: [
      { name: 'Referer', value: 'https://site.com/curso/aula?id=3' }, { name: 'Origin', value: 'https://site.com' },
      { name: 'Cookie', value: 'nao=guardar' }] });
    expect(pendingHeaders.get('r1')).toEqual({ Referer: 'https://site.com/curso/aula?id=3', Origin: 'https://site.com' });
    onHeaders({ tabId: 1, requestId: 'r1', type: 'xmlhttprequest', url: 'https://cdn.site.com/m.m3u8', initiator: 'https://site.com', responseHeaders: [] });
    expect(pendingHeaders.has('r1')).toBe(false);
    await vi.waitFor(() => expect(stored(1)).toHaveLength(1));
    const [item] = session.media_1 as { headers: Record<string, string> }[];
    expect(item.headers).toMatchObject({ Referer: 'https://site.com/curso/aula?id=3', Origin: 'https://site.com' });

    onSend({ tabId: 1, requestId: 'r2' });
    onSend({ tabId: 1, requestId: 'r3' });
    onSend({ tabId: -1, requestId: 'sem-aba' });
    onError({ requestId: 'r2' });
    onCompleted({ requestId: 'r3' });
    expect(pendingHeaders.size).toBe(0);

    for (let i = 0; i < 600; i++) onSend({ tabId: 1, requestId: `x${i}` });
    expect(pendingHeaders.size).toBe(500); // teto: os mais antigos saem
    expect(pendingHeaders.has('x0')).toBe(false);
    expect(pendingHeaders.has('x599')).toBe(true);
    pendingHeaders.clear();
  });

  it('não sobrescreve o badge de um download em andamento', async () => {
    session.job = { status: 'downloading', percent: 40, message: '' };
    badge = '40%';
    media(1, 'https://cdn.site.com/v.mp4');
    await vi.waitFor(() => expect(stored(1)).toHaveLength(1));
    expect(badge).toBe('40%');
  });

  it('envia os headers capturados junto com o download', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"parou aqui"}', { status: 400 }));
    const headers = { Referer: 'https://site.com/', Origin: 'https://site.com' };
    listener({ type: 'start', url: 'https://cdn.site.com/v.m3u8', quality: 'best', useCookies: true, headers });
    await vi.waitFor(() => expect(state?.status).toBe('error'));
    // sem a permissão "cookies" (chrome.cookies ausente) não vai cookies_netscape; página não manda direct_media
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: 'https://cdn.site.com/v.m3u8', quality: 'best', headers });
  });

  it('stream do sniffer vai com direct_media', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"parou aqui"}', { status: 400 }));
    listener({ type: 'start', url: 'https://cdn.site.com/v.m3u8', quality: 'best', useCookies: false, directMedia: true });
    await vi.waitFor(() => expect(state?.status).toBe('error'));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: 'https://cdn.site.com/v.m3u8', quality: 'best', direct_media: true });
  });

  it('redirect 302 → 200 lista só a URL final, com os headers reais da requisição', async () => {
    const sent = [{ name: 'Referer', value: 'https://www.site.com/curso/aula/3' }, { name: 'Origin', value: 'https://www.site.com' }];
    onSend({ tabId: 1, requestId: 'r9', requestHeaders: sent });
    onHeaders({ tabId: 1, requestId: 'r9', statusCode: 302, type: 'xmlhttprequest', url: 'https://www.site.com/assets/9/index.m3u8',
      initiator: 'https://www.site.com', responseHeaders: [{ name: 'Location', value: 'https://cdn.site.com/9/index.m3u8' }] });
    expect(pendingHeaders.has('r9')).toBe(true); // o 200 final ainda vai precisar deles
    onHeaders({ tabId: 1, requestId: 'r9', statusCode: 200, type: 'xmlhttprequest', url: 'https://cdn.site.com/9/index.m3u8',
      initiator: 'https://www.site.com', responseHeaders: [] });
    expect(pendingHeaders.has('r9')).toBe(false);
    await vi.waitFor(() => expect(stored(1)).toEqual(['https://cdn.site.com/9/index.m3u8']));
    const [item] = session.media_1 as { headers: Record<string, string> }[];
    expect(item.headers).toMatchObject({ Referer: 'https://www.site.com/curso/aula/3', Origin: 'https://www.site.com' });

    onSend({ tabId: 1, requestId: 'r10' });
    onHeaders({ tabId: 1, requestId: 'r10', statusCode: 307, type: 'media', url: 'https://www.site.com/v.mp4', responseHeaders: [] });
    onError({ requestId: 'r10' }); // redirect que falhou: limpa no erro
    expect(pendingHeaders.size).toBe(0);
  });
});
