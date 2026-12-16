"""
Testes do VideoDownloader: opções por qualidade, noplaylist e ciclo de vida do arquivo de cookies.
"""

import io
import json
import os
import unittest
from unittest.mock import MagicMock, patch

from downloader import VideoDownloader, parse_ffmpeg_progress, probe, resolve_spalla, spalla_video_id, summarize_info

SPALLA_ID = "01a155f9-02dc-714d-837d-9749fbfbc8fb"
SPALLA_URL = f"https://beyond.spalla.io/player/?video={SPALLA_ID}"


def fake_spalla(auth=None, config=None, seen=None):
    """Simula a API pública do player Spalla (/cache/auth e /cache/config)."""
    auth = {"status": "ok", "uid": "u-1", "gated": False, "type": "vod"} if auth is None else auth
    config = {
        "lm_live_nome": "Aula 1 - Revisão.mp4", "sp_duracao": 4004, "lm_live_jwt_token": "JWT.ASSINADO",
        "lm_live_cdn_inicial": "Principal",
        "lm_live_cdns": [{"Nome": "Outra", "URL": "https://93.184.216.35/vod/"},
                         {"Nome": "Principal", "URL": "https://93.184.216.34/vod/"}],
    } if config is None else config

    def urlopen(request, timeout):
        if seen is not None:
            seen.append((request.full_url, dict(request.header_items()), timeout))
        return io.BytesIO(json.dumps(auth if "/cache/auth/" in request.full_url else config).encode())

    return patch("downloader.urllib.request.urlopen", side_effect=urlopen)


def fake_ydl(mock_ydl_class, info=None, error=None, seen=None):
    """Configura o mock do YoutubeDL; `seen` recebe as opções e o conteúdo do cookiefile durante a execução."""
    def build(opts):
        instance = MagicMock()
        instance.__enter__.return_value = instance

        def extract_info(url, download):
            if seen is not None:
                seen["opts"] = opts
                cookiefile = opts.get("cookiefile")
                if cookiefile:
                    with open(cookiefile, encoding="utf-8") as f:
                        seen["cookies"] = f.read()
            if error:
                raise error
            return info

        instance.extract_info.side_effect = extract_info
        return instance

    mock_ydl_class.side_effect = build


class TestVideoDownloader(unittest.TestCase):

    def test_noplaylist_option_is_always_true(self):
        dl = VideoDownloader(output_dir="out")
        for quality in ("best", "1080p", "720p", "480p", "audio", "137"):
            self.assertTrue(dl._get_options(quality)["noplaylist"], quality)

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_quality_formats_with_ffmpeg(self, _):
        dl = VideoDownloader(output_dir="out")
        best = dl._get_options("best")
        self.assertEqual(best["format"], "bestvideo+bestaudio/best")
        self.assertEqual(best["merge_output_format"], "mp4")

        hd = dl._get_options("720p")
        self.assertEqual(hd["format"], "bestvideo[height<=720]+bestaudio/best[height<=720]/best")

        audio = dl._get_options("audio")
        self.assertEqual(audio["format"], "bestaudio/best")
        self.assertEqual(audio["postprocessors"], [
            {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"}
        ])
        self.assertEqual(audio["ffmpeg_location"], "/usr/bin/ffmpeg")
        self.assertNotIn("cookiefile", audio)

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_resolution_presets_and_format_id(self, _):
        dl = VideoDownloader(output_dir="out")
        self.assertEqual(dl._get_options("1080p")["format"], "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best")
        self.assertEqual(dl._get_options("480p")["format"], "bestvideo[height<=480]+bestaudio/best[height<=480]/best")
        self.assertEqual(dl._get_options("137")["format"], "137+bestaudio/137")
        self.assertEqual(dl._get_options("hls-1080p")["merge_output_format"], "mp4")

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_container_mp4_and_mkv(self, _):
        dl = VideoDownloader(output_dir="out")
        mp4 = dl._get_options("best")
        self.assertEqual(mp4["merge_output_format"], "mp4")
        self.assertNotIn("postprocessors", mp4)
        mkv = dl._get_options("720p", container="mkv")
        self.assertEqual(mkv["merge_output_format"], "mkv")
        # remux sem re-encode para formatos já muxados
        self.assertEqual(mkv["postprocessors"], [{"key": "FFmpegVideoRemuxer", "preferedformat": "mkv"}])
        audio = dl._get_options("audio", container="mkv")
        self.assertNotIn("merge_output_format", audio)
        self.assertEqual([p["key"] for p in audio["postprocessors"]], ["FFmpegExtractAudio"])

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_audio_langs_and_original_audio(self, _):
        dl = VideoDownloader(output_dir="out")
        self.assertNotIn("format_sort", dl._get_options("best"))
        opts = dl._get_options("best", audio_langs=["pt", "en"], prefer_original_audio=True)
        self.assertEqual(opts["format"], "bestvideo+(bestaudio[language^=pt]/bestaudio[language^=en]/bestaudio)/best")
        self.assertEqual(opts["format_sort"], ["lang"])
        self.assertEqual(dl._get_options("audio", audio_langs=["pt-BR"])["format"],
                         "bestaudio[language^=pt-BR]/bestaudio/best")
        self.assertEqual(dl._get_options("137", audio_langs=["en"])["format"],
                         "137+(bestaudio[language^=en]/bestaudio)/137")

        # yt-dlp de verdade: idioma preferido quando existe, melhor áudio quando não, sem nunca falhar
        import yt_dlp
        formats = [
            {"format_id": "v", "height": 1080, "vcodec": "avc1", "acodec": "none", "ext": "mp4", "url": "x"},
            {"format_id": "a-en", "vcodec": "none", "acodec": "mp4a", "language": "en", "ext": "m4a", "url": "x"},
            {"format_id": "a-pt", "vcodec": "none", "acodec": "mp4a", "language": "pt-BR", "ext": "m4a", "url": "x"},
            {"format_id": "18", "height": 360, "vcodec": "avc1", "acodec": "mp4a", "ext": "mp4", "url": "x"},
        ]

        def pick(**kw):
            with yt_dlp.YoutubeDL({"quiet": True}) as ydl:
                selector = ydl.build_format_selector(dl._get_options(kw.pop("quality", "best"), **kw)["format"])
                return [f["format_id"] for f in selector({"formats": formats, "incomplete_formats": False})]

        self.assertEqual(pick(audio_langs=["en"]), ["v+a-en"])
        self.assertEqual(pick(audio_langs=["pt"]), ["v+a-pt"])
        self.assertEqual(len(pick(audio_langs=["fr"])), 1)  # sem faixa em francês: cai no melhor áudio
        self.assertEqual(pick(quality="18", audio_langs=["en"]), ["18"])  # já muxado: baixa direto
        self.assertTrue(pick(quality="v")[0].startswith("v+a-"))  # video-only ganha áudio

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_subtitles_and_throttle(self, _):
        dl = VideoDownloader(output_dir="out")
        plain = dl._get_options("best")
        for key in ("writesubtitles", "subtitleslangs", "ratelimit"):
            self.assertNotIn(key, plain)
        opts = dl._get_options("best", subtitles=True, throttle_rate=2_000_000)
        self.assertIs(opts["writesubtitles"], True)
        self.assertEqual(opts["subtitleslangs"], ["pt", "pt-BR", "en"])
        self.assertEqual(opts["postprocessors"], [{"key": "FFmpegEmbedSubtitle", "already_have_subtitle": False}])
        self.assertEqual(opts["ratelimit"], 2_000_000)
        both = dl._get_options("best", container="mkv", subtitles=True, subtitle_langs=["en"])
        self.assertEqual(both["subtitleslangs"], ["en"])
        self.assertEqual([p["key"] for p in both["postprocessors"]], ["FFmpegVideoRemuxer", "FFmpegEmbedSubtitle"])
        # Áudio (MP3) não leva legenda; throttle vale para qualquer qualidade
        audio = dl._get_options("audio", subtitles=True, throttle_rate=50_000)
        self.assertNotIn("writesubtitles", audio)
        self.assertEqual(audio["ratelimit"], 50_000)
        with patch("downloader.get_ffmpeg_path", return_value=None):
            self.assertNotIn("writesubtitles", dl._get_options("best", subtitles=True))

    @patch("yt_dlp.YoutubeDL")
    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_download_forwards_options_and_keeps_clip_and_direct_media(self, _, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, info={"title": "x", "requested_downloads": []}, seen=seen)
        with self.assertRaises(RuntimeError):
            VideoDownloader("out", lambda p, t: None).download(
                "https://cdn.s.com/v.m3u8", "720p", None, 5, 12, {"Referer": "https://s.com/"}, True,
                container="mkv", audio_langs=["pt"], subtitles=True, throttle_rate=100_000)
        opts = seen["opts"]
        self.assertEqual(opts["format"], "bestvideo[height<=720]+(bestaudio[language^=pt]/bestaudio)/best[height<=720]/best")
        self.assertEqual((opts["merge_output_format"], opts["ratelimit"]), ("mkv", 100_000))
        self.assertEqual(opts["allowed_extractors"], ["generic"])
        self.assertIn("download_ranges", opts)
        self.assertEqual(opts["http_headers"], {"Referer": "https://s.com/"})
        # DRM continua recusado com as opções novas
        fake_ydl(mock_ydl_class, error=Exception("ERROR: This video is DRM protected"))
        with self.assertRaisesRegex(RuntimeError, "protegido por DRM"):
            VideoDownloader("out").download("https://s.com/v", "1080p", container="mkv", subtitles=True)

    @patch("downloader.get_ffmpeg_path", return_value=None)
    def test_quality_formats_without_ffmpeg(self, _):
        dl = VideoDownloader(output_dir="out")
        self.assertNotIn("merge_output_format", dl._get_options("best"))
        self.assertNotIn("postprocessors", dl._get_options("audio"))
        self.assertNotIn("postprocessors", dl._get_options("best", container="mkv"))

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_clip_options(self, _):
        dl = VideoDownloader(output_dir="out")
        full = dl._get_options("best")
        self.assertNotIn("download_ranges", full)
        self.assertNotIn("force_keyframes_at_cuts", full)
        self.assertNotIn("external_downloader_args", full)
        self.assertNotIn("external_downloader_args", dl._get_options("best", None, None, None, "p.txt"))
        self.assertEqual(dl._get_options("best", None, 5, 12)["external_downloader_args"],
                         {"ffmpeg_o": ["-copypriorss:a", "0"]})
        self.assertEqual(full["outtmpl"], os.path.join("out", "%(title).120s [%(id)s].%(ext)s"))

        # (start, end), sufixo, ranges do yt-dlp, duração alvo para um vídeo de 4000s
        cases = [
            ((75, 150), "01m15s-02m30s", [{"start_time": 75, "end_time": 150}], 75),
            ((75, None), "01m15s-fim", [{"start_time": 75, "end_time": float("inf")}], 3925),
            ((None, 150), "00m00s-02m30s", [{"start_time": 0.0, "end_time": 150}], 150),
            ((5.5, 3725), "00m05s-1h02m05s", [{"start_time": 5.5, "end_time": 3725}], 3719.5),
            ((3990, 5000), "1h06m30s-1h23m20s", [{"start_time": 3990, "end_time": 5000}], 10),
        ]
        for (start, end), suffix, ranges, target in cases:
            opts = dl._get_options("audio", None, start, end, "p.txt")
            # Sem re-encode: -c copy preserva a qualidade original
            self.assertNotIn("force_keyframes_at_cuts", opts)
            self.assertEqual(opts["external_downloader_args"],
                             {"ffmpeg_o": ["-copypriorss:a", "0", "-progress", "p.txt", "-stats_period", "0.5"]})
            self.assertEqual(opts["outtmpl"], os.path.join("out", f"%(title).120s [%(id)s] {suffix}.%(ext)s"))
            self.assertEqual(list(opts["download_ranges"]({"id": "x", "duration": 4000}, None)), ranges)
            self.assertEqual(dl.target_duration, target)
            self.assertEqual(opts["format"], "bestaudio/best")

        # Sem duração conhecida e sem fim: percentual indisponível
        list(dl._get_options("best", None, 10, None)["download_ranges"]({"id": "x"}, None))
        self.assertEqual(dl.target_duration, 0.0)

    def test_direct_media_uses_only_generic_extractor(self):
        dl = VideoDownloader(output_dir="out")
        self.assertNotIn("allowed_extractors", dl._get_options("best"))
        opts = dl._get_options("best", "c.txt", 5, 12, None, {"Referer": "https://site.com/"}, True)
        self.assertEqual(opts["allowed_extractors"], ["generic"])
        # cookies, headers e recorte continuam valendo com o extrator genérico
        self.assertEqual((opts["cookiefile"], opts["http_headers"]), ("c.txt", {"Referer": "https://site.com/"}))
        self.assertIn("download_ranges", opts)

        # yt-dlp de verdade: sem a restrição o udemy:course sequestra a URL do .m3u8 (id="assets")
        import yt_dlp
        url = "https://www.udemy.com/assets/12345/files/playlist.m3u8?token=x"

        def matching(extra):
            with yt_dlp.YoutubeDL({"quiet": True, **extra}) as ydl:
                return [ie.IE_NAME for ie in ydl._ies.values() if ie.suitable(url)]

        self.assertIn("udemy:course", matching({}))
        self.assertEqual(matching({"allowed_extractors": opts["allowed_extractors"]}), ["generic"])

    @patch("yt_dlp.YoutubeDL")
    def test_probe_direct_media_and_download_forward_flag(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, info={"title": "x", "formats": []}, seen=seen)
        probe("https://cdn.s.com/master.m3u8", direct_media=True)
        self.assertEqual(seen["opts"]["allowed_extractors"], ["generic"])
        probe("https://cdn.s.com/pagina")
        self.assertNotIn("allowed_extractors", seen["opts"])
        # DRM continua recusado com o extrator genérico
        fake_ydl(mock_ydl_class, error=Exception("ERROR: [generic] master: This video is DRM protected"), seen=seen)
        self.assertIs(probe("https://cdn.s.com/master.m3u8", direct_media=True)["has_drm"], True)
        with self.assertRaisesRegex(RuntimeError, "protegido por DRM"):
            VideoDownloader("out").download("https://cdn.s.com/master.m3u8", direct_media=True)
        self.assertEqual(seen["opts"]["allowed_extractors"], ["generic"])

    @patch("yt_dlp.YoutubeDL")
    def test_spalla_ignores_direct_media(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, info={"title": "playlist", "formats": [{"format_id": "hls"}]}, seen=seen)
        with fake_spalla():
            probe(SPALLA_URL, direct_media=True)
        self.assertNotIn("allowed_extractors", seen["opts"])

    def test_headers_option(self):
        dl = VideoDownloader(output_dir="out")
        self.assertNotIn("http_headers", dl._get_options("best"))
        headers = {"Referer": "https://site.com/"}
        self.assertEqual(dl._get_options("best", None, None, None, None, headers)["http_headers"], headers)

    @patch("yt_dlp.YoutubeDL")
    def test_probe_summarizes_and_deletes_cookies(self, mock_ydl_class):
        seen = {}
        info = {
            "title": "Aula", "thumbnail": "https://i/t.jpg", "duration": 90.5, "is_live": False, "_has_drm": None,
            "subtitles": {"pt": [], "en": []}, "id": "x", "description": "não vai para o popup",
            "formats": [
                {"format_id": "hls-720", "ext": "mp4", "height": 720, "resolution": "1280x720", "vcodec": "avc1",
                 "acodec": "none", "filesize_approx": 1000, "url": "https://cdn/x.m3u8"},
                {"format_id": "a-pt", "tbr": 128.5, "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "language": "pt"},
                {"format_id": "a-en", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "language": "en"},
            ],
        }
        fake_ydl(mock_ydl_class, info=info, seen=seen)
        result = probe("https://site.com/v", "# Netscape HTTP Cookie File\n", {"Referer": "https://site.com/"})

        self.assertEqual(result["title"], "Aula")
        self.assertEqual((result["duration"], result["is_live"], result["has_drm"]), (90.5, False, False))
        self.assertEqual(result["formats"][0], {"format_id": "hls-720", "ext": "mp4", "height": 720,
                                                "resolution": "1280x720", "vcodec": "avc1", "acodec": "none",
                                                "filesize": 1000, "tbr": None})
        self.assertEqual(result["formats"][1]["tbr"], 128.5)  # bitrate para o modal de Detalhes
        self.assertEqual(result["audio_langs"], ["en", "pt"])
        self.assertEqual(result["subtitles"], ["en", "pt"])
        self.assertNotIn("description", result)
        self.assertIs(seen["opts"]["ignore_no_formats_error"], True)
        self.assertEqual((seen["opts"]["playlist_items"], seen["opts"]["socket_timeout"]), ("1", 15))
        self.assertEqual(seen["opts"]["http_headers"], {"Referer": "https://site.com/"})
        self.assertEqual(seen["cookies"], "# Netscape HTTP Cookie File\n")
        self.assertFalse(os.path.exists(seen["opts"]["cookiefile"]))

    @patch("yt_dlp.YoutubeDL")
    def test_probe_detects_drm_and_playlist(self, mock_ydl_class):
        # Só formatos com DRM: o yt-dlp os remove e marca _has_drm
        fake_ydl(mock_ydl_class, info={"title": "Filme", "_has_drm": True, "formats": []})
        self.assertEqual((probe("https://s.com/f")["has_drm"], probe("https://s.com/f")["formats"]), (True, []))
        fake_ydl(mock_ydl_class, info={"formats": [{"format_id": "1", "has_drm": True}]})
        self.assertIs(probe("https://s.com/f")["has_drm"], True)
        fake_ydl(mock_ydl_class, info={"_type": "playlist", "entries": [None, {"title": "Primeiro"}, {"title": "2"}]})
        self.assertEqual(probe("https://s.com/lista")["title"], "Primeiro")

    @patch("yt_dlp.YoutubeDL")
    def test_probe_unwraps_lazy_playlist_inside_with(self, mock_ydl_class):
        state = {"open": False}

        def entries():
            self.assertTrue(state["open"], "entries lido depois de fechar o YoutubeDL")
            yield {"title": "Primeiro", "url": "https://cdn/1.mp4", "ext": "mp4"}

        instance = MagicMock()
        instance.__enter__.side_effect = lambda: state.update(open=True) or instance
        instance.__exit__.side_effect = lambda *a: state.update(open=False)
        instance.extract_info.return_value = {"_type": "playlist", "entries": entries()}
        mock_ydl_class.return_value = instance
        result = probe("https://s.com/canal")
        self.assertEqual(result["title"], "Primeiro")
        self.assertEqual(result["formats"][0]["ext"], "mp4")

    def test_summarize_single_format(self):
        result = summarize_info({"title": "v", "url": "https://cdn/v.mp4", "ext": "mp4", "format_id": "mp4"})
        self.assertEqual([(f["format_id"], f["ext"]) for f in result["formats"]], [("mp4", "mp4")])
        self.assertEqual(summarize_info({"title": "sem nada"})["formats"], [])

    def test_spalla_video_id(self):
        self.assertEqual(spalla_video_id(SPALLA_URL), SPALLA_ID)
        self.assertEqual(spalla_video_id(f"https://beyond.spalla.io/player?video={SPALLA_ID.upper()}&x=1"), SPALLA_ID)
        for url in (f"http://beyond.spalla.io/player/?video={SPALLA_ID}", f"https://evil.io/player/?video={SPALLA_ID}",
                    "https://beyond.spalla.io/player/?video=../../x", f"https://beyond.spalla.io/outro/?video={SPALLA_ID}",
                    f"https://beyond.spalla.io/player/?video={SPALLA_ID}&video={SPALLA_ID}", "https://youtu.be/x"):
            self.assertIsNone(spalla_video_id(url), url)

    def test_resolve_spalla(self):
        seen = []
        with fake_spalla(seen=seen):
            hls, meta, headers = resolve_spalla(SPALLA_URL)
        self.assertEqual(hls, f"https://93.184.216.34/vod/{SPALLA_ID}/playlist.m3u8?sjwt=JWT.ASSINADO&uid=u-1")
        self.assertEqual(meta, {"id": SPALLA_ID, "title": "Aula 1 - Revisão", "duration": 4004})
        self.assertEqual(headers, {"Referer": "https://beyond.spalla.io/"})
        self.assertEqual([url for url, _, _ in seen], [
            f"https://beyond.spalla.io/cache/auth/{SPALLA_ID}?video={SPALLA_ID}",
            f"https://beyond.spalla.io/cache/config/{SPALLA_ID}?uid=u-1"])
        self.assertTrue(all(timeout == 10 and h["Referer"] == "https://beyond.spalla.io/" for _, h, timeout in seen))
        self.assertIsNone(resolve_spalla("https://youtu.be/dQw4w9WgXcQ"))

    def test_resolve_spalla_keeps_given_referer(self):
        seen = []
        with fake_spalla(seen=seen):
            _, _, headers = resolve_spalla(SPALLA_URL, {"Referer": "https://portal.edu/", "User-Agent": "UA"})
        self.assertEqual(headers, {"Referer": "https://portal.edu/", "User-Agent": "UA"})
        self.assertEqual((seen[0][1]["Referer"], seen[0][1]["User-agent"]), ("https://portal.edu/", "UA"))

    def test_resolve_spalla_refuses_gated_missing_token_and_private_cdn(self):
        with fake_spalla(auth={"uid": "u-1", "gated": True}), self.assertRaisesRegex(RuntimeError, "acesso restrito"):
            resolve_spalla(SPALLA_URL)
        with fake_spalla(config={"lm_live_cdns": [{"Nome": "A", "URL": "https://93.184.216.34/vod/"}]}), \
                self.assertRaisesRegex(RuntimeError, "token ou CDN"):
            resolve_spalla(SPALLA_URL)
        private = {"lm_live_jwt_token": "t", "lm_live_cdns": [
            {"Nome": "A", "URL": "https://127.0.0.1/vod/"}, {"Nome": "B", "URL": "http://169.254.169.254/"},
            {"Nome": "C", "URL": "https://192.168.0.1/"}]}
        with fake_spalla(config=private), self.assertRaisesRegex(RuntimeError, "token ou CDN"):
            resolve_spalla(SPALLA_URL)
        import urllib.error
        not_found = urllib.error.HTTPError("u", 404, "Not Found", {}, None)
        with patch("downloader.urllib.request.urlopen", side_effect=not_found), \
                self.assertRaisesRegex(RuntimeError, "HTTP 404: vídeo inexistente"):
            resolve_spalla(SPALLA_URL)

    @patch("yt_dlp.YoutubeDL")
    def test_probe_spalla_uses_resolved_hls_and_real_title(self, mock_ydl_class):
        seen = {}

        def build(opts):
            instance = MagicMock()
            instance.__enter__.return_value = instance

            def extract_info(url, download):
                seen["url"], seen["opts"] = url, opts
                return {"title": "playlist", "formats": [{"format_id": "hls-720", "height": 720}]}

            instance.extract_info.side_effect = extract_info
            return instance

        mock_ydl_class.side_effect = build
        with fake_spalla():
            result = probe(SPALLA_URL)
        self.assertTrue(seen["url"].endswith("/playlist.m3u8?sjwt=JWT.ASSINADO&uid=u-1"))
        self.assertEqual(seen["opts"]["http_headers"], {"Referer": "https://beyond.spalla.io/"})
        self.assertEqual((result["title"], result["duration"], len(result["formats"])), ("Aula 1 - Revisão", 4004, 1))

    @patch("downloader.get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    @patch("yt_dlp.YoutubeDL")
    def test_download_spalla_sets_title_before_download_and_keeps_clip(self, mock_ydl_class, _):
        import tempfile
        out = tempfile.mkdtemp()
        final = os.path.join(out, "Aula 1 - Revisão [x] 00m05s-00m12s.mp4")
        with open(final, "wb") as f:
            f.write(b"x")
        seen = {}

        def build(opts):
            instance = MagicMock()
            instance.__enter__.return_value = instance
            seen["opts"] = opts
            instance.extract_info.side_effect = lambda url, download, process: seen.update(url=url, process=process) or {
                "id": "playlist", "title": "playlist", "formats": []}

            def process_ie_result(info, download):
                seen["processed"] = dict(info)
                return {**info, "requested_downloads": [{"filepath": final}]}

            instance.process_ie_result.side_effect = process_ie_result
            return instance

        mock_ydl_class.side_effect = build
        with fake_spalla():
            result = VideoDownloader(out).download(SPALLA_URL, "best", None, 5, 12)
        self.assertIs(seen["process"], False)
        self.assertIn("/playlist.m3u8?sjwt=", seen["url"])
        self.assertEqual({k: seen["processed"][k] for k in ("id", "title", "duration")},
                         {"id": SPALLA_ID, "title": "Aula 1 - Revisão", "duration": 4004})
        self.assertIn("download_ranges", seen["opts"])
        self.assertEqual(seen["opts"]["http_headers"], {"Referer": "https://beyond.spalla.io/"})
        self.assertEqual(result["title"], "Aula 1 - Revisão")

    @patch("yt_dlp.YoutubeDL")
    def test_drm_errors_are_clear(self, mock_ydl_class):
        drm = Exception("ERROR: [generic] master: This video is DRM protected")
        fake_ydl(mock_ydl_class, error=drm)
        # probe: vira has_drm para o popup mostrar o aviso
        self.assertEqual((probe("https://cdn.s.com/master.m3u8")["has_drm"], probe("https://cdn.s.com/m.mpd")["formats"]),
                         (True, []))
        # download: mensagem clara em português, sem tentar contornar
        with self.assertRaises(RuntimeError) as ctx:
            VideoDownloader("out").download("https://cdn.s.com/master.m3u8")
        self.assertIn("protegido por DRM", str(ctx.exception))
        # outros erros passam intactos
        fake_ydl(mock_ydl_class, error=Exception("HTTP Error 403: Forbidden"))
        with self.assertRaisesRegex(Exception, "403"):
            probe("https://cdn.s.com/master.m3u8")
        with self.assertRaisesRegex(Exception, "^HTTP Error 403"):
            VideoDownloader("out").download("https://cdn.s.com/master.m3u8")

    @patch("yt_dlp.YoutubeDL")
    def test_probe_deletes_cookies_on_error(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, error=Exception("Unsupported URL"), seen=seen)
        with self.assertRaises(Exception):
            probe("https://s.com/x", "cookies")
        self.assertFalse(os.path.exists(seen["opts"]["cookiefile"]))

    def test_parse_ffmpeg_progress(self):
        block = "out_time_us=N/A\nspeed=N/A\nprogress=continue\n"
        self.assertEqual(parse_ffmpeg_progress(block, 30), (None, ""))
        text = block + "out_time_us=-9223372036854775807\nout_time_us=15000000\nspeed=2.5x\nprogress=continue\n"
        self.assertEqual(parse_ffmpeg_progress(text, 30), (50.0, "2.5x"))
        # Último valor válido vence; N/A posterior não apaga o anterior
        self.assertEqual(parse_ffmpeg_progress(text + "out_time_us=N/A\nspeed=N/A\n", 30), (50.0, "2.5x"))
        # -c copy pode passar da duração alvo (keyframe): trava em 99 até o hook "finished" mandar 100
        self.assertEqual(parse_ffmpeg_progress("out_time_us=45000000\n", 30), (99.0, ""))
        self.assertEqual(parse_ffmpeg_progress("out_time_us=1000000\n", 0), (None, ""))
        self.assertEqual(parse_ffmpeg_progress("", 30), (None, ""))

    @patch("yt_dlp.YoutubeDL")
    def test_clip_progress_watcher_reports_and_cleans_up(self, mock_ydl_class):
        import tempfile
        import time
        out = tempfile.mkdtemp()
        final = os.path.join(out, "x [abc] 00m05s-00m12s.mp4")
        with open(final, "wb") as f:
            f.write(b"x")
        calls, seen = [], {}

        def build(opts):
            instance = MagicMock()
            instance.__enter__.return_value = instance

            def extract_info(url, download):
                args = opts["external_downloader_args"]["ffmpeg_o"]
                progress_file = args[args.index("-progress") + 1]
                seen["progress_file"] = progress_file
                self.assertNotEqual(os.path.dirname(progress_file), out)
                list(opts["download_ranges"]({"id": "x", "duration": 19}, None))  # 5..12 -> 7s
                for us in ("N/A", "3500000", "1000000", "7000000"):  # 50%, regressão ignorada, 99%
                    with open(progress_file, "a", encoding="utf-8") as f:
                        f.write(f"out_time_us={us}\nspeed=3x\nprogress=continue\n")
                    time.sleep(0.45)
                return {"title": "x", "requested_downloads": [{"filepath": final}]}

            instance.extract_info.side_effect = extract_info
            return instance

        mock_ydl_class.side_effect = build
        VideoDownloader(out, lambda p, t: calls.append((p, t))).download("https://youtu.be/x", "best", None, 5, 12)

        self.assertEqual(calls[0], (0.0, "Obtendo informações do trecho..."))
        self.assertEqual(calls[1:], [(50.0, "Baixando trecho: 50.0% (3x)"), (99.0, "Baixando trecho: 99.0% (3x)")])
        self.assertFalse(os.path.exists(seen["progress_file"]))

    @patch("yt_dlp.YoutubeDL")
    def test_progress_file_removed_when_clip_fails(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, error=Exception("ffmpeg exited with code 1"), seen=seen)
        with self.assertRaises(Exception):
            VideoDownloader("out", lambda p, t: None).download("https://youtu.be/x", "best", None, 5, 12)
        args = seen["opts"]["external_downloader_args"]["ffmpeg_o"]
        self.assertFalse(os.path.exists(args[args.index("-progress") + 1]))

    def test_clip_start_beyond_duration_raises(self):
        opts = VideoDownloader(output_dir="out")._get_options("best", None, 30, None)
        with self.assertRaisesRegex(ValueError, "passa da duração do vídeo"):
            list(opts["download_ranges"]({"id": "x", "duration": 19}, None))

    @patch("yt_dlp.YoutubeDL")
    def test_clip_empty_file_raises(self, mock_ydl_class):
        import tempfile
        out = tempfile.mkdtemp()
        empty = os.path.join(out, "x [abc] 00m05s-00m12s.mp4")
        open(empty, "wb").close()
        fake_ydl(mock_ydl_class, info={"title": "x", "requested_downloads": [{"filepath": empty}]})
        with self.assertRaisesRegex(RuntimeError, "trecho recortado"):
            VideoDownloader(out).download("https://youtu.be/dQw4w9WgXcQ", "best", None, 5, 12)

    def test_ffmpeg_path_env(self):
        from downloader import get_ffmpeg_path
        with patch.dict(os.environ, {"FFMPEG_PATH": __file__}):
            self.assertEqual(get_ffmpeg_path(), __file__)

    @patch("yt_dlp.YoutubeDL")
    def test_download_returns_final_file_and_deletes_cookies(self, mock_ydl_class):
        import tempfile
        out = tempfile.mkdtemp()
        final = os.path.join(out, "Meu Vídeo [abc].mp4")
        open(final, "wb").close()
        seen = {}
        fake_ydl(mock_ydl_class, info={"title": "Meu Vídeo", "requested_downloads": [{"filepath": final}]}, seen=seen)

        result = VideoDownloader(out).download("https://youtu.be/dQw4w9WgXcQ", "best", "# Netscape HTTP Cookie File\n")

        self.assertEqual(result, {"path": final, "title": "Meu Vídeo", "filename": "Meu Vídeo [abc].mp4"})
        self.assertEqual(seen["cookies"], "# Netscape HTTP Cookie File\n")
        self.assertFalse(os.path.exists(seen["opts"]["cookiefile"]))
        self.assertNotEqual(os.path.dirname(seen["opts"]["cookiefile"]), out)

    @patch("yt_dlp.YoutubeDL")
    def test_download_returns_channel_or_uploader(self, mock_ydl_class):
        import tempfile
        out = tempfile.mkdtemp()
        final = os.path.join(out, "x [abc].mp4")
        open(final, "wb").close()
        for extra, expected in [({"channel": "Canal"}, "Canal"), ({"uploader": " Autor "}, "Autor"), ({"channel": "  "}, None), ({}, None)]:
            fake_ydl(mock_ydl_class, info={"title": "x", "requested_downloads": [{"filepath": final}], **extra})
            result = VideoDownloader(out).download("https://youtu.be/dQw4w9WgXcQ", "best")
            self.assertEqual(result.get("channel"), expected, extra)

    @patch("yt_dlp.YoutubeDL")
    def test_cookiefile_deleted_when_download_fails(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, error=Exception("Video unavailable"), seen=seen)

        with self.assertRaises(Exception):
            VideoDownloader("out").download("https://youtu.be/dQw4w9WgXcQ", "audio", "cookies")

        self.assertFalse(os.path.exists(seen["opts"]["cookiefile"]))

    @patch("yt_dlp.YoutubeDL")
    def test_download_without_cookies_and_missing_file(self, mock_ydl_class):
        seen = {}
        fake_ydl(mock_ydl_class, info={"title": "x", "requested_downloads": [{"filepath": "/nao/existe.mp4"}]}, seen=seen)

        with self.assertRaises(RuntimeError):
            VideoDownloader("out").download("https://youtu.be/dQw4w9WgXcQ")
        self.assertNotIn("cookiefile", seen["opts"])

    def test_progress_hook_messages(self):
        calls = []
        dl = VideoDownloader("out", lambda p, t: calls.append((p, t)))
        dl._progress_hook({"status": "downloading", "total_bytes": 200, "downloaded_bytes": 50,
                           "_speed_str": "1MiB/s", "info_dict": {"ext": "mp4"}})
        dl._progress_hook({"status": "finished", "info_dict": {"ext": "m4a"}})
        self.assertEqual(calls, [
            (25.0, "Baixando [MP4]: 25.0% (1MiB/s)"),
            (100.0, "Download [M4A] finalizado! Processando..."),
        ])

    def test_progress_hook_clip_without_total(self):
        calls = []
        dl = VideoDownloader("out", lambda p, t: calls.append((p, t)))
        dl.clip = True
        dl._progress_hook({"status": "downloading", "downloaded_bytes": 2048, "_percent_str": "  N/A%",
                           "_speed_str": "1MiB/s", "info_dict": {"ext": "mp4"}})
        self.assertEqual(calls, [(0.0, "Baixando trecho [MP4]... 2.00KiB (1MiB/s)")])


if __name__ == "__main__":
    unittest.main()
