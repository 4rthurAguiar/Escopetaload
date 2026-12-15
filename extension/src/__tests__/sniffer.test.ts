import { describe, expect, it } from 'vitest';
import { identity, mediaFromResponse, pickSentHeaders, sameMedia } from '../sniffer';

const res = (url: string, headers: Record<string, string> = {}, initiator = 'https://site.com', type?: string) => ({
  url,
  initiator,
  type: type as chrome.webRequest.ResourceType | undefined,
  responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
});
const SPALLA = 'https://beyond.spalla.io/player/?video=01a155f9-02dc-714d-837d-9749fbfbc8fb';

describe('identity', () => {
  it('ignora parâmetros voláteis e a ordem, mas separa ids diferentes', () => {
    expect(identity('https://cdn.com/v.m3u8?token=1&sjwt=a&uid=u&range=0-9')).toBe('https://cdn.com/v.m3u8');
    expect(identity('https://cdn.com/play?type=hls&id=1&Expires=9&_t=5')).toBe('https://cdn.com/play?id=1&type=hls');
    expect(sameMedia('https://cdn.com/play?id=1&sig=a', 'https://cdn.com/play?sig=b&id=1')).toBe(true);
    expect(sameMedia('https://cdn.com/play?id=1', 'https://cdn.com/play?id=2')).toBe(false);
    expect(sameMedia(`${SPALLA}`, SPALLA.replace('01a155f9', '11a155f9'))).toBe(false);
    expect(sameMedia('https://cdn.com/v.m3u8?jwt=a&signature=b&exp=1', 'https://cdn.com/v.m3u8')).toBe(true);
    expect(sameMedia('texto qualquer', 'texto qualquer')).toBe(false);
  });

  it('ignora assinaturas de CDN sem diferenciar maiúsculas', () => {
    const cloudfront = 'https://d1.cloudfront.net/v/master.m3u8?id=7&Policy=AAA&Key-Pair-Id=K1&Signature=S1';
    expect(identity(cloudfront)).toBe('https://d1.cloudfront.net/v/master.m3u8?id=7');
    expect(sameMedia(cloudfront, 'https://d1.cloudfront.net/v/master.m3u8?Signature=S2&Key-Pair-Id=K1&Policy=BBB&id=7')).toBe(true);
    expect(sameMedia('https://cdn.com/v.mp4?hdnea=a&hdnts=b&AUTH=c&hash=d&HMAC=e', 'https://cdn.com/v.mp4')).toBe(true);
    expect(sameMedia(cloudfront, cloudfront.replace('id=7', 'id=8'))).toBe(false);
  });
});

describe('player Spalla em iframe', () => {
  it('detecta o iframe do player antes do Play, sem headers do portal', () => {
    const item = mediaFromResponse(res(SPALLA, { 'Content-Type': 'text/html' }, 'https://portal.edu.br', 'sub_frame'));
    expect(item).toEqual({ url: SPALLA, ext: 'spalla', headers: { 'User-Agent': navigator.userAgent } });
    expect(mediaFromResponse(res(`${SPALLA}&autoplay=false`, {}, 'https://portal.edu.br', 'sub_frame'))?.ext).toBe('spalla');
  });

  it.each([
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://beyond.spalla.io/player/?video=nao-e-uuid',
    'https://evil.com/player/?video=01a155f9-02dc-714d-837d-9749fbfbc8fb',
    'https://ads.site.com/frame.mp4',
  ])('ignora iframe comum %s', (url) => {
    expect(mediaFromResponse(res(url, { 'Content-Type': 'video/mp4' }, 'https://portal.edu.br', 'sub_frame'))).toBeNull();
  });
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
    ['https://cdn.site.com/play?id=4', { 'Content-Type': 'audio/mpegurl' }, 'm3u8'],
    ['https://cdn.site.com/play?id=5', { 'Content-Type': 'audio/x-mpegurl' }, 'm3u8'],
    ['https://cdn.site.com/get?f=9', { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="Aula 1.MP4"' }, 'mp4'],
    ['https://cdn.site.com/get?f=10', { 'Content-Disposition': "attachment; filename*=UTF-8''aula%202.webm" }, 'webm'],
    [`https://cdn.site.com/v/master.m3u8?Policy=${'p'.repeat(5000)}`, {}, 'm3u8'],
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
    [`https://cdn.site.com/${'a'.repeat(8192)}.mp4`, {}],
    ['https://cdn.site.com/get?f=1', { 'Content-Type': 'text/html', 'Content-Disposition': 'inline; filename="x.mp4"' }],
    ['https://cdn.site.com/get?f=2', { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="a.zip"' }],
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

  it('prefere os headers reais enviados pelo navegador', () => {
    const sent = { Referer: 'https://site.com/curso/aula-3?t=1', Origin: 'https://site.com', 'User-Agent': 'UA real' };
    expect(mediaFromResponse(res('https://cdn.site.com/v.m3u8'), sent)?.headers).toEqual(sent);
    // Referer longo demais para o backend: volta para o initiator
    const long = { Referer: `https://site.com/?${'x'.repeat(4100)}` };
    expect(mediaFromResponse(res('https://cdn.site.com/v.m3u8'), long)?.headers).toEqual({
      'User-Agent': navigator.userAgent, Origin: 'https://site.com', Referer: 'https://site.com/' });
  });

  it('pickSentHeaders só guarda Referer/Origin/User-Agent', () => {
    expect(pickSentHeaders([
      { name: 'referer', value: 'https://site.com/a' }, { name: 'Cookie', value: 'segredo=1' },
      { name: 'Authorization', value: 'Bearer x' }, { name: 'ORIGIN', value: 'https://site.com' }, { name: 'User-Agent', value: 'UA' },
    ])).toEqual({ Referer: 'https://site.com/a', Origin: 'https://site.com', 'User-Agent': 'UA' });
    expect(pickSentHeaders(undefined)).toEqual({});
  });

  it.each([301, 302, 307, 308, 403, 404, 500])('ignora resposta %i (redirect ou erro)', (statusCode) => {
    expect(mediaFromResponse({ ...res('https://www.site.com/assets/1/index.m3u8'), statusCode })).toBeNull();
  });

  it.each([200, 206, undefined])('aceita resposta %s', (statusCode) => {
    expect(mediaFromResponse({ ...res('https://cdn.site.com/1/index.m3u8'), statusCode })?.ext).toBe('m3u8');
  });

  it('usa o total do Content-Range em respostas parciais e dispensa initiator não-http', () => {
    const item = mediaFromResponse(
      res('https://cdn.site.com/v.mp4', { 'Content-Length': '100', 'Content-Range': 'bytes 0-99/5000' }, 'chrome-extension://x'),
    );
    expect(item?.size).toBe(5000);
    expect(item?.headers).toEqual({ 'User-Agent': navigator.userAgent });
  });
});
