/**
 * Histórico local de downloads concluídos: opt-in (nada é gravado até o usuário ativar) e só em chrome.storage.local,
 * neste computador. Usado pelo service worker (gravar), pelo popup (preferências) e pela página de histórico.
 * shortcut: serial() só ordena gravações do mesmo contexto; página e service worker gravando no mesmo instante podem
 * perder uma das alterações (raro). Se virar problema, mandar remover/limpar como mensagem ao service worker.
 */

import { serial } from './sniffer';
import type { HistoryDays, HistoryEntry } from './types';

export const MAX_HISTORY = 500;
export const HISTORY_DAYS: HistoryDays[] = [7, 30, 90, 0];
const DAY = 86_400_000;

export interface HistoryPrefs {
  historyEnabled: boolean;
  historyDays: HistoryDays;
}

/** Tira os itens mais velhos que `days` dias (0 = nunca expira) e limita a MAX_HISTORY (a lista é do mais recente). */
export function pruneHistory(entries: HistoryEntry[], days: HistoryDays, now = Date.now()): HistoryEntry[] {
  return entries.filter((e) => !days || now - e.completedAt <= days * DAY).slice(0, MAX_HISTORY);
}

/** Busca sem diferenciar maiúsculas por título, domínio, URL ou nome do arquivo. */
export function filterHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => [e.title, e.host, e.url, e.filename].some((field) => field?.toLowerCase().includes(q)));
}

async function read(): Promise<HistoryPrefs & { history: HistoryEntry[] }> {
  const stored = (await chrome.storage.local.get(['historyEnabled', 'historyDays', 'history'])) as {
    historyEnabled?: boolean; historyDays?: HistoryDays; history?: HistoryEntry[];
  };
  return {
    historyEnabled: stored.historyEnabled === true,
    historyDays: HISTORY_DAYS.includes(stored.historyDays!) ? stored.historyDays! : 30,
    history: stored.history ?? [],
  };
}

/** Preferências e itens ainda válidos; os que expiraram são apagados do disco aqui mesmo. */
export async function loadHistory(): Promise<HistoryPrefs & { history: HistoryEntry[] }> {
  const prefs = await read();
  const history = pruneHistory(prefs.history, prefs.historyDays);
  if (history.length !== prefs.history.length) await chrome.storage.local.set({ history });
  return { ...prefs, history };
}

/** Grava um download concluído, só com o histórico ativado. Em fila: downloads paralelos não apagam um ao outro. */
export const recordHistory = (entry: HistoryEntry) =>
  serial(async () => {
    const { historyEnabled, historyDays, history } = await read();
    if (!historyEnabled) return;
    await chrome.storage.local.set({ history: pruneHistory([entry, ...history.filter((e) => e.id !== entry.id)], historyDays) });
  });

export const removeHistoryItem = (id: string) =>
  serial(async () => {
    const { history } = await read();
    await chrome.storage.local.set({ history: history.filter((e) => e.id !== id) });
  });

export const clearHistory = () => serial(() => chrome.storage.local.set({ history: [] }));

/** Salva as preferências; uma retenção menor já apaga o que passou do prazo. */
export const updateHistoryPrefs = (prefs: Partial<HistoryPrefs>) =>
  serial(async () => {
    await chrome.storage.local.set(prefs);
    if (prefs.historyDays === undefined) return;
    const { history } = await read();
    await chrome.storage.local.set({ history: pruneHistory(history, prefs.historyDays) });
  });
