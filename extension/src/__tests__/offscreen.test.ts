import { expect, it, vi } from 'vitest';
import type { BgMessage } from '../types';

let listener: (msg: BgMessage) => void;
const played: string[] = [];
vi.stubGlobal('Audio', class {
  constructor(public src: string) {}
  play() {
    played.push(this.src);
    return Promise.reject(new Error('autoplay bloqueado')); // erro de play() não quebra o documento
  }
});
vi.stubGlobal('chrome', {
  runtime: {
    onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
    getURL: (path: string) => `chrome-extension://abc/${path}`,
  },
});
await import('../offscreen/offscreen');

it('toca o arquivo de cada som, um Audio por chamada, e ignora outras mensagens', () => {
  listener({ type: 'playSound', sound: 'cock' });
  listener({ type: 'playSound', sound: 'fire' });
  listener({ type: 'playSound', sound: 'fire' });
  listener({ type: 'cancel', id: 'x' });
  expect(played).toEqual([
    'chrome-extension://abc/sounds/shotgun_engatilhando.wav',
    'chrome-extension://abc/sounds/shotgun_atirando.wav',
    'chrome-extension://abc/sounds/shotgun_atirando.wav',
  ]);
});
