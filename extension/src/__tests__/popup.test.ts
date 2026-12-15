import { expect, it, vi } from 'vitest';
import type { MediaItem, StartMessage } from '../types';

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
  children: (FakeElement | string)[] = [];
  listeners: Record<string, ((e: unknown) => unknown)[]> = {};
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
  replaceChildren(...children: FakeElement[]) {
    this.children = children;
  }
  append(...children: (FakeElement | string)[]) {
    this.children.push(...children);
  }
}

const elements: Record<string, FakeElement> = {};
vi.stubGlobal('document', {
  getElementById: (id: string) => (elements[id] ??= new FakeElement()),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => new FakeElement(),
});

// Aba aberta direto numa playlist; o sniffer guardou a mesma mídia com token novo e os headers do site
const tabUrl = 'https://cdn.site.com/hls/master.m3u8?token=1';
const sniffed: MediaItem = {
  url: 'https://cdn.site.com/hls/master.m3u8?token=2',
  ext: 'm3u8',
  headers: { Referer: 'https://site.com/', Origin: 'https://site.com' },
};
const sendMessage = vi.fn();
let onSessionChanged: (changes: Record<string, { newValue?: unknown }>) => void;
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))); // backend offline
vi.stubGlobal('chrome', {
  storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: {
      get: async (key: string) => (key === 'media_7' ? { media_7: [sniffed] } : {}),
      onChanged: { addListener: (fn: typeof onSessionChanged) => (onSessionChanged = fn) },
    },
  },
  tabs: { query: async () => [{ id: 7, url: tabUrl }], reload: async () => {} },
  runtime: { sendMessage },
});

it('mídia já marcada envia a URL atual e os headers capturados', async () => {
  await import('../popup/popup');
  const radio = () => (elements['media-list'].children[0] as FakeElement | undefined)?.children[0] as FakeElement;
  await vi.waitFor(() => expect(radio()?.checked).toBe(true));
  expect(elements.url.value).toBe(sniffed.url);

  elements.download.dispatch('click');
  const msg = sendMessage.mock.calls[0][0] as StartMessage;
  expect(msg.url).toBe(sniffed.url);
  expect(msg.headers).toEqual(sniffed.headers);
  expect(msg.directMedia).toBe(true); // stream do sniffer: backend usa só o extrator genérico
});

it('escolher o stream analisa DRM com direct_media; URL digitada volta a ser página', async () => {
  const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
  fetchMock.mockClear();
  const radio = (elements['media-list'].children[0] as FakeElement).children[0] as FakeElement;
  radio.dispatch('change');
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toMatch(/\/api\/probe$/);
  expect(JSON.parse(init.body)).toMatchObject({ url: sniffed.url, headers: sniffed.headers, direct_media: true });

  elements.url.value = 'https://site.com/pagina-do-video';
  elements.url.dispatch('input');
  sendMessage.mockClear();
  elements.download.dispatch('click');
  const msg = sendMessage.mock.calls[0][0] as StartMessage;
  expect([msg.url, msg.headers, msg.directMedia]).toEqual(['https://site.com/pagina-do-video', undefined, false]);
});

it('download recusado por DRM mostra o aviso, e some no próximo download', () => {
  expect(elements.drm.hidden).toBe(true);
  onSessionChanged({ job: { newValue: { status: 'error', percent: 0, message: '', error: 'Este vídeo é protegido por DRM e não pode ser baixado' } } });
  expect(elements.drm.hidden).toBe(false);
  onSessionChanged({ job: { newValue: { status: 'queued', percent: 0, message: 'Na fila...' } } });
  expect(elements.drm.hidden).toBe(true);
});
