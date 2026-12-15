import { getCookiesNetscape } from '../cookies';
import { getMedia, sameMedia } from '../sniffer';
import { formatTime, parseTime, validateRange } from '../time';
import { isInstagramUrl, isValidUrl, isYoutubeUrl } from '../validators';
import {
  DEFAULT_BACKEND_URL,
  TERMINAL,
  getBackendUrl,
  type JobState,
  type ProbeResult,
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
const clip = $('clip');
const clipStart = $<HTMLInputElement>('clip-start');
const clipEnd = $<HTMLInputElement>('clip-end');
const clipFfmpeg = $('clip-ffmpeg');
const clipUnsupported = $('clip-unsupported');
const clipFeedback = $('clip-feedback');
const isClip = () => document.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value === 'clip';
const mediaList = $('media-list');
const probeStatus = $('probe-status');
const drm = $('drm');
const redetect = $<HTMLButtonElement>('redetect');

let tabId: number | undefined;
let pageUrl = '';
let probe: ProbeResult | null | undefined; // undefined = analisando; null = sem resultado
let selectedHeaders: Record<string, string> | undefined;
let selectedDirectMedia = false; // URL escolhida é um stream do sniffer (não página nem player Spalla)
let probeSeq = 0; // só a análise mais recente pode atualizar a tela
let streamDrm = false; // stream .m3u8/.mpd escolhido no sniffer tem DRM
let jobDrm = false; // download terminou recusado por DRM

function showDrm(): void {
  drm.hidden = !(probe?.has_drm || streamDrm || jobDrm);
}

/** Lista a página (se o yt-dlp achou formatos) e as mídias que o sniffer capturou nesta aba. */
async function renderMedia(): Promise<void> {
  const choices: { label: string; url: string; ext?: string; headers?: Record<string, string> }[] = [];
  if (probe?.formats.length) {
    const duration = probe.duration ? ` (${formatTime(probe.duration)})` : '';
    choices.push({ label: `Página: ${probe.title ?? pageUrl}${duration}${probe.is_live ? ' · AO VIVO' : ''}`, url: pageUrl });
  }
  for (const m of tabId === undefined ? [] : await getMedia(tabId)) {
    const size = m.size ? ` · ${(m.size / 1048576).toFixed(1)} MB` : '';
    choices.push({ label: `${m.ext.toUpperCase()}${size} · ${new URL(m.url).hostname}`, url: m.url, ext: m.ext, headers: m.headers });
  }
  mediaList.replaceChildren(
    ...choices.map((choice) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'media';
      input.checked = sameMedia(choice.url, urlInput.value.trim());
      const select = () => {
        urlInput.value = choice.url;
        selectedHeaders = choice.headers;
        selectedDirectMedia = choice.ext !== undefined && choice.ext !== 'spalla';
      };
      // Já marcada (aba aberta direto no .m3u8, token renovado): URL, headers e tipo seguem a mídia capturada
      if (input.checked) select();
      input.addEventListener('change', () => {
        select();
        updatePlatform();
        if (choice.ext === 'm3u8' || choice.ext === 'mpd') void checkStreamDrm(choice.url, choice.headers);
      });
      label.title = choice.url;
      label.append(input, ` ${choice.label}`);
      return label;
    }),
  );
  showDrm();
  redetect.hidden = probe === undefined || choices.length > 0;
  probeStatus.textContent = probe === undefined ? 'Analisando a página...' : choices.length ? '' : 'Nenhuma mídia detectada nesta aba.';
}

/** POST /api/probe; null se o backend estiver offline, demorar demais ou não reconhecer a URL. */
async function fetchProbe(url: string, headers?: Record<string, string>, directMedia = false): Promise<ProbeResult | null> {
  try {
    const cookies_netscape = useCookies.checked ? await getCookiesNetscape(url, headers?.Referer) : undefined;
    const res = await fetch(`${await getBackendUrl()}/api/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, cookies_netscape, headers, direct_media: directMedia || undefined }),
      signal: AbortSignal.timeout(30000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Avisa DRM no stream escolhido antes de o usuário tentar baixar (o backend recusaria de todo jeito). */
async function checkStreamDrm(url: string, headers?: Record<string, string>): Promise<void> {
  streamDrm = false;
  showDrm();
  const result = await fetchProbe(url, headers, true);
  if (!sameMedia(urlInput.value.trim(), url)) return; // usuário já escolheu outra coisa
  streamDrm = !!result?.has_drm;
  showDrm();
}

async function runProbe(): Promise<void> {
  const seq = ++probeSeq;
  probe = undefined;
  void renderMedia();
  const result = await fetchProbe(pageUrl); // null: o sniffer ainda pode ter achado algo
  if (seq !== probeSeq) return;
  probe = result;
  await renderMedia();
}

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
  jobDrm = job.status === 'error' && /\bDRM\b/.test(job.error ?? '');
  showDrm();
}

async function checkHealth(): Promise<void> {
  const backendUrl = await getBackendUrl();
  let health: { ffmpeg?: boolean; clip?: boolean } | null = null;
  try {
    const res = await fetch(`${backendUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) health = await res.json();
  } catch {
    // offline
  }
  const ok = !!health;
  clipFfmpeg.hidden = health?.ffmpeg !== false;
  clipUnsupported.hidden = !health || health.clip === true;
  backendStatus.textContent = ok ? 'Conectado' : 'Offline';
  backendStatus.className = `pill ${ok ? 'online' : 'offline'}`;
  offline.hidden = ok;
}

async function init(): Promise<void> {
  backendUrlInput.value = await getBackendUrl();
  void checkHealth();

  const prefs = await chrome.storage.local.get(['quality', 'useCookies']);
  quality.value = (prefs.quality as Quality) || 'best';
  useCookies.checked = !!prefs.useCookies && (await chrome.permissions.contains({ permissions: ['cookies'] }));

  const { job } = (await chrome.storage.session.get('job')) as { job?: JobState };
  if (job) render(job);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  pageUrl = tab?.url && isValidUrl(tab.url) ? tab.url : '';
  if (pageUrl && (!job || TERMINAL.includes(job.status))) urlInput.value = pageUrl;
  updatePlatform();
  if (pageUrl) void runProbe();
  else {
    probe = null;
    void renderMedia();
  }
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.job?.newValue) render(changes.job.newValue as JobState);
  if (tabId !== undefined && changes[`media_${tabId}`]) void renderMedia();
});

urlInput.addEventListener('input', () => {
  selectedHeaders = undefined; // URL digitada não herda os headers da mídia capturada
  selectedDirectMedia = false;
  streamDrm = false;
  updatePlatform();
  void renderMedia();
});

redetect.addEventListener('click', async () => {
  if (tabId === undefined) return;
  // Recarregar refaz as requisições de mídia; o sniffer limpa a lista antiga na navegação.
  // O backend não guarda análise vazia em cache, então a nova análise roda de verdade.
  await chrome.tabs.reload(tabId);
  if (pageUrl) void runProbe();
});

document.querySelectorAll('input[name="mode"]').forEach((radio) =>
  radio.addEventListener('change', () => {
    clip.hidden = !isClip();
  }),
);

/** Mostra na hora como o tempo foi entendido: "1900" vira "19:00". */
function normalizeTime(input: HTMLInputElement): void {
  const seconds = parseTime(input.value);
  if (seconds !== null) input.value = formatTime(seconds);
}

[clipStart, clipEnd].forEach((input) => input.addEventListener('blur', () => normalizeTime(input)));

async function useVideoTime(input: HTMLInputElement): Promise<void> {
  clipFeedback.textContent = '';
  try {
    // activeTab libera a aba ativa enquanto o popup está aberto: sem permissão de host ampla
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => document.querySelector('video')?.currentTime ?? null,
    });
    const time = res?.result;
    if (typeof time === 'number' && Number.isFinite(time)) {
      input.value = formatTime(time);
      return;
    }
    clipFeedback.textContent = 'Nenhum vídeo encontrado nesta aba.';
  } catch {
    clipFeedback.textContent = 'Não foi possível ler o vídeo desta aba.';
  }
}

clip.querySelectorAll<HTMLButtonElement>('button[data-target]').forEach((btn) =>
  btn.addEventListener('click', () => void useVideoTime($<HTMLInputElement>(btn.dataset.target!))),
);

quality.addEventListener('change', () => void chrome.storage.local.set({ quality: quality.value }));

useCookies.addEventListener('change', async () => {
  // permissions.request precisa ser a primeira chamada do gesto do usuário (sem await antes)
  if (useCookies.checked) {
    useCookies.checked = await chrome.permissions.request({ permissions: ['cookies'] });
  }
  await chrome.storage.local.set({ useCookies: useCookies.checked });
});

downloadBtn.addEventListener('click', () => {
  const url = urlInput.value.trim();
  if (!isValidUrl(url)) {
    render({ status: 'error', percent: 0, message: '', error: 'URL inválida! Insira um link http(s) de um site público.' });
    return;
  }
  if (isClip() && !clipUnsupported.hidden) {
    render({ status: 'error', percent: 0, message: '', error: clipUnsupported.textContent ?? '' });
    return;
  }
  if (isClip()) [clipStart, clipEnd].forEach(normalizeTime);
  const range = isClip() ? validateRange(clipStart.value, clipEnd.value) : null;
  if (range && !range.ok) {
    render({ status: 'error', percent: 0, message: '', error: range.error });
    return;
  }
  render({ status: 'queued', percent: 0, message: 'Preparando download...' });
  const msg: StartMessage = {
    type: 'start',
    url,
    quality: quality.value as Quality,
    useCookies: useCookies.checked,
    startTime: range?.startTime,
    endTime: range?.endTime,
    headers: selectedHeaders,
    directMedia: selectedDirectMedia,
  };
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
