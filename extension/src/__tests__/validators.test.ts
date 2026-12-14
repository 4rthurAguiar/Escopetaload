import { describe, expect, it } from 'vitest';
import { isInstagramUrl, isValidUrl, isYoutubeUrl } from '../validators';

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

  it.each([
    '',
    '   ',
    'https://google.com',
    'https://twitter.com/user/status/123',
    'https://youtube.com/watch',
    'https://youtube.com/watch?v=curto',
    'https://youtube.com/about',
    'texto aleatorio',
    'https://instagram.com/usuario_perfil',
  ])('rejeita %j', (url) => {
    expect(isValidUrl(url)).toBe(false);
  });

  it('rejeita não-strings e v duplicado, como parse_qs do Python', () => {
    expect(isValidUrl(undefined)).toBe(false);
    expect(isValidUrl(42)).toBe(false);
    expect(isYoutubeUrl('https://youtube.com/watch?v=dQw4w9WgXcQ&v=dQw4w9WgXcQ')).toBe(false);
    expect(isYoutubeUrl('https://youtube.com/watch?v=&v=dQw4w9WgXcQ')).toBe(true);
  });
});
