import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobState, StartMessage } from '../types';

// Service worker com chrome.* e fetch simulados: o recorte nunca pode virar download completo em silêncio
let listener: (msg: StartMessage) => void;
let state: JobState | undefined;
const fetchMock = vi.fn();

vi.stubGlobal('fetch', fetchMock);
vi.stubGlobal('chrome', {
  runtime: { onMessage: { addListener: (fn: typeof listener) => (listener = fn) } },
  storage: {
    local: { get: async () => ({}) },
    session: { set: async ({ job }: { job: JobState }) => void (state = job) },
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  notifications: { create: () => {} },
  downloads: { download: async () => {} },
});
await import('../background');

const clipMsg: StartMessage = { type: 'start', url: 'https://youtu.be/jNQXAC9IVRw', quality: 'best', useCookies: false, startTime: 5, endTime: 12 };

async function settle(): Promise<JobState | undefined> {
  await vi.waitFor(() => expect(['error', 'completed']).toContain(state?.status));
  return state;
}

describe('background: proteção do recorte', () => {
  beforeEach(() => {
    state = undefined;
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

  it('download completo não consulta o health', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"parou aqui"}', { status: 400 }));
    listener({ ...clipMsg, startTime: undefined, endTime: undefined });
    await settle();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8765/api/downloads');
    expect(JSON.parse(init.body)).toEqual({ url: clipMsg.url, quality: 'best' });
  });
});
