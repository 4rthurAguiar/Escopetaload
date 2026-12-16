import { beforeAll, expect, it, vi } from 'vitest';
import type { HistoryEntry, StartMessage } from '../types';

// DOM mínimo (sem jsdom): só o que history/history.ts usa
class FakeElement {
  value = '';
  checked = false;
  hidden = false;
  disabled = false;
  textContent = '';
  children: (FakeElement | string)[] = [];
  listeners: Record<string, (() => void)[]> = {};
  [prop: string]: unknown;
  constructor(public tagName = '') {}
  addEventListener(type: string, fn: () => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatch(type: string) {
    this.listeners[type]?.forEach((fn) => fn());
  }
  append(...children: (FakeElement | string)[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: FakeElement[]) {
    this.children = [...children];
  }
}
const all = (node: FakeElement): FakeElement[] =>
  node.children.flatMap((c) => (c instanceof FakeElement ? [c, ...all(c)] : []));
const text = (node: FakeElement): string =>
  node.children.map((c) => (c instanceof FakeElement ? text(c) : c)).join('') + node.textContent;
const elements: Record<string, FakeElement> = {};
const html = { dataset: {} as Record<string, string> };
vi.stubGlobal('document', {
  documentElement: html,
  getElementById: (id: string) => (elements[id] ??= new FakeElement()),
  createElement: (tag: string) => new FakeElement(tag),
});

const DAY = 86_400_000;
const request: StartMessage = { type: 'start', url: 'https://cdn.escola.com/aula.m3u8', quality: '720p', useCookies: true, directMedia: true };
const entries: HistoryEntry[] = [
  {
    id: 'a', title: 'Aula de Cálculo', url: request.url, sourceUrl: 'https://escola.com/aula/1', host: 'escola.com',
    thumbnail: 'https://escola.com/t.jpg', filename: 'aula.mp4', quality: '720p', downloadId: 42, completedAt: Date.now() - DAY, request,
  },
  // Origem que não é http(s) não vira link; sem downloadId nem pedido salvo não há Pasta nem Baixar novamente
  { id: 'b', title: 'Podcast', url: 'javascript:alert(1)', host: 'podcast.fm', thumbnail: 'http://inseguro/t.jpg', quality: 'audio', completedAt: Date.now() },
];
let store: Record<string, unknown> = {};
const changeListeners: ((changes: Record<string, unknown>) => void)[] = [];
const sendMessage = vi.fn();
const show = vi.fn();
const create = vi.fn();
const confirmMock = vi.fn(() => false);
vi.stubGlobal('confirm', confirmMock);
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (keys: string[]) => structuredClone(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, structuredClone(items));
        const changes = Object.fromEntries(Object.keys(items).map((k) => [k, {}])); // como o chrome.storage real
        changeListeners.forEach((fn) => fn(changes));
      },
      onChanged: { addListener: (fn: (typeof changeListeners)[number]) => changeListeners.push(fn) },
    },
  },
  runtime: { sendMessage },
  downloads: { show },
  tabs: { create },
});

const items = () => elements.list.children as FakeElement[];
const buttons = (item: FakeElement) => all(item).filter((e) => e.tagName === 'button');
const button = (item: FakeElement, label: string) => buttons(item).find((b) => b.textContent === label)!;

beforeAll(async () => {
  await import('../history/history');
  await vi.waitFor(() => expect(elements['empty-text'].textContent).not.toBe(''));
});

it('desativado e vazio: explica o opt-in e oferece ativar ali mesmo', async () => {
  expect(elements['empty-text'].textContent).toContain('desativado');
  expect([elements['enable-here'].hidden, elements.clear.disabled, elements.days.value]).toEqual([false, true, '30']);
  elements['enable-here'].dispatch('click');
  await vi.waitFor(() => expect(elements.enabled.checked).toBe(true));
  expect(store.historyEnabled).toBe(true);
  expect([elements['empty-text'].textContent, elements['enable-here'].hidden]).toEqual(['Nenhum download no histórico ainda.', true]);
});

it('lista com miniatura https, domínio, qualidade e só as ações que valem', async () => {
  store.history = entries;
  changeListeners.forEach((fn) => fn({ history: {} })); // download concluiu com a página aberta
  await vi.waitFor(() => expect(items()).toHaveLength(2));
  const [aula, podcast] = items();
  expect(text(aula)).toContain('Aula de Cálculo');
  expect(text(aula)).toContain('escola.com');
  expect(text(aula)).toContain('720p');
  expect(all(aula).find((e) => e.tagName === 'img')?.src).toBe('https://escola.com/t.jpg');
  expect(buttons(aula).map((b) => b.textContent)).toEqual(['Abrir pasta', 'Abrir guia de origem', 'Baixar novamente', '✕']);
  expect(text(podcast)).toContain('MP3');
  expect(all(podcast).some((e) => e.tagName === 'img')).toBe(false); // http:// não carrega
  expect(buttons(podcast).map((b) => b.textContent)).toEqual(['✕']);
  expect(elements['empty-text'].textContent).toBe('');

  button(aula, 'Abrir pasta').dispatch('click');
  expect(show).toHaveBeenCalledWith(42);
  button(aula, 'Abrir guia de origem').dispatch('click');
  expect(create).toHaveBeenCalledWith({ url: 'https://escola.com/aula/1' }); // a página da aula, não o .m3u8
  button(aula, 'Baixar novamente').dispatch('click');
  expect(sendMessage).toHaveBeenCalledWith(request);
  expect(button(aula, 'Enviado!')).toBeTruthy();
});

it('busca por título ou domínio, com aviso quando nada bate', () => {
  elements.search.value = 'PODCAST';
  elements.search.dispatch('input');
  expect(items().map((i) => text(i).includes('Podcast'))).toEqual([true]);
  elements.search.value = 'escola.com';
  elements.search.dispatch('input');
  expect(items()).toHaveLength(1);
  elements.search.value = 'inexistente';
  elements.search.dispatch('input');
  expect([items().length, elements['empty-text'].textContent]).toEqual([0, 'Nenhum resultado para a busca.']);
  elements.search.value = '';
  elements.search.dispatch('input');
});

it('retenção, remover item e limpar com confirmação', async () => {
  elements.days.value = '7';
  elements.days.dispatch('change');
  await vi.waitFor(() => expect(store.historyDays).toBe(7));

  button(items()[1], '✕').dispatch('click');
  await vi.waitFor(() => expect(items()).toHaveLength(1));
  expect((store.history as HistoryEntry[]).map((e) => e.id)).toEqual(['a']);

  elements.clear.dispatch('click'); // usuário cancela a confirmação: nada some
  expect(confirmMock).toHaveBeenCalled();
  await Promise.resolve();
  expect(store.history).toHaveLength(1);
  confirmMock.mockReturnValueOnce(true);
  elements.clear.dispatch('click');
  await vi.waitFor(() => expect(items()).toHaveLength(0));
  expect([store.history, elements['empty-text'].textContent]).toEqual([[], 'Nenhum download no histórico ainda.']);
});
