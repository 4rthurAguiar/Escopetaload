import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '../types';

let store: Record<string, unknown> = {};
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (keys: string[]) => structuredClone(Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]]))),
      set: async (items: Record<string, unknown>) => void Object.assign(store, structuredClone(items)),
    },
  },
});
const { MAX_HISTORY, clearHistory, filterHistory, loadHistory, pruneHistory, recordHistory, removeHistoryItem, updateHistoryPrefs } =
  await import('../history');

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const entry = (id: string, ageDays: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id, title: `Vídeo ${id}`, url: `https://cdn.site.com/${id}.m3u8`, host: 'site.com', quality: 'best', completedAt: NOW - ageDays * DAY, ...extra,
});

describe('pruneHistory', () => {
  const entries = [entry('a', 1), entry('b', 10), entry('c', 45), entry('d', 120)];
  it.each([
    [7, ['a']],
    [30, ['a', 'b']],
    [90, ['a', 'b', 'c']],
    [0, ['a', 'b', 'c', 'd']], // Nunca
  ] as const)('retenção de %i dias', (days, ids) => {
    expect(pruneHistory(entries, days, NOW).map((e) => e.id)).toEqual(ids);
  });

  it(`limita a ${MAX_HISTORY} itens, mantendo os mais recentes`, () => {
    const many = Array.from({ length: MAX_HISTORY + 20 }, (_, i) => entry(String(i), 0));
    const pruned = pruneHistory(many, 0, NOW);
    expect([pruned.length, pruned[0].id, pruned.at(-1)!.id]).toEqual([MAX_HISTORY, '0', String(MAX_HISTORY - 1)]);
  });
});

it('filterHistory busca sem diferenciar maiúsculas por título, domínio, URL ou arquivo', () => {
  const entries = [
    entry('a', 0, { title: 'Aula de Cálculo', host: 'escola.com.br' }),
    entry('b', 0, { title: 'Show', host: 'www.youtube.com', url: 'https://www.youtube.com/watch?v=xyz' }),
    entry('c', 0, { title: 'Outro', filename: 'Podcast Episodio 3.mp3' }),
  ];
  const ids = (q: string) => filterHistory(entries, q).map((e) => e.id);
  expect(ids('CÁLCULO')).toEqual(['a']);
  expect(ids('escola')).toEqual(['a']);
  expect(ids('v=XYZ')).toEqual(['b']);
  expect(ids('podcast')).toEqual(['c']);
  expect(ids('  ')).toEqual(['a', 'b', 'c']);
  expect(ids('nada')).toEqual([]);
});

describe('gravação no storage', () => {
  beforeEach(() => {
    store = {};
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  it('opt-in: nada é gravado até ativar (nem com o padrão)', async () => {
    await recordHistory(entry('a', 0));
    expect(store.history).toBeUndefined();
    store.historyEnabled = false;
    await recordHistory(entry('a', 0));
    expect(store.history).toBeUndefined();
    expect(await loadHistory()).toEqual({ historyEnabled: false, historyDays: 30, history: [] });
  });

  it('ativado: grava no topo, aplica a retenção e não duplica o mesmo id', async () => {
    store = { historyEnabled: true, historyDays: 7, history: [entry('velho', 8), entry('b', 2)] };
    await Promise.all([recordHistory(entry('c', 0)), recordHistory(entry('d', 0))]); // paralelos não se apagam
    expect((store.history as HistoryEntry[]).map((e) => e.id)).toEqual(['d', 'c', 'b']);
    await recordHistory({ ...entry('c', 0), title: 'novo' });
    expect((store.history as HistoryEntry[]).map((e) => [e.id, e.title])).toEqual([['c', 'novo'], ['d', 'Vídeo d'], ['b', 'Vídeo b']]);
  });

  it('loadHistory apaga do disco o que expirou; retenção menor poda na hora', async () => {
    store = { historyEnabled: true, historyDays: 90, history: [entry('a', 1), entry('b', 20), entry('c', 100)] };
    expect((await loadHistory()).history.map((e) => e.id)).toEqual(['a', 'b']);
    expect((store.history as HistoryEntry[]).length).toBe(2);
    await updateHistoryPrefs({ historyDays: 7 });
    expect([store.historyDays, (store.history as HistoryEntry[]).map((e) => e.id)]).toEqual([7, ['a']]);
    store.historyDays = 999; // valor inválido no storage vira o padrão
    expect((await loadHistory()).historyDays).toBe(30);
  });

  it('remover um item e limpar tudo', async () => {
    store = { historyEnabled: true, history: [entry('a', 0), entry('b', 0)] };
    await removeHistoryItem('a');
    expect((store.history as HistoryEntry[]).map((e) => e.id)).toEqual(['b']);
    await clearHistory();
    expect(store.history).toEqual([]);
    expect(store.historyEnabled).toBe(true); // limpar não desativa
  });
});
