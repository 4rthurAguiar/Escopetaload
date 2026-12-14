import { isInstagramUrl, isValidUrl, isYoutubeUrl } from '../validators';
import {
  COOKIE_ORIGINS,
  DEFAULT_BACKEND_URL,
  TERMINAL,
  getBackendUrl,
  type JobState,
  type Quality,
  type StartMessage,
} from '../types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const urlInput = $<HTMLInputElement>('url');
const platform = $('platform');
const quality = $<HTMLSelectElement>('quality');
const useCookies = $<HTMLInputElement>('use-cookies');
const downloadBtn = $<HTMLButtonElement>('download');
const bar = $('bar');
const progress = bar.parentElement!;
const status = $('status');
const backendStatus = $('backend-status');
const offline = $('offline');
const settingsForm = $<HTMLFormElement>('settings');
const settingsToggle = $<HTMLButtonElement>('settings-toggle');
const backendUrlInput = $<HTMLInputElement>('backend-url');

function updatePlatform(): void {
  const url = urlInput.value;
  const name = isYoutubeUrl(url) ? 'YouTube' : isInstagramUrl(url) ? 'Instagram' : '';
  platform.hidden = !name;
  platform.textContent = name;
  platform.className = `badge ${name.toLowerCase()}`;
}

function render(job: JobState): void {
  const active = !TERMINAL.includes(job.status);
  const percent = job.status === 'error' ? 100 : job.percent;
  bar.style.width = `${percent}%`;
  bar.className = job.status;
  progress.setAttribute('aria-valuenow', String(Math.round(percent)));
  status.className = job.status;
  status.textContent = job.status === 'error' ? `Erro no download: ${job.error ?? job.message}` : job.message;
  downloadBtn.disabled = active;
  downloadBtn.textContent = active ? 'Baixando...' : 'Baixar';
}

async function checkHealth(): Promise<void> {
  const backendUrl = await getBackendUrl();
  let ok = false;
  try {
    ok = (await fetch(`${backendUrl}/api/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    // offline
  }
  backendStatus.textContent = ok ? 'Conectado' : 'Offline';
  backendStatus.className = `pill ${ok ? 'online' : 'offline'}`;
  offline.hidden = ok;
}

async function init(): Promise<void> {
  backendUrlInput.value = await getBackendUrl();
  void checkHealth();

  const prefs = await chrome.storage.local.get(['quality', 'useCookies']);
  quality.value = (prefs.quality as Quality) || 'best';
  useCookies.checked = !!prefs.useCookies && (await chrome.permissions.contains({ permissions: ['cookies'], origins: COOKIE_ORIGINS }));

  const { job } = (await chrome.storage.session.get('job')) as { job?: JobState };
  if (job) render(job);
  if (!job || TERMINAL.includes(job.status)) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && isValidUrl(tab.url)) urlInput.value = tab.url;
  }
  updatePlatform();
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.job?.newValue) render(changes.job.newValue as JobState);
});

urlInput.addEventListener('input', updatePlatform);

quality.addEventListener('change', () => void chrome.storage.local.set({ quality: quality.value }));

useCookies.addEventListener('change', async () => {
  // permissions.request precisa ser a primeira chamada do gesto do usuário (sem await antes)
  if (useCookies.checked) {
    useCookies.checked = await chrome.permissions.request({ permissions: ['cookies'], origins: COOKIE_ORIGINS });
  }
  await chrome.storage.local.set({ useCookies: useCookies.checked });
});

downloadBtn.addEventListener('click', () => {
  const url = urlInput.value.trim();
  if (!isValidUrl(url)) {
    render({ status: 'error', percent: 0, message: '', error: 'URL inválida! Insira um link válido do YouTube ou Instagram.' });
    return;
  }
  render({ status: 'queued', percent: 0, message: 'Preparando download...' });
  const msg: StartMessage = { type: 'start', url, quality: quality.value as Quality, useCookies: useCookies.checked };
  void chrome.runtime.sendMessage(msg);
});

settingsToggle.addEventListener('click', () => {
  settingsForm.hidden = !settingsForm.hidden;
  settingsToggle.setAttribute('aria-expanded', String(!settingsForm.hidden));
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  let parsed: URL | null = null;
  try {
    parsed = new URL(backendUrlInput.value.trim() || DEFAULT_BACKEND_URL);
  } catch {
    // tratado abaixo
  }
  // host_permissions só cobrem o backend local
  if (!parsed || parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    backendUrlInput.setCustomValidity('Use http://127.0.0.1:<porta> ou http://localhost:<porta>.');
    backendUrlInput.reportValidity();
    return;
  }
  backendUrlInput.setCustomValidity('');

  await chrome.storage.local.set({ backendUrl: parsed.origin });
  backendUrlInput.value = parsed.origin;
  settingsForm.hidden = true;
  settingsToggle.setAttribute('aria-expanded', 'false');
  void checkHealth();
});

void init();
