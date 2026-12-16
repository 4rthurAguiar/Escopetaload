import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { JobState, MediaItem, ProbeResult, SiteRule, StartMessage } from '../types';

// DOM mínimo (sem jsdom): só o que popup.ts usa
class FakeElement {
  value = '';
  checked = false;
  hidden = false;
  disabled = false;
  textContent = '';
  className = '';
  type = '';
  name = '';
  title = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  open = false;
  children: (FakeElement | string)[] = [];
  parent?: FakeElement;
  listeners: Record<string, ((e: unknown) => unknown)[]> = {};
  [prop: string]: unknown;
  constructor(public tagName = '') {}
  get parentElement() {
    return new FakeElement();
  }
  addEventListener(type: string, fn: (e: unknown) => unknown) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatch(type: string) {
    this.listeners[type]?.forEach((fn) => fn({ preventDefault() {} }));
  }
  setAttribute() {}
  setCustomValidity() {}
  reportValidity() {}
  querySelectorAll() {
    return [];
  }
  querySelector(tag: string) {
    return this.children.find((c): c is FakeElement => c instanceof FakeElement && c.tagName === tag) ?? null;
  }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
  }
  focus() {
    focused = this;
  }
  select() {}
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  replaceChildren(...children: FakeElement[]) {
    this.children = [];
    this.append(...children);
  }
  append(...children: (FakeElement | string)[]) {
    children.forEach((c) => c instanceof FakeElement && (c.parent = this));
    this.children.push(...children);
  }
}

/** Todos os elementos da árvore, em ordem. */
const all = (node: FakeElement): FakeElement[] =>
  node.children.flatMap((c) => (c instanceof FakeElement ? [c, ...all(c)] : []));
const text = (node: FakeElement): string =>
  node.children.map((c) => (c instanceof FakeElement ? text(c) : c)).join('') + String(node.textContent ?? '');
const cards = () => elements['media-list'].children as FakeElement[];
const button = (card: FakeElement, label: string) => all(card).find((e) => e.tagName === 'button' && e.textContent === label)!;
const radioOf = (card: FakeElement) => all(card).find((e) => e.type === 'radio')!;

let focused: FakeElement | undefined;
const elements: Record<string, FakeElement> = {};
/** Começa como no popup.html: painéis que nascem ocultos. */
function resetDom() {
  for (const id in elements) delete elements[id];
  for (const id of ['clip', 'jobs', 'clear-completed', 'active-flags', 'audio-only-row', 'old-backend']) (elements[id] = new FakeElement()).hidden = true;
}
resetDom();
const body = new FakeElement('body');
const html = new FakeElement('html');
vi.stubGlobal('document', {
  body,
  documentElement: html,
  getElementById: (id: string) => (elements[id] ??= new FakeElement()),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag: string) => new FakeElement(tag),
});
const writeText = vi.fn().mockResolvedValue(undefined);
vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: 'test' });

// Aba aberta direto numa playlist; o sniffer guardou a mesma mídia com token novo e os headers do site
const tabUrl = 'https://cdn.site.com/hls/master.m3u8?token=1';
const sniffed: MediaItem = {
  url: 'https://cdn.site.com/hls/master.m3u8?token=2',
  ext: 'm3u8',
  headers: { Referer: 'https://site.com/', Origin: 'https://site.com' },
};
const sendMessage = vi.fn();
const downloadsOpen = vi.fn();
const downloadsShow = vi.fn();
const lastMessage = () => sendMessage.mock.lastCall![0] as StartMessage;
let onSessionChanged: (changes: Record<string, { newValue?: unknown }>) => void;
let store: Record<string, unknown> = {}; // chrome.storage.local
let onLocalChanged: ((changes: Record<string, unknown>) => void) | undefined; // do popup importado por último
let tab: { id: number; url: string; windowId?: number } = { id: 7, url: tabUrl, windowId: 3 };
const tabsById: Record<number, typeof tab> = {};
let onActivated: (info: { tabId: number; windowId: number }) => void;
let onUpdated: (id: number, change: { url?: string; status?: string }, tab: object) => void;
const tabsCreate = vi.fn();
const panelOpen = vi.fn(async (_options: { windowId: number }) => {});
const setPanelBehavior = vi.fn(async (_behavior: { openPanelOnActionClick: boolean }) => {});
const windowClose = vi.fn();
const loc = { search: '' };
vi.stubGlobal('location', loc);
vi.stubGlobal('window', { close: windowClose });
let tabMedia = [sniffed];
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))); // backend offline
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
        onLocalChanged?.(Object.fromEntries(Object.keys(items).map((k) => [k, {}])));
      },
      onChanged: { addListener: (fn: typeof onLocalChanged) => (onLocalChanged = fn) },
    },
    session: {
      get: async (key: string) => (key.startsWith('media_') ? { [key]: tabMedia } : {}),
      onChanged: { addListener: (fn: typeof onSessionChanged) => (onSessionChanged = fn) },
    },
  },
  tabs: {
    query: async () => [tab],
    reload: async () => {},
    get: async (id: number) => tabsById[id],
    create: tabsCreate,
    onActivated: { addListener: (fn: typeof onActivated) => (onActivated = fn) },
    onUpdated: { addListener: (fn: typeof onUpdated) => (onUpdated = fn) },
  },
  permissions: { request: async () => true, contains: async () => true },
  runtime: { sendMessage, getURL: (path: string) => `chrome-extension://abc/${path}` },
  sidePanel: { open: panelOpen, setPanelBehavior },
  downloads: { open: downloadsOpen, show: downloadsShow },
});

/** Clica em Baixar como o usuário faria depois de o job anterior terminar. */
function clickDownload(target = elements.download) {
  elements.download.disabled = false;
  target.dispatch('click');
}

it('mídia já marcada envia a URL atual e os headers capturados', async () => {
  await import('../popup/popup');
  const radio = () => (cards()[0] ? radioOf(cards()[0]) : undefined);
  await vi.waitFor(() => expect(radio()?.checked).toBe(true));
  expect(elements.url.value).toBe(sniffed.url);
  // há mídia detectada: o campo manual fica recolhido; sem download ainda, sem lista de downloads
  expect([elements.manual.open, elements.jobs.hidden, elements.clip.hidden]).toEqual([false, true, true]);

  elements.download.dispatch('click');
  const msg = sendMessage.mock.calls[0][0] as StartMessage;
  expect(msg.url).toBe(sniffed.url);
  expect(msg.headers).toEqual(sniffed.headers);
  expect(msg.directMedia).toBe(true); // stream do sniffer: backend usa só o extrator genérico
});

it('escolher o stream analisa DRM com direct_media; URL digitada volta a ser página', async () => {
  const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
  fetchMock.mockClear();
  radioOf(cards()[0]).dispatch('change');
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toMatch(/\/api\/probe$/);
  expect(JSON.parse(init.body)).toMatchObject({ url: sniffed.url, headers: sniffed.headers, direct_media: true });

  elements.url.value = 'https://site.com/pagina-do-video';
  elements.url.dispatch('input');
  clickDownload();
  const msg = lastMessage();
  expect([msg.url, msg.headers, msg.directMedia]).toEqual(['https://site.com/pagina-do-video', undefined, false]);
});

it('download recusado por DRM mostra o aviso, e some no próximo download', () => {
  expect(elements.drm.hidden).toBe(true);
  const refused: JobState = { id: 'a', createdAt: 1, status: 'error', percent: 0, message: '', error: 'Este vídeo é protegido por DRM e não pode ser baixado' };
  onSessionChanged({ jobs: { newValue: { a: refused } } });
  expect(elements.drm.hidden).toBe(false);
  onSessionChanged({ jobs: { newValue: { a: refused, b: { id: 'b', createdAt: 2, status: 'queued', percent: 0, message: 'Na fila...' } } } });
  expect(elements.drm.hidden).toBe(true);
  onSessionChanged({ jobs: { newValue: undefined } }); // storage limpo: lista some
  expect(elements.jobs.hidden).toBe(true);
});

it('card do stream: só Baixar + menu ⋯ com Renomear, Copiar URL, Detalhes, Só áudio e Recortar trecho', async () => {
  const [card] = cards();
  expect(text(card)).toContain('HLS');
  expect(text(card)).toContain('cdn.site.com');
  expect(all(card).some((e) => e.tagName === 'img')).toBe(false); // sem probe: sem thumbnail
  // visíveis: só o botão Baixar e o resumo do menu; o resto fica dentro do <details>
  const actions = card.children[1] as FakeElement;
  expect(actions.children.map((c) => (c as FakeElement).tagName)).toEqual(['button', 'details']);
  const menu = actions.children[1] as FakeElement;
  expect(menu.children[0]).toMatchObject({ tagName: 'summary', textContent: '⋯' });
  expect(all(menu).filter((e) => e.tagName === 'button').map((b) => b.textContent))
    .toEqual(['Renomear', 'Só áudio (MP3)', 'Recortar trecho', 'Copiar URL', 'Detalhes']);

  menu.open = true;
  button(card, 'Copiar URL').dispatch('click');
  expect(writeText).toHaveBeenCalledWith(sniffed.url);
  await vi.waitFor(() => expect(button(card, 'Copiado!')).toBeTruthy());

  button(card, 'Detalhes').dispatch('click');
  expect(menu.open).toBe(false); // ação do menu fecha o menu
  expect(elements.details.open).toBe(true);
  const rows = elements['details-list'].children.map((c) => (c as FakeElement).textContent);
  expect(rows).toEqual(['Tipo', 'M3U8', 'Tamanho', '—', 'Referer', 'https://site.com/', 'Origin', 'https://site.com', 'URL', sniffed.url]);
  elements['details-close'].dispatch('click');
  expect(elements.details.open).toBe(false);

  // Só áudio escolhe a mídia (a URL digitada antes some) e baixa direto em MP3
  elements.url.value = 'https://site.com/outra';
  elements.download.disabled = false;
  button(card, 'Só áudio (MP3)').dispatch('click');
  expect(lastMessage()).toMatchObject({ url: sniffed.url, quality: 'audio', headers: sniffed.headers, directMedia: true });

  // Downloads em paralelo: Baixar continua liberado com outro em andamento
  sendMessage.mockClear();
  button(card, 'Baixar').dispatch('click');
  expect(lastMessage()).toMatchObject({ url: sniffed.url, quality: 'best' });
  expect([elements.download.disabled, elements.download.textContent]).toEqual([false, '']);

  button(card, 'Recortar trecho').dispatch('click');
  expect([elements.clip.hidden, focused]).toEqual([false, elements['clip-start']]);
  elements['clip-close'].dispatch('click');
  expect(elements.clip.hidden).toBe(true);
});

it('recorte sob demanda: Baixar trecho envia os tempos; ✕ volta ao download completo', () => {
  elements['manual-clip'].dispatch('click');
  expect([elements.clip.hidden, focused]).toEqual([false, elements['clip-start']]);
  elements['clip-start'].value = '1900';
  elements['clip-end'].value = '20:30';
  clickDownload(elements['clip-download']);
  expect(elements['clip-start'].value).toBe('19:00'); // normalizado
  expect(lastMessage()).toMatchObject({ url: sniffed.url, startTime: 1140, endTime: 1230 });

  elements['clip-end'].value = '10:00';
  clickDownload(elements['clip-download']);
  expect(elements.status.textContent).toContain('maior que o tempo inicial'); // validateRange continua valendo

  elements['clip-close'].dispatch('click');
  clickDownload();
  expect([lastMessage().startTime, lastMessage().endTime]).toEqual([undefined, undefined]);
});

it('cookies e "só áudio" ficam no ⚙; opções ligadas aparecem como tags', async () => {
  expect(elements['active-flags'].hidden).toBe(true); // nada ligado
  elements['use-cookies'].checked = true;
  elements['use-cookies'].dispatch('change');
  await vi.waitFor(() => expect(store.useCookies).toBe(true));
  elements['pref-container'].value = 'mkv';
  elements['pref-container'].dispatch('change');
  expect(elements['active-flags'].hidden).toBe(false);
  expect(text(elements['active-flags'])).toBe('Cookies ativosMKV');
  clickDownload();
  expect(lastMessage().useCookies).toBe(true);

  elements['use-cookies'].checked = false;
  elements['use-cookies'].dispatch('change');
  elements['pref-container'].value = 'mp4';
  elements['pref-container'].dispatch('change');
  await vi.waitFor(() => expect(store.useCookies).toBe(false));
  expect(elements['active-flags'].hidden).toBe(true);
});

it('preferências salvas vão para o download; throttle só no YouTube', () => {
  const change = (id: string, value: string | boolean) => {
    if (typeof value === 'boolean') elements[id].checked = value;
    else elements[id].value = value;
    elements[id].dispatch('change');
  };
  change('pref-container', 'mkv');
  change('pref-audio-langs', 'pt, en; pt.*, pt');
  change('pref-original-audio', true);
  change('pref-subtitles', true);
  change('pref-subtitle-langs', 'en es');
  change('pref-throttle-youtube', true);
  expect(elements['pref-audio-langs'].value).toBe('pt, en'); // inválidos e repetidos somem
  expect(store).toMatchObject({
    container: 'mkv', audioLangs: ['pt', 'en'], preferOriginalAudio: true, subtitles: true, subtitleLangs: ['en', 'es'],
    throttleYoutube: true,
  });

  clickDownload();
  expect(lastMessage()).toMatchObject({
    url: sniffed.url, container: 'mkv', audioLangs: ['pt', 'en'], preferOriginalAudio: true, subtitles: true,
    subtitleLangs: ['en', 'es'], throttleRate: undefined,
  });
  elements.url.value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  elements.url.dispatch('input');
  clickDownload();
  expect(lastMessage().throttleRate).toBe(2_000_000);

  // qualidade escolhida vira o padrão salvo
  change('quality', '480p');
  expect(store.quality).toBe('480p');
});

it('cabeçalho: Histórico abre a página; ⚙ salva o histórico local (opt-in, 30 dias por padrão)', async () => {
  expect(body.dataset.dock).toBe('popup');
  elements['open-history'].dispatch('click');
  expect(tabsCreate).toHaveBeenCalledWith({ url: 'chrome-extension://abc/history/history.html' });
  expect([elements['pref-history'].checked, elements['pref-history-days'].value]).toEqual([false, '30']);
  elements['pref-history'].checked = true;
  elements['pref-history'].dispatch('change');
  elements['pref-history-days'].value = '90';
  elements['pref-history-days'].dispatch('change');
  await vi.waitFor(() => expect([store.historyEnabled, store.historyDays]).toEqual([true, 90]));
});

it('⚙ efeitos sonoros: ligado por padrão e salvo em soundEnabled', async () => {
  expect(elements['pref-sound'].checked).toBe(true);
  elements['pref-sound'].checked = false;
  elements['pref-sound'].dispatch('change');
  await vi.waitFor(() => expect(store.soundEnabled).toBe(false));
});

it('download leva a página da aba como origem (sourceUrl) só quando a mídia é desta aba', () => {
  elements.url.value = sniffed.url; // stream do CDN capturado nesta aba
  clickDownload();
  expect(lastMessage().sourceUrl).toBe(tabUrl);
  elements.url.value = 'https://outro.com/video'; // link colado de fora: ele mesmo é a origem
  clickDownload();
  expect(lastMessage().sourceUrl).toBeUndefined();
});

it('popup → barra lateral: sidePanel.open no mesmo gesto, salva a preferência e fecha o popup', async () => {
  const toggle = elements['dock-toggle'];
  expect([toggle.hidden, toggle.title, toggle.ariaLabel]).toEqual([false, 'Abrir na barra lateral', 'Abrir na barra lateral']);
  toggle.dispatch('click');
  expect(panelOpen).toHaveBeenCalledWith({ windowId: 3 }); // síncrono: nenhum await antes (gesto do usuário)
  await vi.waitFor(() => expect(windowClose).toHaveBeenCalled());
  expect(store.dockMode).toBe('sidebar');
  expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
});

it('sem permissão de abrir o painel: avisa e não fecha o popup', async () => {
  windowClose.mockClear();
  panelOpen.mockRejectedValueOnce(new Error('user gesture'));
  elements['dock-toggle'].dispatch('click');
  await vi.waitFor(() => expect(elements.status.textContent).toContain('barra lateral'));
  expect(windowClose).not.toHaveBeenCalled();
});

describe('backend online, página do YouTube', () => {
  const pageUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const probeResult: ProbeResult = {
    title: 'Vídeo de teste', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg', duration: 212, is_live: false, has_drm: false,
    audio_langs: ['en', 'pt'], subtitles: ['pt'],
    formats: [
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', tbr: 129.5 },
      { format_id: '18', ext: 'mp4', height: 360, vcodec: 'avc1', acodec: 'mp4a' },
      { format_id: '136', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'none' },
      { format_id: '22', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'mp4a' },
      { format_id: '248', ext: 'webm', height: 1080, vcodec: 'vp9', acodec: 'none' },
      { format_id: '137', ext: 'mp4', height: 1080, resolution: '1920x1080', vcodec: 'avc1', acodec: 'none', tbr: 4400.4, filesize: 52428800 },
    ],
  };

  beforeAll(async () => {
    resetDom();
    store = { quality: '720p', audioOnlySites: ['www.youtube.com', 'outro.com'] };
    tab = { id: 8, url: pageUrl };
    vi.mocked(fetch).mockImplementation(async (url) =>
      new Response(JSON.stringify(String(url).endsWith('/api/probe') ? probeResult : { status: 'ok', ffmpeg: true, clip: true })));
    vi.resetModules();
    await import('../popup/popup');
    await vi.waitFor(() => expect(cards()).toHaveLength(2)); // página + stream do sniffer
  });

  it('"sempre apenas áudio neste site" seleciona MP3 ao abrir e pode ser desligado', () => {
    expect([elements['audio-only-row'].hidden, elements['audio-only-site'].checked]).toEqual([false, true]);
    expect(elements.quality.value).toBe('audio');
    expect(text(elements['active-flags'])).toBe('Só áudio neste site');
    expect(elements.manual.open).toBe(false);
    elements['audio-only-site'].checked = false;
    elements['audio-only-site'].dispatch('change');
    expect(elements.quality.value).toBe('720p'); // volta ao padrão salvo
    expect(store.audioOnlySites).toEqual(['outro.com']);
    expect(elements['active-flags'].hidden).toBe(true);
    elements['audio-only-site'].checked = true;
    elements['audio-only-site'].dispatch('change');
    expect(store.audioOnlySites).toEqual(['outro.com', 'www.youtube.com']);
    expect(elements.quality.value).toBe('audio');
  });

  it('menus ⋯: abrir um fecha o outro', () => {
    const [a, b] = cards().map((card) => (card.children[1] as FakeElement).children[1] as FakeElement);
    a.open = true;
    a.dispatch('toggle');
    b.open = true;
    b.dispatch('toggle');
    expect([a.open, b.open]).toEqual([false, true]);
    b.open = false;
    b.dispatch('toggle'); // fechar não mexe nos outros
    expect([a.open, b.open]).toEqual([false, false]);
  });

  it('baixar manda a thumbnail e o título do card como prévia', () => {
    elements['audio-only-site'].checked = false;
    elements['audio-only-site'].dispatch('change');
    clickDownload(button(cards()[0], 'Baixar'));
    expect(lastMessage()).toMatchObject({ url: pageUrl, title: 'Vídeo de teste', thumbnail: probeResult.thumbnail });
    // stream sem título: o host vira o título
    clickDownload(button(cards()[1], 'Baixar'));
    expect(lastMessage()).toMatchObject({ title: 'cdn.site.com', thumbnail: undefined });
  });

  it('card da página com thumbnail, duração e resolução; Detalhes com codecs e bitrate', () => {
    const [card] = cards();
    const img = all(card).find((e) => e.tagName === 'img')!;
    expect([img.src, img.loading, img.alt]).toEqual([probeResult.thumbnail, 'lazy', '']);
    img.dispatch('error');
    expect(img.hidden).toBe(true);
    expect(text(card)).toContain('Vídeo de teste');
    expect(text(card)).toContain('03:32');
    expect(text(card)).toContain('1080p');

    button(card, 'Detalhes').dispatch('click');
    const rows = elements['details-list'].children.map((c) => (c as FakeElement).textContent);
    expect(rows).toContain('en, pt');
    expect(rows).toContain('1920x1080 · mp4 · avc1/none · 4400 kbps · 50.0 MB');
    expect(rows).toContain('m4a · none/mp4a.40.2 · 130 kbps');
    expect(rows.slice(-2)).toEqual(['URL', pageUrl]);
  });

  it('formatos detectados no seletor; format_id vale só para a página', () => {
    const group = elements.quality.querySelector('optgroup')!;
    expect(group.label).toBe('Formatos detectados');
    // um por resolução/ext, o último (melhor) de cada, do maior para o menor
    expect(group.children.map((o) => [(o as FakeElement).value, (o as FakeElement).textContent])).toEqual([
      ['248', '1080p · webm (248)'], ['137', '1080p · mp4 (137)'], ['22', '720p · mp4 (22)'], ['18', '360p · mp4 (18)'],
    ]);

    elements.quality.value = '137';
    elements.quality.dispatch('change');
    expect(store.quality).toBe('720p'); // format_id não vira padrão
    radioOf(cards()[0]).dispatch('change'); // card da página
    clickDownload();
    expect(lastMessage()).toMatchObject({ url: pageUrl, quality: '137' });
    elements.url.value = 'https://site.com/outro-video';
    elements.url.dispatch('input');
    clickDownload();
    expect(lastMessage().quality).toBe('720p');
  });

  it('Renomear (menu ⋯): campo no card com o título, sobrevive ao redesenho; Enter/Baixar mandam customName, Esc fecha', async () => {
    const rename = () => all(cards()[0]).find((e) => e.className === 'rename')!;
    const input = () => all(rename()).find((e) => e.tagName === 'input')!;
    const key = (k: string) => {
      const preventDefault = vi.fn();
      input().listeners.keydown.forEach((fn) => fn({ key: k, preventDefault }));
      return preventDefault;
    };
    expect(rename().hidden).toBe(true);
    button(cards()[0], 'Renomear').dispatch('click');
    expect([rename().hidden, input().value, focused]).toEqual([false, 'Vídeo de teste', input()]);
    input().value = 'Meu nome';
    input().dispatch('input');
    const before = rename();
    onSessionChanged({ media_8: { newValue: [sniffed] } }); // o sniffer redesenha os cards
    await vi.waitFor(() => expect(rename()).not.toBe(before));
    expect([rename().hidden, input().value]).toEqual([false, 'Meu nome']);

    sendMessage.mockClear();
    expect(key('Enter')).toHaveBeenCalled();
    expect(lastMessage()).toMatchObject({ url: pageUrl, customName: 'Meu nome' });
    expect(rename().hidden).toBe(true);

    button(cards()[0], 'Renomear').dispatch('click');
    sendMessage.mockClear();
    expect(key('Escape')).toHaveBeenCalled(); // não fecha o popup
    expect([rename().hidden, sendMessage.mock.calls.length]).toEqual([true, 0]);

    button(cards()[0], 'Renomear').dispatch('click');
    input().value = '  ';
    button(rename(), 'Baixar').dispatch('click');
    expect(lastMessage().customName).toBeUndefined(); // vazio = nome normal
    clickDownload(button(cards()[0], 'Baixar'));
    expect(lastMessage().customName).toBeUndefined();
  });

  it('⚙: subpasta padrão sanitizada; regras por site listadas, removíveis e em sincronia com "só áudio neste site"', () => {
    elements['pref-subfolder'].value = '..\\Vídeos/../Aulas:';
    elements['pref-subfolder'].dispatch('change');
    expect([elements['pref-subfolder'].value, store.defaultSubfolder]).toEqual(['Vídeos/Aulas', 'Vídeos/Aulas']);

    const fill = (domain: string, subfolder = '', template = '', audio = false) => {
      Object.assign(elements['rule-domain'], { value: domain });
      Object.assign(elements['rule-subfolder'], { value: subfolder });
      Object.assign(elements['rule-template'], { value: template });
      elements['rule-audio'].checked = audio;
    };
    const rules = () => store.siteRules as SiteRule[];
    fill('x');
    elements['rule-add'].dispatch('click');
    fill('site.com'); // sem subpasta, template nem só áudio: regra sem efeito
    elements['rule-add'].dispatch('click');
    expect(store.siteRules).toBeUndefined();

    fill('https://www.YouTube.com/watch', '../YT', '{canal} - {titulo}', true);
    elements['rule-add'].dispatch('click');
    expect(rules()).toEqual([{ domain: 'youtube.com', subfolder: 'YT', template: '{canal} - {titulo}', audioOnly: true }]);
    expect(elements['rule-domain'].value).toBe(''); // formulário limpo
    expect(text(elements['rule-list'])).toContain('youtube.com → 📁 YT · {canal} - {titulo}Só áudio');
    // A regra liga o "só áudio" desta aba (www.youtube.com)
    expect([elements['audio-only-site'].checked, elements.quality.value]).toEqual([true, 'audio']);

    // Desmarcar desliga o "Só áudio" da regra, que continua com subpasta/template
    elements['audio-only-site'].checked = false;
    elements['audio-only-site'].dispatch('change');
    expect([rules()[0].audioOnly, rules()[0].subfolder, elements.quality.value]).toEqual([undefined, 'YT', '720p']);

    // Enter no formulário de regras adiciona (e substitui a do mesmo domínio) sem enviar o ⚙
    fill('youtube.com', 'Música');
    const preventDefault = vi.fn();
    elements.rules.listeners.keydown.forEach((fn) => fn({ key: 'Enter', target: { tagName: 'BUTTON' }, preventDefault }));
    expect(preventDefault).not.toHaveBeenCalled(); // Enter no ✕ de uma regra continua clicando nele
    elements.rules.listeners.keydown.forEach((fn) => fn({ key: 'Enter', target: { tagName: 'INPUT' }, preventDefault }));
    expect(preventDefault).toHaveBeenCalled();
    expect(rules()).toEqual([{ domain: 'youtube.com', subfolder: 'Música' }]);

    button(elements['rule-list'], '✕').dispatch('click');
    expect([rules(), elements['rule-list'].children.length]).toEqual([[], 0]);
  });

  it('aparência: padrão escuro/normal/médio; tema, fonte e tamanho do ⚙ viram data-* no <html>', async () => {
    expect(html.dataset).toMatchObject({ theme: 'dark', font: 'normal', size: 'medium' });
    for (const [id, key, value, attr] of [
      ['pref-theme', 'theme', 'light', 'theme'], ['pref-font', 'fontSize', 'xlarge', 'font'], ['pref-size', 'popupSize', 'large', 'size'],
    ]) {
      elements[id].value = value;
      elements[id].dispatch('change');
      expect(store[key]).toBe(value);
      await vi.waitFor(() => expect(html.dataset[attr]).toBe(value));
    }
  });
});

describe('aba sem vídeo (ex.: WhatsApp Web) e link colado', () => {
  const pasted = 'https://vimeo.com/123456';
  const pastedResult: ProbeResult = {
    title: 'Link colado', thumbnail: 'https://i.vimeocdn.com/t.jpg', duration: 65, is_live: false, has_drm: false,
    formats: [{ format_id: 'hls-720', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'mp4a' }],
  };
  const probed: { url: string; cookies: boolean }[] = [];

  beforeAll(async () => {
    resetDom();
    store = {};
    tabMedia = [];
    tab = { id: 9, url: 'https://web.whatsapp.com/' };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (!String(url).endsWith('/api/probe')) return new Response(JSON.stringify({ status: 'ok', ffmpeg: true, clip: true }));
      const body = JSON.parse(String(init!.body));
      probed.push({ url: body.url, cookies: 'cookies_netscape' in body });
      const empty = { is_live: false, has_drm: false, formats: [] };
      return new Response(JSON.stringify(body.url === pasted ? pastedResult : empty));
    });
    vi.resetModules();
    await import('../popup/popup');
    await vi.waitFor(() => expect(elements['probe-status'].textContent).toBe('Nenhuma mídia detectada nesta aba.'));
  });

  it('sem mídia: aviso de vazio, Recarregar detecção e campo manual aberto', () => {
    expect([cards().length, elements.redetect.hidden, elements.manual.open]).toEqual([0, false, true]);
  });

  it('colar um link analisa (com debounce) e mostra o card com thumbnail, sem o aviso de vazio', async () => {
    elements.url.value = pasted;
    elements.url.dispatch('input');
    elements.url.dispatch('input'); // várias teclas, uma análise só
    expect(probed.filter((p) => p.url === pasted)).toHaveLength(0); // ainda no debounce
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(probed.filter((p) => p.url === pasted)).toHaveLength(1);
    const [card] = cards();
    expect(text(card)).toContain('Link colado');
    expect(text(card)).toContain('720p');
    expect(all(card).find((e) => e.tagName === 'img')?.src).toBe(pastedResult.thumbnail);
    expect([elements['probe-status'].textContent, elements.redetect.hidden]).toEqual(['', true]);
    expect(elements.manual.open).toBe(true); // usuário está no campo: não recolhe
    // formatos do link colado no seletor, e o format_id vale para ele
    const group = elements.quality.querySelector('optgroup')!;
    expect(group.children.map((o) => (o as FakeElement).value)).toEqual(['hls-720']);
    elements.quality.value = 'hls-720';
    clickDownload(button(card, 'Baixar'));
    expect(lastMessage()).toMatchObject({ url: pasted, quality: 'hls-720', title: 'Link colado', thumbnail: pastedResult.thumbnail });
    elements.quality.value = 'best';
  });

  it('ativar cookies reanalisa a página e o link colado', async () => {
    probed.length = 0;
    elements['use-cookies'].checked = true;
    elements['use-cookies'].dispatch('change');
    await vi.waitFor(() => expect(probed.map((p) => p.url).sort()).toEqual([pasted, 'https://web.whatsapp.com/'].sort()));
    elements['use-cookies'].checked = false;
    elements['use-cookies'].dispatch('change');
  });

  it('render antigo que termina depois não apaga os cards (renderSeq)', async () => {
    // getMedia lento da 1ª chamada (lista vazia) resolve depois da 2ª (com mídia)
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const session = (chrome.storage.session as unknown as { get: (key: string) => Promise<unknown> });
    const original = session.get;
    session.get = async (key) => {
      session.get = original;
      await gate;
      return { [key]: [] };
    };
    onSessionChanged({ media_9: { newValue: [] } }); // 1ª: fica presa
    tabMedia = [sniffed];
    onSessionChanged({ media_9: { newValue: [sniffed] } }); // 2ª: link colado + stream
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cards()).toHaveLength(2);
    expect(elements['probe-status'].textContent).toBe('');
  });

  it('voltar para uma mídia da aba ou limpar o link restaura o estado da aba', async () => {
    button(cards()[1], 'Baixar').dispatch('click'); // escolhe o stream da aba
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    expect(text(cards()[0])).toContain('cdn.site.com');
    expect(elements.quality.querySelector('optgroup')).toBeNull();

    tabMedia = [];
    elements.url.value = '';
    elements.url.dispatch('input');
    await vi.waitFor(() => expect(cards()).toHaveLength(0));
    expect([elements['probe-status'].textContent, elements.redetect.hidden]).toEqual(['Nenhuma mídia detectada nesta aba.', false]);
  });
});

describe('lista de downloads (fila)', () => {
  const items = () => elements['job-list'].children as FakeElement[];
  const labels = (item: FakeElement) => all(item).filter((e) => e.tagName === 'button').map((b) => b.textContent);
  const job = (id: string, createdAt: number, extra: Partial<JobState>): JobState =>
    ({ id, createdAt, status: 'downloading', percent: 0, message: '', title: `Vídeo ${id}`, ...extra });
  let jobs: Record<string, JobState>;
  const update = () => onSessionChanged({ jobs: { newValue: structuredClone(jobs) } });

  beforeAll(async () => {
    resetDom();
    store = { maxParallel: 3 };
    tab = { id: 10, url: 'https://site.com/x' };
    tabMedia = [];
    vi.mocked(fetch).mockImplementation(async (url) =>
      new Response(JSON.stringify(String(url).endsWith('/api/probe') ? { is_live: false, has_drm: false, formats: [] }
        : { status: 'ok', clip: true, max_parallel_downloads: 2 })));
    vi.resetModules();
    await import('../popup/popup');
    await vi.waitFor(() => expect(elements['pref-parallel'].value).toBe('3'));
  });

  it('do mais recente ao mais antigo, com só as ações de cada estado', () => {
    const request: StartMessage = { type: 'start', url: 'https://site.com/x', quality: 'best', useCookies: false };
    jobs = {
      q: job('q', 1, { status: 'queued', message: 'Na fila...' }),
      d: job('d', 2, { percent: 45, message: 'Baixando: 45.0% (2MiB/s, ETA: 00:10)', thumbnail: 'https://i.ytimg.com/t.jpg' }),
      c: job('c', 3, { status: 'completed', percent: 100, downloadId: 42 }),
      e: job('e', 4, { status: 'error', error: 'rede caiu', request }),
      x: job('x', 5, { status: 'cancelled', request }),
      p: job('p', 6, { status: 'processing', percent: 100, thumbnail: 'http://inseguro/t.jpg' }),
    };
    update();
    expect(elements.jobs.hidden).toBe(false);
    expect(elements['clear-completed'].hidden).toBe(false);
    expect(items().map((i) => text(all(i).find((e) => e.className === 'job-title')!))).toEqual(
      ['Vídeo p', 'Vídeo x', 'Vídeo e', 'Vídeo c', 'Vídeo d', 'Vídeo q']);
    expect(items().map(labels)).toEqual([
      ['Cancelar'], ['Repetir', '✕'], ['Repetir', '✕'], ['Abrir', 'Pasta', '✕'], ['Cancelar'], ['Cancelar'],
    ]);
    const status = (i: number) => all(items()[i]).find((e) => String(e.className).startsWith('job-status'))!.textContent;
    expect([status(1), status(2), status(3), status(4), status(5)])
      .toEqual(['Cancelado', 'Erro: rede caiu', 'Concluído', 'Baixando: 45.0% (2MiB/s, ETA: 00:10)', 'Na fila...']);
    // thumbnail pequena só https
    expect(all(items()[4]).find((e) => e.tagName === 'img')?.src).toBe('https://i.ytimg.com/t.jpg');
    expect(all(items()[0]).some((e) => e.tagName === 'img')).toBe(false);
    const bar = all(items()[4]).find((e) => String(e.className).startsWith('bar'))!;
    expect([bar.style.width, bar.className]).toEqual(['45%', 'bar downloading']);
  });

  it('progresso atualiza no lugar (o botão Cancelar não é recriado no meio do clique)', () => {
    const before = all(items()[4]).find((e) => e.textContent === 'Cancelar');
    jobs.d = { ...jobs.d, percent: 60, message: 'Baixando: 60.0%' };
    update();
    const after = all(items()[4]).find((e) => e.textContent === 'Cancelar');
    expect(after).toBe(before);
    expect(all(items()[4]).find((e) => String(e.className).startsWith('bar'))!.style.width).toBe('60%');
  });

  it('botões mandam cancel/retry/dismiss/clearCompleted e abrem pelo chrome.downloads', () => {
    const click = (i: number, label: string) => all(items()[i]).find((e) => e.textContent === label)!.dispatch('click');
    sendMessage.mockClear();
    click(4, 'Cancelar');
    click(2, 'Repetir');
    click(1, '✕');
    elements['clear-completed'].dispatch('click');
    expect(sendMessage.mock.calls.map(([m]) => m)).toEqual([
      { type: 'cancel', id: 'd' }, { type: 'retry', id: 'e' }, { type: 'dismiss', id: 'x' }, { type: 'clearCompleted' },
    ]);
    click(3, 'Abrir');
    click(3, 'Pasta');
    expect([downloadsOpen.mock.calls, downloadsShow.mock.calls]).toEqual([[[42]], [[42]]]);

    // concluído sem downloadId (download do navegador falhou): sem Abrir/Pasta; sem concluídos, sem "Esconder concluídos"
    jobs = { c: job('c', 3, { status: 'completed', percent: 100 }) };
    update();
    expect(items().map(labels)).toEqual([['✕']]);
    jobs = { e: job('e', 4, { status: 'error', error: 'x' }) };
    update();
    expect(elements['clear-completed'].hidden).toBe(true);
    expect(items().map(labels)).toEqual([['✕']]); // sem pedido salvo não há o que repetir
  });

  it('downloads simultâneos: salvo no storage e enviado ao backend (ao abrir e ao mudar)', async () => {
    const puts = () => vi.mocked(fetch).mock.calls
      .filter(([url, init]) => String(url).endsWith('/api/settings') && init?.method === 'PUT')
      .map(([, init]) => JSON.parse(String(init!.body)));
    // checkHealth com o backend online (ao abrir o popup ou salvar a URL do backend) sincroniza o valor salvo
    elements['backend-url'].value = 'http://127.0.0.1:8765';
    elements.settings.dispatch('submit');
    await vi.waitFor(() => expect(puts()).toContainEqual({ max_parallel_downloads: 3 }));
    elements['pref-parallel'].value = '5';
    elements['pref-parallel'].dispatch('change');
    await vi.waitFor(() => expect(puts().at(-1)).toEqual({ max_parallel_downloads: 5 }));
    expect(store.maxParallel).toBe(5);
    expect(elements['old-backend'].hidden).toBe(true);
  });

  it('backend antigo (health sem max_parallel_downloads): aviso no ⚙ e nenhum PUT /api/settings', async () => {
    vi.mocked(fetch).mockClear();
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ status: 'ok', clip: true })));
    elements.settings.dispatch('submit');
    await vi.waitFor(() => expect(elements['old-backend'].hidden).toBe(false));
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual(['http://127.0.0.1:8765/api/health']);

    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch')); // offline: o aviso é o de offline, não este
    elements.settings.dispatch('submit');
    await vi.waitFor(() => expect(elements.offline.hidden).toBe(false));
    expect(elements['old-backend'].hidden).toBe(true);
  });
});

describe('barra lateral (popup.html?dock=sidebar)', () => {
  const probedUrls = () => vi.mocked(fetch).mock.calls
    .filter(([url]) => String(url).endsWith('/api/probe'))
    .map(([, init]) => JSON.parse(String(init!.body)).url);

  beforeAll(async () => {
    resetDom();
    loc.search = '?dock=sidebar';
    store = {};
    tab = { id: 20, url: 'https://site.com/aula-1', windowId: 5 };
    tabMedia = [];
    vi.mocked(fetch).mockReset();
    vi.mocked(fetch).mockImplementation(async (url, init) => new Response(JSON.stringify(String(url).endsWith('/api/probe')
      ? { title: `Página ${JSON.parse(String(init!.body)).url}`, is_live: false, has_drm: false, formats: [{ format_id: '18', ext: 'mp4', height: 360, vcodec: 'avc1' }] }
      : { status: 'ok', clip: true, max_parallel_downloads: 2 })));
    vi.resetModules();
    await import('../popup/popup');
    await vi.waitFor(() => expect(text(cards()[0] ?? new FakeElement())).toContain('Página https://site.com/aula-1'));
  });

  it('largura fluida e botão para voltar ao popup', async () => {
    expect(body.dataset.dock).toBe('sidebar');
    const toggle = elements['dock-toggle'];
    expect([toggle.title, toggle.ariaLabel]).toEqual(['Voltar para popup', 'Voltar para popup']);
    toggle.dispatch('click');
    await vi.waitFor(() => expect(windowClose).toHaveBeenCalled());
    expect(panelOpen).not.toHaveBeenCalled();
    expect(store.dockMode).toBe('popup');
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: false });
  });

  it('troca de aba recarrega o contexto (link, cards, análise) sem mexer na lista de downloads', async () => {
    onSessionChanged({ jobs: { newValue: { a: { id: 'a', createdAt: 1, status: 'downloading', percent: 40, message: 'Baixando', title: 'Em andamento' } } } });
    const jobNode = elements['job-list'].children[0];
    tabsById[21] = { id: 21, url: 'https://outro.com/video', windowId: 5 };
    tabsById[22] = { id: 22, url: 'https://janela-errada.com/', windowId: 9 };
    onActivated({ tabId: 22, windowId: 9 }); // outra janela tem a própria barra lateral
    onActivated({ tabId: 21, windowId: 5 });
    await vi.waitFor(() => expect(text(cards()[0])).toContain('Página https://outro.com/video'));
    expect(elements.url.value).toBe('https://outro.com/video');
    expect(probedUrls()).not.toContain('https://janela-errada.com/');
    expect([elements.jobs.hidden, elements['job-list'].children[0]]).toEqual([false, jobNode]); // mesmo nó, sem recriar

    // Navegou na mesma aba: nova URL reanalisa; "complete" da mesma URL e outras abas não
    vi.mocked(fetch).mockClear();
    onUpdated(21, { url: 'https://outro.com/video-2' }, { id: 21, url: 'https://outro.com/video-2', active: true });
    onUpdated(21, { status: 'complete' }, { id: 21, url: 'https://outro.com/video-2', active: true });
    onUpdated(99, { url: 'https://x.com/' }, { id: 99, url: 'https://x.com/' });
    await vi.waitFor(() => expect(text(cards()[0])).toContain('Página https://outro.com/video-2'));
    expect(probedUrls()).toEqual(['https://outro.com/video-2']);

    // Aba sem página analisável (chrome://): campo vazio, sem cards da aba anterior
    tabsById[23] = { id: 23, url: 'chrome://newtab/', windowId: 5 };
    onActivated({ tabId: 23, windowId: 5 });
    await vi.waitFor(() => expect(elements['probe-status'].textContent).toBe('Nenhuma mídia detectada nesta aba.'));
    expect([elements.url.value, cards().length]).toEqual(['', 0]);
  });
});
