import { describe, expect, it } from 'vitest';
import { isInstagramUrl, isValidUrl, isYoutubeUrl, parseLangs } from '../validators';

// Mesmos casos de meu_video_downloader/tests/test_validators.py
describe('validators', () => {
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/watch?v=dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/live/dQw4w9WgXcQ',
    'https://www.youtube.com/watch?feature=shared&v=dQw4w9WgXcQ&t=10s',
    'youtube.com/watch?v=dQw4w9WgXcQ',
    'youtu.be/dQw4w9WgXcQ',
  ])('aceita YouTube %s', (url) => {
    expect(isYoutubeUrl(url)).toBe(true);
    expect(isValidUrl(url)).toBe(true);
  });

  it.each([
    'https://www.instagram.com/p/DFxyz123/',
    'https://instagram.com/p/DFxyz123',
    'https://www.instagram.com/reel/DFxyz123/',
    'https://www.instagram.com/reels/DFxyz123/',
    'https://www.instagram.com/tv/DFxyz123/',
    'https://www.instagram.com/reel/DFxyz123/?igsh=abcdef',
    'instagram.com/reel/DFxyz123',
  ])('aceita Instagram %s', (url) => {
    expect(isInstagramUrl(url)).toBe(true);
    expect(isValidUrl(url)).toBe(true);
  });

  it.each(['https://youtube.com/watch', 'https://youtube.com/watch?v=curto', 'https://youtube.com/about', 'https://google.com'])(
    'não reconhece como YouTube/Instagram %s',
    (url) => {
      expect(isYoutubeUrl(url) || isInstagramUrl(url)).toBe(false);
    },
  );

  it.each([
    'https://google.com',
    'https://twitter.com/user/status/123',
    'https://instagram.com/usuario_perfil',
    'http://cdn.example.com/hls/master.m3u8?token=abc',
    'cdn.example.com/video.mp4',
    'https://cdn.example.com:8443/manifest.mpd',
    'https://93.184.216.34/video.mp4',
    'https://[2606:2800:220:1::1]/video.mp4',
    'https://10.tv/video',
  ])('aceita site público %s', (url) => {
    expect(isValidUrl(url)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'texto aleatorio',
    'chrome://extensions',
    'edge://settings',
    'about:blank',
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    'ftp://cdn.example.com/v.mp4',
    'localhost:8765/api/health',
    'http://localhost:8765/api/health',
    'http://app.localhost/',
    'http://nas.local/v.mp4',
    'http://intranet/v.mp4',
    'http://127.0.0.1:8765/',
    'http://127.1/',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://172.16.5.4/',
    'http://192.168.1.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
  ])('rejeita %j', (url) => {
    expect(isValidUrl(url)).toBe(false);
  });

  it('rejeita não-strings e v duplicado, como parse_qs do Python', () => {
    expect(isValidUrl(undefined)).toBe(false);
    expect(isValidUrl(42)).toBe(false);
    expect(isYoutubeUrl('https://youtube.com/watch?v=dQw4w9WgXcQ&v=dQw4w9WgXcQ')).toBe(false);
    expect(isYoutubeUrl('https://youtube.com/watch?v=&v=dQw4w9WgXcQ')).toBe(true);
  });

  it('parseLangs aceita só códigos de idioma que o backend aceita, sem repetir, até 10', () => {
    expect(parseLangs(' pt, en;pt-BR  zh-Hant ')).toEqual(['pt', 'en', 'pt-BR', 'zh-Hant']);
    expect(parseLangs('pt.*, all, e, en|pt, pt-, pt, ')).toEqual(['all', 'pt']);
    expect(parseLangs('')).toEqual([]);
    expect(parseLangs('aa ab ac ad ae af ag ah ai aj ak al')).toHaveLength(10);
  });
});
