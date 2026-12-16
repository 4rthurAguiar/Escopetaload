import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BgMessage, HistoryEntry, JobState, StartMessage } from '../types';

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
let activeUrl: string | undefined;
let onInstalled: () => void;
let onMenuClick: (info: Partial<chrome.contextMenus.OnClickData>, tab?: Partial<chrome.tabs.Tab>) => void;
let onCommand: (command: string) => void;
const menuCreate = vi.fn();
let local: Record<string, unknown> = { dockMode: 'sidebar' }; // chrome.storage.local
let panelBehavior: unknown; // fora de vi.fn: o import roda antes dos testes, que limpam os mocks
const setPanelBehavior = async (behavior: unknown) => void (panelBehavior = behavior);
const fetchMock = vi.fn();
const notifyMock = vi.fn();
const downloadMock = vi.fn(async (_options: chrome.downloads.DownloadOptions) => 42);
let offscreenOpen = false;
// lenta de propósito: inícios simultâneos chegam enquanto o documento ainda está sendo criado
const createDocument = vi.fn(async (_params: chrome.offscreen.CreateParameters) => {
  await new Promise((r) => setTimeout(r, 10));
  offscreenOpen = true;
});
const sendMessage = vi.fn(async (_msg: BgMessage) => {});
const sounds = () => sendMessage.mock.calls.map(([m]) => (m.type === 'playSound' ? m.sound : m.type));

vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('chrome', {
  runtime: {
    onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
    onInstalled: { addListener: (fn: typeof onInstalled) => (onInstalled = fn) },
    sendMessage,
  },
  offscreen: { hasDocument: async () => offscreenOpen, createDocument },
  contextMenus: {
    removeAll: (done: () => void) => done(),
    create: menuCreate,
    onClicked: { addListener: (fn: typeof onMenuClick) => (onMenuClick = fn) },
  },
  commands: { onCommand: { addListener: (fn: typeof onCommand) => (onCommand = fn) } },
  storage: {
    local: {
      get: async (keys: string | string[]) => structuredClone(Object.fromEntries([keys].flat().filter((k) => k in local).map((k) => [k, local[k]]))),
      set: async (items: Record<string, unknown>) => void Object.assign(local, structuredClone(items)),
    },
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
  sidePanel: { setPanelBehavior },
  downloads: { download: downloadMock },
  webRequest: {
    onHeadersReceived: { addListener: (fn: typeof onHeaders) => (onHeaders = fn) },
    onBeforeSendHeaders: {
      addListener: (fn: typeof onSend, _filter: unknown, options: string[]) => ((onSend = fn), (sendOptions = options)),
    },
    onErrorOccurred: { addListener: (fn: typeof onError) => (onError = fn) },
    onCompleted: { addListener: (fn: typeof onCompleted) => (onCompleted = fn) },
  },
  tabs: {
    query: async () => [{ id: activeTab, url: activeUrl }],
    onRemoved: { addListener: (fn: typeof onRemoved) => (onRemoved = fn) },
    onActivated: { addListener: () => {} },
  },
});
await import('../background');
const { pendingHeaders } = await import('../sniffer');

it('aplica a preferência de barra lateral salva ao iniciar o service worker', async () => {
  await vi.waitFor(() => expect(panelBehavior).toEqual({ openPanelOnActionClick: true }));
});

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
    ].map((e) => `data: ${JSON.stringify({ jobs: { j1: e } })}\n\n`).join('');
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

  it('histórico: download concluído só é gravado com o histórico ativado (opt-in)', async () => {
    const sse = `data: ${JSON.stringify({ jobs: { j1: { status: 'completed', percent: 100, message: 'Concluído', title: 'Aula 1', filename: 'aula1.mp4' } } })}\n\n`;
    const complete = (msg: StartMessage) => {
      state = undefined;
      fetchMock
        .mockResolvedValueOnce(new Response('{"job_id":"j1"}', { status: 202 }))
        .mockResolvedValueOnce(new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } }));
      listener(msg);
      return settle();
    };
    const stream: StartMessage = {
      type: 'start', url: 'https://cdn.escola.com/hls/master.m3u8', quality: '720p', useCookies: true, directMedia: true,
      headers: { Referer: 'https://player.escola.com/' }, sourceUrl: 'https://escola.com/aula/1', title: 'cdn.escola.com',
      thumbnail: 'https://escola.com/t.jpg',
    };
    local = {};
    expect((await complete(stream))?.status).toBe('completed');
    expect(local.history).toBeUndefined(); // padrão: desativado

    local = { historyEnabled: true };
    await complete(stream);
    await vi.waitFor(() => expect(local.history).toHaveLength(1));
    const [saved] = local.history as HistoryEntry[];
    expect(saved).toMatchObject({
      title: 'Aula 1', url: stream.url, sourceUrl: 'https://escola.com/aula/1', host: 'escola.com', thumbnail: stream.thumbnail,
      filename: 'aula1.mp4', quality: '720p', downloadId: 42, request: stream,
    });
    expect(JSON.stringify(saved)).not.toMatch(/cookies_netscape/); // pedido salvo nunca leva cookies

    // Sem sourceUrl (pedido antigo): a origem é o Referer capturado
    const { sourceUrl: _, ...noSource } = stream;
    await complete(noSource);
    await vi.waitFor(() => expect(local.history).toHaveLength(2));
    expect((local.history as HistoryEntry[])[0]).toMatchObject({ sourceUrl: 'https://player.escola.com/', host: 'player.escola.com' });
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

/** SSE controlado pelo teste: cada push vira um evento, na hora; abortar o fetch derruba a leitura, como no Chrome. */
function sseStream(signal?: AbortSignal) {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
  const fail = (err: unknown) => {
    try {
      ctrl.error(err);
    } catch {
      // já fechado
    }
  };
  signal?.addEventListener('abort', () => fail(new DOMException('Aborted', 'AbortError')));
  return {
    signal,
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    push: (e: object) => ctrl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)),
    close: () => ctrl.close(),
    fail,
  };
}

describe('background: fila de downloads paralelos (1 SSE compartilhado)', () => {
  const jobs = () => (session.jobs ?? {}) as Record<string, JobState>;
  const byJobId = (jobId: string) => Object.values(jobs()).find((j) => j.jobId === jobId)!;
  const start = (n: number, extra: Partial<StartMessage> = {}) =>
    listener({ type: 'start', url: `https://youtu.be/v${n}`, quality: 'best', useCookies: false, title: `Vídeo ${n}`, ...extra });
  const ev = (status: JobState['status'], percent = 0, extra: object = {}) => ({ status, percent, message: '', ...extra });
  let conns: ReturnType<typeof sseStream>[];
  const live = () => conns.at(-1)!;
  const push = (snapshot: Record<string, object>) => live().push({ jobs: snapshot });
  const sseCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/downloads/events'));

  beforeEach(() => {
    session = {};
    badge = '';
    state = undefined;
    conns = [];
    notifyMock.mockReset();
    downloadMock.mockClear();
    fetchMock.mockReset();
    let created = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ job_id: `j${++created}` }), { status: 202 });
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (url.endsWith('/api/downloads/events')) {
        conns.push(sseStream(init?.signal ?? undefined));
        return live().response;
      }
      throw new Error(`fetch inesperado: ${url}`);
    });
  });

  // Isolamento: download que um teste deixou ativo manteria o SSE compartilhado aberto para o próximo
  afterEach(async () => {
    const active = () => Object.values(jobs()).filter((j) => ['queued', 'downloading', 'processing'].includes(j.status));
    active().forEach((j) => listener({ type: 'cancel', id: j.id }));
    await vi.waitFor(() => expect(active()).toEqual([]));
  });

  it('dois downloads em paralelo não sobrescrevem um ao outro; badge mostra % com 1 e N↓ com 2+', async () => {
    start(1);
    await vi.waitFor(() => expect(byJobId('j1')).toBeDefined());
    await vi.waitFor(() => expect(conns).toHaveLength(1));
    push({ j1: ev('downloading', 45) });
    await vi.waitFor(() => expect(badge).toBe('45%'));
    expect(badgeColor).toBe('#f97316');

    start(2);
    await vi.waitFor(() => expect(byJobId('j2')).toBeDefined());
    // snapshots em rajada com os dois jobs
    for (let p = 1; p <= 5; p++) push({ j1: ev('downloading', 50 + p), j2: ev('downloading', p) });
    await vi.waitFor(() => expect([byJobId('j1')?.percent, byJobId('j2')?.percent]).toEqual([55, 5]));
    expect(badge).toBe('2↓');

    push({ j1: ev('downloading', 55), j2: ev('completed', 100, { title: 'Dois' }) });
    await vi.waitFor(() => expect(byJobId('j2').downloadId).toBe(42));
    expect(badge).toBe('55%');
    push({ j1: ev('error', 0, { error: 'falhou' }), j2: ev('completed', 100, { title: 'Dois' }) });
    await vi.waitFor(() => expect(byJobId('j1').status).toBe('error'));
    expect(Object.keys(jobs())).toHaveLength(2);
    // sem downloads ativos: volta para a contagem azul de mídias da aba e fecha o SSE compartilhado
    await vi.waitFor(() => expect([badge, badgeColor]).toEqual(['', '#0ea5e9']));
    expect(live().signal?.aborted).toBe(true);
    expect(sseCalls()).toHaveLength(1);
    expect(notifyMock.mock.calls.map(([n]) => n.title).sort()).toEqual(['Download concluído', 'Erro no download']);
  });

  it('6 downloads simultâneos usam 1 conexão SSE; cada concluído baixa uma vez; cancelar um não para os outros', async () => {
    for (let n = 1; n <= 6; n++) start(n);
    await vi.waitFor(() => expect(Object.values(jobs()).filter((j) => j.jobId)).toHaveLength(6));
    expect(sseCalls()).toHaveLength(1); // o Chrome tem só 6 sockets por origem: sobram 5 para POST/DELETE/probe
    const all = (status: JobState['status'], percent = 0) =>
      Object.fromEntries(['j1', 'j2', 'j3', 'j4', 'j5', 'j6'].map((j) => [j, ev(status, percent)]));
    push(all('downloading', 10));
    await vi.waitFor(() => expect(Object.values(jobs()).every((j) => j.percent === 10)).toBe(true));
    expect(badge).toBe('6↓');

    listener({ type: 'cancel', id: byJobId('j3').id });
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true));
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url))
      .toEqual(['http://127.0.0.1:8765/api/downloads/j3']);
    expect(live().signal?.aborted).toBe(false); // os outros 5 seguem no mesmo stream

    // o backend ainda manda o j3 cancelado; j1/j2 concluem e o snapshot repetido não baixa de novo
    const done = { ...all('downloading', 50), j1: ev('completed', 100), j2: ev('completed', 100), j3: ev('cancelled') };
    push(done);
    push(done);
    await vi.waitFor(() => expect(downloadMock).toHaveBeenCalledTimes(2));
    expect(downloadMock.mock.calls.map(([o]) => o.url).sort()).toEqual([
      'http://127.0.0.1:8765/api/downloads/j1/file', 'http://127.0.0.1:8765/api/downloads/j2/file',
    ]);
    expect(byJobId('j3').status).toBe('cancelled');
    expect([byJobId('j4').percent, byJobId('j4').status]).toEqual([50, 'downloading']);

    push({ ...done, j4: ev('completed', 100), j5: ev('completed', 100), j6: ev('error', 0, { error: 'x' }) });
    await vi.waitFor(() => expect(downloadMock).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(live().signal?.aborted).toBe(true)); // nada ativo: fecha o stream
    expect(sseCalls()).toHaveLength(1);
    expect(notifyMock.mock.calls.map(([n]) => n.title).filter((t) => t === 'Erro no download')).toHaveLength(1);
  });

  it('backend caiu no meio: jobs ativos viram erro claro em vez de ficarem presos', async () => {
    start(1);
    start(2);
    await vi.waitFor(() => expect(Object.values(jobs()).filter((j) => j.jobId)).toHaveLength(2));
    push({ j1: ev('downloading', 20), j2: ev('queued') });
    await vi.waitFor(() => expect(byJobId('j1').percent).toBe(20));
    live().fail(new TypeError('network error'));
    await vi.waitFor(() => expect([byJobId('j1').status, byJobId('j2').status]).toEqual(['error', 'error']));
    expect(byJobId('j1').error).toBe('Backend offline ou inacessível.');
  });

  it('job que o backend não conhece mais (reiniciado) vira erro quando o stream fecha', async () => {
    start(1);
    await vi.waitFor(() => expect(conns).toHaveLength(1));
    push({ j1: ev('downloading', 5) });
    await vi.waitFor(() => expect(byJobId('j1').percent).toBe(5));
    start(2); // passa a ser seguido com esta conexão já aberta: ela pode fechar antes de vê-lo
    await vi.waitFor(() => expect(byJobId('j2')).toBeDefined());
    live().close();
    await vi.waitFor(() => expect(conns).toHaveLength(2)); // reconecta: ainda há jobs ativos
    push({}); // backend reiniciado: não conhece j1 nem j2
    live().close();
    await vi.waitFor(() => expect([byJobId('j1').status, byJobId('j2').status]).toEqual(['error', 'error']));
    expect(byJobId('j1').error).toBe('Conexão com o backend interrompida.');
    expect(conns).toHaveLength(2); // sem reconectar em loop
  });

  it('cancel grava "cancelled" sem notificar erro, mesmo com o backend confirmando depois', async () => {
    start(1);
    start(2);
    await vi.waitFor(() => expect(Object.values(jobs()).filter((j) => j.jobId)).toHaveLength(2));
    push({ j1: ev('downloading', 30), j2: ev('downloading', 10) });
    await vi.waitFor(() => expect(byJobId('j1').percent).toBe(30));
    listener({ type: 'cancel', id: byJobId('j1').id });
    await vi.waitFor(() => expect(byJobId('j1')).toMatchObject({ status: 'cancelled', message: 'Cancelado' }));

    push({ j1: ev('cancelled'), j2: ev('downloading', 70) }); // o outro segue
    await vi.waitFor(() => expect(byJobId('j2').percent).toBe(70));
    await new Promise((r) => setTimeout(r, 20));
    expect(byJobId('j1').status).toBe('cancelled');
    expect(notifyMock).not.toHaveBeenCalled();
    expect(badge).toBe('70%');
  });

  it('retry reinicia o pedido salvo no mesmo item, relendo cookies frescos', async () => {
    let n = 0;
    (chrome as unknown as { cookies?: unknown }).cookies = {
      getAll: async () => [{ domain: '.youtube.com', hostOnly: false, path: '/', secure: true, session: true, name: 'SID', value: `v${++n}` }],
    };
    start(1, { useCookies: true, quality: '720p' });
    await vi.waitFor(() => expect(byJobId('j1')).toBeDefined());
    await vi.waitFor(() => expect(conns).toHaveLength(1));
    push({ j1: ev('error', 0, { error: 'rede caiu' }) });
    await vi.waitFor(() => expect(byJobId('j1')?.status).toBe('error'));
    const { id, request } = byJobId('j1');
    expect(request).toMatchObject({ url: 'https://youtu.be/v1', quality: '720p', useCookies: true });

    listener({ type: 'retry', id });
    await vi.waitFor(() => expect(jobs()[id]?.jobId).toBe('j2'));
    expect(Object.keys(jobs())).toEqual([id]); // mesmo item, sem duplicar
    expect(jobs()[id]).toMatchObject({ status: 'queued' });
    expect(jobs()[id].error).toBeUndefined();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init.body));
    expect(posts.map((b) => [b.quality, b.cookies_netscape.includes('SID\tv1'), b.cookies_netscape.includes('SID\tv2')]))
      .toEqual([['720p', true, false], ['720p', false, true]]);
    delete (chrome as unknown as { cookies?: unknown }).cookies;
    await vi.waitFor(() => expect(conns).toHaveLength(2));
    push({ j2: ev('cancelled') });
    await vi.waitFor(() => expect(live().signal?.aborted).toBe(true));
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

  it('sons: engatilha a cada início (1 offscreen só), atira 1x só no concluído; desligado em ⚙ silencia', async () => {
    offscreenOpen = false;
    createDocument.mockClear();
    sendMessage.mockClear();
    start(1);
    start(2);
    start(3);
    await vi.waitFor(() => expect(Object.values(jobs()).filter((j) => j.jobId)).toHaveLength(3));
    await vi.waitFor(() => expect(sounds()).toEqual(['cock', 'cock', 'cock']));
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(createDocument.mock.calls[0][0]).toMatchObject({ url: 'offscreen/offscreen.html', reasons: ['AUDIO_PLAYBACK'] });

    listener({ type: 'cancel', id: byJobId('j3').id });
    await vi.waitFor(() => expect(byJobId('j3').status).toBe('cancelled'));
    const done = { j1: ev('completed', 100), j2: ev('error', 0, { error: 'x' }), j3: ev('cancelled') };
    push(done);
    push(done); // snapshot repetido não atira de novo
    await vi.waitFor(() => expect([byJobId('j1').downloadId, byJobId('j2').status]).toEqual([42, 'error']));
    await new Promise((r) => setTimeout(r, 20));
    expect(sounds()).toEqual(['cock', 'cock', 'cock', 'fire']);
    expect(createDocument).toHaveBeenCalledTimes(1); // já aberto: reaproveitado

    sendMessage.mockClear();
    local.soundEnabled = false;
    start(4);
    await vi.waitFor(() => expect(conns).toHaveLength(2));
    push({ j4: ev('completed', 100) });
    await vi.waitFor(() => expect(byJobId('j4').downloadId).toBe(42));
    await new Promise((r) => setTimeout(r, 20));
    expect(sendMessage).not.toHaveBeenCalled();
    delete local.soundEnabled;
  });

  // Por último: o modo legado vale até o service worker reiniciar
  it('backend da Fase 2 (sem /api/downloads/events) cai no SSE por job', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response('{"job_id":"old1"}', { status: 202 });
      if (url.endsWith('/api/downloads/events')) return new Response('{"detail":"Method Not Allowed"}', { status: 405 });
      const event = { status: 'completed', percent: 100, message: 'ok', title: 'Antigo' };
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    start(1);
    await vi.waitFor(() => expect(byJobId('old1')?.downloadId).toBe(42));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('http://127.0.0.1:8765/api/downloads/old1/events');
    expect(byJobId('old1')).toMatchObject({ status: 'completed', title: 'Antigo' });
  });
});

describe('background: Fase 5 (nome/subpasta, menu de contexto, Alt+Down)', () => {
  const completed = (extra: object = {}) => ({ status: 'completed', percent: 100, message: 'Concluído', title: 'Aula 1', filename: 'Aula 1 [x].mp4', ...extra });
  // SSE único da fila ou, depois do teste do backend da Fase 2 (estado do módulo), o SSE por job
  const backend = (event = completed()) => fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response('{"job_id":"j1"}', { status: 202 });
    const data = url.endsWith('/api/downloads/events') ? { jobs: { j1: event } } : event;
    return new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const posted = () => JSON.parse(fetchMock.mock.calls[0][1]!.body);

  beforeEach(() => {
    state = undefined;
    session = {};
    local = {};
    activeTab = 1;
    activeUrl = undefined;
    fetchMock.mockReset();
    downloadMock.mockReset();
    downloadMock.mockResolvedValue(42);
    notifyMock.mockReset();
  });

  it('concluído: filename com subpasta da regra e template ({canal} do backend); Renomear vence o template', async () => {
    local = { defaultSubfolder: 'EscopetaLoad', siteRules: [{ domain: 'youtube.com', subfolder: 'YouTube', template: '{canal} - {titulo}' }] };
    backend(completed({ channel: 'Prof' }));
    listener({ type: 'start', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', quality: 'best', useCookies: false });
    await settle();
    expect(downloadMock).toHaveBeenLastCalledWith({ url: 'http://127.0.0.1:8765/api/downloads/j1/file', filename: 'YouTube/Prof - Aula 1.mp4' });
    expect(posted()).not.toHaveProperty('customName'); // não vai ao backend

    state = undefined;
    fetchMock.mockReset();
    backend(completed({ channel: 'Prof' }));
    listener({ type: 'start', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', quality: 'best', useCookies: false, customName: 'Meu nome' });
    await settle();
    expect(downloadMock).toHaveBeenLastCalledWith(expect.objectContaining({ filename: 'YouTube/Meu nome.mp4' }));

    // Outro site: só a subpasta padrão com o nome do backend; sem nada configurado, sem filename
    for (const [prefs, expected] of [[{ defaultSubfolder: 'EscopetaLoad' }, 'EscopetaLoad/Aula 1 [x].mp4'], [{}, undefined]] as const) {
      local = { ...prefs };
      state = undefined;
      fetchMock.mockReset();
      backend();
      listener({ type: 'start', url: 'https://site.com/v', quality: 'best', useCookies: false });
      await settle();
      expect(downloadMock.mock.lastCall![0].filename).toBe(expected);
    }
  });

  it('nome recusado pelo Chrome: baixa de novo sem filename e não perde o download', async () => {
    local = { defaultSubfolder: 'EscopetaLoad' };
    downloadMock.mockRejectedValueOnce(new Error('Invalid filename'));
    backend();
    listener({ type: 'start', url: 'https://site.com/v', quality: 'best', useCookies: false });
    expect((await settle())?.status).toBe('completed');
    await vi.waitFor(() => expect(state?.downloadId).toBe(42));
    expect(downloadMock.mock.calls.map(([o]) => o.filename)).toEqual(['EscopetaLoad/Aula 1 [x].mp4', undefined]);
  });

  it('menu de contexto: cria os 2 itens e baixa com as preferências salvas (vídeo blob: cai para a página)', async () => {
    onInstalled();
    expect(menuCreate.mock.calls.map(([o]) => [o.id, o.contexts])).toEqual([
      ['escopeta-download', ['video', 'audio', 'link', 'page']],
      ['escopeta-audio', ['video', 'audio', 'link', 'page']],
    ]);

    local = { quality: '720p', container: 'mkv', siteRules: [{ domain: 'escola.com', audioOnly: true }] };
    backend();
    onMenuClick({ menuItemId: 'escopeta-download', srcUrl: 'blob:https://site.com/123' }, { id: 1, url: 'https://site.com/aula' });
    await settle();
    expect(posted()).toEqual({ url: 'https://site.com/aula', quality: '720p', container: 'mkv' });

    // Link: a URL do link; regra "Só áudio" do domínio vira MP3
    state = undefined;
    fetchMock.mockReset();
    backend();
    onMenuClick({ menuItemId: 'escopeta-download', linkUrl: 'https://escola.com/aula/2' }, { id: 1, url: 'https://site.com/' });
    expect((await settle())?.request?.sourceUrl).toBeUndefined();
    expect(posted()).toMatchObject({ url: 'https://escola.com/aula/2', quality: 'audio' }); // a aba não é a origem do link

    // "Baixar áudio (MP3)" num vídeo capturado pelo sniffer: headers do site e direct_media
    state = undefined;
    fetchMock.mockReset();
    backend();
    session.media_1 = [{ url: 'https://cdn.site.com/v.mp4?token=2', ext: 'mp4', headers: { Referer: 'https://site.com/' } }];
    onMenuClick({ menuItemId: 'escopeta-audio', srcUrl: 'https://cdn.site.com/v.mp4?token=1' }, { id: 1, url: 'https://site.com/aula' });
    expect((await settle())?.request?.sourceUrl).toBe('https://site.com/aula');
    expect(posted()).toMatchObject({ quality: 'audio', headers: { Referer: 'https://site.com/' }, direct_media: true });
  });

  it('menu de contexto sem URL válida: só avisa', async () => {
    onMenuClick({ menuItemId: 'escopeta-download', srcUrl: 'blob:x' }, { id: 1, url: 'chrome://newtab' });
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Alt+Down: YouTube pela página; outro site pela mídia principal do sniffer; nada válido avisa', async () => {
    activeUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    local = { throttleYoutube: true };
    session.media_1 = [{ url: 'https://cdn.x.com/a.mp4', ext: 'mp4', headers: {} }];
    backend();
    onCommand('download-main');
    await settle();
    expect(posted()).toEqual({ url: activeUrl, quality: 'best', throttle_rate: 2_000_000 });

    state = undefined;
    fetchMock.mockReset();
    backend();
    activeUrl = 'https://escola.com/aula';
    session.media_1 = [
      { url: 'https://cdn.escola.com/a.m3u8', ext: 'm3u8', headers: { Referer: 'https://escola.com/' } },
      { url: 'https://cdn.escola.com/b.mp4', ext: 'mp4', headers: {} },
    ];
    onCommand('download-main');
    await settle();
    expect(posted()).toMatchObject({ url: 'https://cdn.escola.com/a.m3u8', headers: { Referer: 'https://escola.com/' }, direct_media: true });

    state = undefined;
    fetchMock.mockReset();
    activeUrl = 'chrome://extensions';
    session = {};
    onCommand('download-main');
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Nada para baixar' })));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
