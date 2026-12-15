import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BgMessage, JobState, StartMessage } from '../types';

// Service worker com chrome.* e fetch simulados: o recorte nunca pode virar download completo em silêncio
let listener: (msg: BgMessage) => void;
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
let badgeColor = '';
let activeTab = 1;
const fetchMock = vi.fn();
const notifyMock = vi.fn();

vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('chrome', {
  runtime: { onMessage: { addListener: (fn: typeof listener) => (listener = fn) } },
  storage: {
    local: { get: async () => ({}) },
    session: {
      // cópia, como o chrome.storage real: mexer no objeto lido não altera o guardado
      get: async (key: string) => (key in session ? { [key]: structuredClone(session[key]) } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(session, items);
        // o download mais recente do mapa
        if (items.jobs) state = Object.values(items.jobs as Record<string, JobState>).sort((a, b) => a.createdAt - b.createdAt).at(-1);
      },
      remove: async (key: string) => void delete session[key],
    },
  },
  action: {
    setBadgeText: async ({ text }: { text: string }) => void (badge = text),
    setBadgeBackgroundColor: async ({ color }: { color: string }) => void (badgeColor = color),
  },
  notifications: { create: notifyMock },
  downloads: { download: async () => 42 },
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
    const jobs = set.mock.calls.map(([items]) => Object.values((items as { jobs?: Record<string, JobState> }).jobs ?? {})[0]);
    // queued, jobId do backend, progresso, conclusão e o downloadId do chrome.downloads
    expect(jobs.map((j) => [j.status, j.title, j.thumbnail])).toEqual([
      ['queued', 'Título do card', thumbnail],
      ['queued', 'Título do card', thumbnail],
      ['downloading', 'Título do card', thumbnail],
      ['completed', 'Título real', thumbnail],
      ['completed', 'Título real', thumbnail],
    ]);
    expect([jobs.at(-1)!.jobId, jobs.at(-1)!.downloadId]).toEqual(['j1', 42]);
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
    session.jobs = { a: { id: 'a', createdAt: 1, status: 'downloading', percent: 40, message: '' } };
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

/** SSE controlado pelo teste: cada push vira um evento, na hora. */
function sseStream() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    push: (e: object) => ctrl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)),
    close: () => ctrl.close(),
  };
}

describe('background: fila de downloads paralelos', () => {
  const jobs = () => (session.jobs ?? {}) as Record<string, JobState>;
  const byJobId = (jobId: string) => Object.values(jobs()).find((j) => j.jobId === jobId)!;
  const start = (n: number, extra: Partial<StartMessage> = {}) =>
    listener({ type: 'start', url: `https://youtu.be/v${n}`, quality: 'best', useCookies: false, title: `Vídeo ${n}`, ...extra });
  let streams: Record<string, ReturnType<typeof sseStream>>;

  beforeEach(() => {
    session = {};
    badge = '';
    state = undefined;
    streams = {};
    notifyMock.mockReset();
    fetchMock.mockReset();
    let created = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ job_id: `j${++created}` }), { status: 202 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      const jobId = url.match(/downloads\/(j\d+)\/events/)![1];
      init?.signal?.addEventListener('abort', () => streams[jobId].response.body?.cancel().catch(() => {}));
      return (streams[jobId] = sseStream()).response;
    });
  });

  it('dois downloads em paralelo não sobrescrevem um ao outro; badge mostra % com 1 e N↓ com 2+', async () => {
    start(1);
    await vi.waitFor(() => expect(streams.j1).toBeDefined());
    streams.j1.push({ status: 'downloading', percent: 45, message: 'Baixando: 45%' });
    await vi.waitFor(() => expect(badge).toBe('45%'));
    expect(badgeColor).toBe('#f97316');

    start(2);
    await vi.waitFor(() => expect(streams.j2).toBeDefined());
    // eventos intercalados dos dois SSEs, em rajada
    for (let p = 1; p <= 5; p++) {
      streams.j1.push({ status: 'downloading', percent: 50 + p, message: '' });
      streams.j2.push({ status: 'downloading', percent: p, message: '' });
    }
    await vi.waitFor(() => expect([byJobId('j1')?.percent, byJobId('j2')?.percent]).toEqual([55, 5]));
    expect(badge).toBe('2↓');

    streams.j2.push({ status: 'completed', percent: 100, message: 'ok', title: 'Dois' });
    streams.j2.close();
    await vi.waitFor(() => expect(byJobId('j2').downloadId).toBe(42));
    expect(badge).toBe('55%');
    streams.j1.push({ status: 'error', percent: 0, message: 'Erro', error: 'falhou' });
    streams.j1.close();
    await vi.waitFor(() => expect(byJobId('j1').status).toBe('error'));
    expect(Object.keys(jobs())).toHaveLength(2);
    // sem downloads ativos: volta para a contagem azul de mídias da aba
    await vi.waitFor(() => expect([badge, badgeColor]).toEqual(['', '#0ea5e9']));
    expect(notifyMock.mock.calls.map(([n]) => n.title).sort()).toEqual(['Download concluído', 'Erro no download']);
  });

  it('cancel aborta só aquele SSE, manda DELETE e grava "cancelled" sem notificar erro', async () => {
    start(1);
    start(2);
    await vi.waitFor(() => expect(streams.j1 && streams.j2).toBeDefined());
    streams.j1.push({ status: 'downloading', percent: 30, message: '' });
    await vi.waitFor(() => expect(byJobId('j1').percent).toBe(30));
    listener({ type: 'cancel', id: byJobId('j1').id });
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true));
    const deleted = fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url);
    expect(deleted).toEqual(['http://127.0.0.1:8765/api/downloads/j1']);
    expect(byJobId('j1')).toMatchObject({ status: 'cancelled', message: 'Cancelado' });

    streams.j2.push({ status: 'downloading', percent: 70, message: '' }); // o outro segue
    await vi.waitFor(() => expect(byJobId('j2').percent).toBe(70));
    await new Promise((r) => setTimeout(r, 20));
    expect(byJobId('j1').status).toBe('cancelled'); // o abort não virou erro
    expect(notifyMock).not.toHaveBeenCalled();
    expect(badge).toBe('70%');
  });

  it('retry reinicia o pedido salvo no mesmo item, relendo cookies frescos', async () => {
    let n = 0;
    (chrome as unknown as { cookies?: unknown }).cookies = {
      getAll: async () => [{ domain: '.youtube.com', hostOnly: false, path: '/', secure: true, session: true, name: 'SID', value: `v${++n}` }],
    };
    start(1, { useCookies: true, quality: '720p' });
    await vi.waitFor(() => expect(streams.j1).toBeDefined());
    streams.j1.push({ status: 'error', percent: 0, message: 'Erro', error: 'rede caiu' });
    streams.j1.close();
    await vi.waitFor(() => expect(byJobId('j1')?.status).toBe('error'));
    const { id, request } = byJobId('j1');
    expect(request).toMatchObject({ url: 'https://youtu.be/v1', quality: '720p', useCookies: true });

    listener({ type: 'retry', id });
    await vi.waitFor(() => expect(streams.j2).toBeDefined());
    expect(Object.keys(jobs())).toEqual([id]); // mesmo item, sem duplicar
    expect(jobs()[id]).toMatchObject({ jobId: 'j2', status: 'queued' });
    expect(jobs()[id].error).toBeUndefined();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
    expect(posts.map((b) => [b.quality, b.cookies_netscape.includes('SID\tv1'), b.cookies_netscape.includes('SID\tv2')]))
      .toEqual([['720p', true, false], ['720p', false, true]]);
    delete (chrome as unknown as { cookies?: unknown }).cookies;
    streams.j2.close();
  });

  it('dismiss remove só terminais; clearCompleted remove os concluídos', async () => {
    const job = (id: string, status: JobState['status']): JobState => ({ id, createdAt: 1, status, percent: 0, message: '' });
    session.jobs = { a: job('a', 'completed'), b: job('b', 'error'), c: job('c', 'downloading'), d: job('d', 'cancelled'), e: job('e', 'completed') };
    listener({ type: 'dismiss', id: 'c' }); // ativo fica
    listener({ type: 'dismiss', id: 'b' });
    await vi.waitFor(() => expect(Object.keys(jobs())).toEqual(['a', 'c', 'd', 'e']));
    listener({ type: 'clearCompleted' });
    await vi.waitFor(() => expect(Object.keys(jobs())).toEqual(['c', 'd']));
  });
});
