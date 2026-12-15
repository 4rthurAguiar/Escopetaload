import { describe, expect, it } from 'vitest';
import { mediaFromResponse } from '../sniffer';

const res = (url: string, headers: Record<string, string> = {}, initiator = 'https://site.com') => ({
  url,
  initiator,
  responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
});

describe('mediaFromResponse', () => {
  it.each([
    ['https://cdn.site.com/hls/master.m3u8?token=1', {}, 'm3u8'],
    ['https://cdn.site.com/dash/manifest.MPD', {}, 'mpd'],
    ['https://cdn.site.com/v/video.mp4', {}, 'mp4'],
    ['https://cdn.site.com/v/clip.webm', {}, 'webm'],
    ['https://cdn.site.com/a/track.m4a', {}, 'm4a'],
    ['https://cdn.site.com/play?id=1', { 'Content-Type': 'application/vnd.apple.mpegurl' }, 'm3u8'],
    ['https://cdn.site.com/play?id=2', { 'content-type': 'application/x-mpegURL; charset=utf-8' }, 'm3u8'],
    ['https://cdn.site.com/play?id=3', { 'Content-Type': 'application/dash+xml' }, 'mpd'],
    ['https://cdn.site.com/stream', { 'Content-Type': 'video/mp4' }, 'mp4'],
    ['https://cdn.site.com/stream', { 'Content-Type': 'audio/mpeg' }, 'mpeg'],
  ])('detecta %s', (url, headers, ext) => {
    expect(mediaFromResponse(res(url, headers))?.ext).toBe(ext);
  });

  it.each([
    ['https://site.com/index.html', { 'Content-Type': 'text/html' }],
    ['https://site.com/app.js', {}],
    ['https://cdn.site.com/seg-1.ts', { 'Content-Type': 'video/mp2t' }],
    ['https://cdn.site.com/chunk-1.m4s', { 'Content-Type': 'video/mp4' }],
    ['https://rr1---sn.googlevideo.com/videoplayback?itag=22', { 'Content-Type': 'video/mp4' }],
    ['https://scontent.cdninstagram.com/v/x.mp4', {}],
    ['http://127.0.0.1:8765/api/downloads/1/file', { 'Content-Type': 'video/mp4' }],
    ['http://192.168.0.10/video.mp4', {}],
    [`https://cdn.site.com/${'a'.repeat(2048)}.mp4`, {}],
  ])('ignora %s', (url, headers) => {
    expect(mediaFromResponse(res(url, headers))).toBeNull();
  });

  it('guarda tamanho e headers de origem', () => {
    const item = mediaFromResponse(res('https://cdn.site.com/v.mp4', { 'Content-Length': '1234' }));
    expect(item).toEqual({
      url: 'https://cdn.site.com/v.mp4',
      ext: 'mp4',
      size: 1234,
      headers: { 'User-Agent': navigator.userAgent, Origin: 'https://site.com', Referer: 'https://site.com/' },
    });
  });

  it('usa o total do Content-Range em respostas parciais e dispensa initiator não-http', () => {
    const item = mediaFromResponse(
      res('https://cdn.site.com/v.mp4', { 'Content-Length': '100', 'Content-Range': 'bytes 0-99/5000' }, 'chrome-extension://x'),
    );
    expect(item?.size).toBe(5000);
    expect(item?.headers).toEqual({ 'User-Agent': navigator.userAgent });
  });
});
