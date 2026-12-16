/** Documento offscreen (AUDIO_PLAYBACK): o service worker não tem Audio, então pede os sons por mensagem. */

import type { BgMessage, Sound } from '../types';

const FILES: Record<Sound, string> = { cock: 'sounds/shotgun_engatilhando.wav', fire: 'sounds/shotgun_atirando.wav' };

chrome.runtime.onMessage.addListener((msg: BgMessage) => {
  // Um Audio por som: downloads paralelos começando/terminando juntos não cortam o som um do outro
  if (msg?.type === 'playSound' && FILES[msg.sound]) new Audio(chrome.runtime.getURL(FILES[msg.sound])).play().catch(() => {});
});
