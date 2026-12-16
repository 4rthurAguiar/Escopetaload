import { $, el, initAppearance } from '../dom';
import { clearHistory, filterHistory, loadHistory, removeHistoryItem, updateHistoryPrefs } from '../history';
import { PRESETS, type HistoryDays, type HistoryEntry } from '../types';

const enabled = $<HTMLInputElement>('enabled');
const days = $<HTMLSelectElement>('days');
const clear = $<HTMLButtonElement>('clear');
const search = $<HTMLInputElement>('search');
const emptyText = $('empty-text');
const enableHere = $<HTMLButtonElement>('enable-here');
const list = $('list');

const QUALITY: Record<string, string> = { best: 'Melhor', audio: 'MP3' };
let entries: HistoryEntry[] = [];

function item(entry: HistoryEntry): HTMLLIElement {
  const action = (text: string, run: (btn: HTMLButtonElement) => void, label = text) => {
    const btn = el('button', { type: 'button', className: 'chip', textContent: text, ariaLabel: `${label}: ${entry.title}` });
    btn.addEventListener('click', () => run(btn));
    return btn;
  };
  const { downloadId, request } = entry;
  // Só http(s): a origem vem do Referer de sites quaisquer e não pode abrir javascript:, file: etc.
  const target = [entry.sourceUrl, entry.url].find((url) => url && /^https?:\/\//i.test(url));
  const thumb = entry.thumbnail?.startsWith('https://') ? [el('img', { src: entry.thumbnail, alt: '', loading: 'lazy' })] : [];
  thumb.forEach((img) => img.addEventListener('error', () => (img.hidden = true)));
  const quality = PRESETS.includes(entry.quality) ? (QUALITY[entry.quality] ?? entry.quality) : `formato ${entry.quality}`;
  return el('li', { className: 'entry' },
    ...thumb,
    el('div', { className: 'entry-info' },
      el('span', { className: 'entry-title', textContent: entry.title, title: entry.filename ?? entry.title }),
      el('span', { className: 'card-meta' },
        entry.host, ' · ', new Date(entry.completedAt).toLocaleString('pt-BR'), ' ', el('span', { className: 'tag', textContent: quality })),
    ),
    el('div', { className: 'entry-actions' },
      ...(downloadId !== undefined ? [action('Abrir pasta', () => chrome.downloads.show(downloadId))] : []),
      ...(target ? [action('Abrir guia de origem', () => void chrome.tabs.create({ url: target }))] : []),
      ...(request ? [action('Baixar novamente', (btn) => {
        void chrome.runtime.sendMessage({ ...request, type: 'start' });
        btn.textContent = 'Enviado!';
        setTimeout(() => (btn.textContent = 'Baixar novamente'), 1500);
      })] : []),
      action('✕', () => void removeHistoryItem(entry.id), 'Remover do histórico'),
    ),
  );
}

function render(): void {
  const shown = filterHistory(entries, search.value);
  list.replaceChildren(...shown.map(item));
  emptyText.textContent =
    !entries.length && !enabled.checked ? 'O histórico está desativado. Ele é opcional: só depois de ativado os downloads concluídos são salvos, apenas neste computador.'
    : !entries.length ? 'Nenhum download no histórico ainda.'
    : !shown.length ? 'Nenhum resultado para a busca.'
    : '';
  enableHere.hidden = enabled.checked || !!entries.length;
  clear.disabled = !entries.length;
}

async function refresh(): Promise<void> {
  const history = await loadHistory();
  enabled.checked = history.historyEnabled;
  days.value = String(history.historyDays);
  entries = history.history;
  render();
}

// Também pega downloads que terminam com a página aberta e mudanças feitas no popup
chrome.storage.local.onChanged.addListener((changes) => {
  if (changes.history || changes.historyEnabled || changes.historyDays) initAppearance();
initAppearance();
void refresh();
});

enabled.addEventListener('change', () => void updateHistoryPrefs({ historyEnabled: enabled.checked }));
enableHere.addEventListener('click', () => void updateHistoryPrefs({ historyEnabled: true }));
days.addEventListener('change', () => void updateHistoryPrefs({ historyDays: Number(days.value) as HistoryDays }));
clear.addEventListener('click', () => {
  if (confirm('Apagar todo o histórico local? Isso não pode ser desfeito.')) void clearHistory();
});
search.addEventListener('input', render);

initAppearance();
void refresh();
