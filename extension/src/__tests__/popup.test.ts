import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { MediaItem, ProbeResult, StartMessage } from '../types';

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
  for (const id of ['clip', 'job', 'active-flags', 'audio-only-row']) (elements[id] = new FakeElement()).hidden = true;
}
resetDom();
vi.stubGlobal('document', {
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
const lastMessage = () => sendMessage.mock.lastCall![0] as StartMessage;
let onSessionChanged: (changes: Record<string, { newValue?: unknown }>) => void;
let store: Record<string, unknown> = {}; // chrome.storage.local
let tab = { id: 7, url: tabUrl };
let tabMedia = [sniffed];
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))); // backend offline
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (items: Record<string, unknown>) => void Object.assign(store, items),
    },
    session: {
      get: async (key: string) => (key.startsWith('media_') ? { [key]: tabMedia } : {}),
      onChanged: { addListener: (fn: typeof onSessionChanged) => (onSessionChanged = fn) },
    },
  },
  tabs: { query: async () => [tab], reload: async () => {} },
  permissions: { request: async () => true, contains: async () => true },
  runtime: { sendMessage },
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
  // há mídia detectada: o campo manual fica recolhido; sem download ainda, sem rodapé de progresso
  expect([elements.manual.open, elements.job.hidden, elements.clip.hidden]).toEqual([false, true, true]);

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
  onSessionChanged({ job: { newValue: { status: 'error', percent: 0, message: '', error: 'Este vídeo é protegido por DRM e não pode ser baixado' } } });
  expect(elements.drm.hidden).toBe(false);
  onSessionChanged({ job: { newValue: { status: 'queued', percent: 0, message: 'Na fila...' } } });
  expect(elements.drm.hidden).toBe(true);
});

it('card do stream: só Baixar + menu ⋯ com Copiar URL, Detalhes, Só áudio e Recortar trecho', async () => {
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
    .toEqual(['Só áudio (MP3)', 'Recortar trecho', 'Copiar URL', 'Detalhes']);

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
  expect(elements.job.hidden).toBe(false); // download em curso: rodapé de progresso aparece
  expect(lastMessage()).toMatchObject({ url: sniffed.url, quality: 'audio', headers: sniffed.headers, directMedia: true });

  // Com um download em andamento, os botões do card não disparam outro
  sendMessage.mockClear();
  button(card, 'Baixar').dispatch('click');
  expect(sendMessage).not.toHaveBeenCalled();
  elements.download.disabled = false;
  button(card, 'Baixar').dispatch('click');
  expect(lastMessage()).toMatchObject({ url: sniffed.url, quality: 'best' });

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

  it('baixar mostra no rodapé a thumbnail e o título do vídeo', () => {
    elements['audio-only-site'].checked = false;
    elements['audio-only-site'].dispatch('change');
    clickDownload(button(cards()[0], 'Baixar'));
    expect(lastMessage()).toMatchObject({ url: pageUrl, title: 'Vídeo de teste', thumbnail: probeResult.thumbnail });
    expect([elements.job.hidden, elements['job-preview'].hidden, elements['job-thumb'].hidden]).toEqual([false, false, false]);
    expect([elements['job-thumb'].src, elements['job-title'].textContent]).toEqual([probeResult.thumbnail, 'Vídeo de teste']);
    // reabrir o popup: o estado do job guardado pelo service worker traz a prévia de volta
    onSessionChanged({ job: { newValue: { status: 'downloading', percent: 45, message: 'Baixando [MP4]: 45.0%', title: 'Título final', thumbnail: 'http://inseguro/x.jpg' } } });
    expect([elements['job-title'].textContent, elements['job-thumb'].hidden]).toEqual(['Título final', true]); // só https
    // stream sem título: o host vira o título
    clickDownload(button(cards()[1], 'Baixar'));
    expect(lastMessage()).toMatchObject({ title: 'cdn.site.com', thumbnail: undefined });
    // thumbnail quebrada some e não volta a cada evento
    onSessionChanged({ job: { newValue: { status: 'downloading', percent: 1, message: '', title: 'x', thumbnail: 'https://cdn/quebrada.jpg' } } });
    elements['job-thumb'].dispatch('error');
    onSessionChanged({ job: { newValue: { status: 'downloading', percent: 2, message: '', title: 'x', thumbnail: 'https://cdn/quebrada.jpg' } } });
    expect([elements['job-thumb'].hidden, elements['job-preview'].hidden]).toEqual([true, false]);
    onSessionChanged({ job: { newValue: { status: 'completed', percent: 100, message: 'Concluído' } } });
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
