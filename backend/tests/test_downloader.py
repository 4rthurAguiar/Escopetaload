"""
Testes do VideoDownloader: opções por qualidade, noplaylist e ciclo de vida do arquivo de cookies.
"""

import os
import unittest
from unittest.mock import MagicMock, patch

from downloader import VideoDownloader, parse_ffmpeg_progress, probe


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
        for quality in ("best", "720p", "audio"):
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

    @patch("downloader.get_ffmpeg_path", return_value=None)
    def test_quality_formats_without_ffmpeg(self, _):
        dl = VideoDownloader(output_dir="out")
        self.assertNotIn("merge_output_format", dl._get_options("best"))
        self.assertNotIn("postprocessors", dl._get_options("audio"))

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
                {"format_id": "a-pt", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "language": "pt"},
                {"format_id": "a-en", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "language": "en"},
            ],
        }
        fake_ydl(mock_ydl_class, info=info, seen=seen)
        result = probe("https://site.com/v", "# Netscape HTTP Cookie File\n", {"Referer": "https://site.com/"})

        self.assertEqual(result["title"], "Aula")
        self.assertEqual((result["duration"], result["is_live"], result["has_drm"]), (90.5, False, False))
        self.assertEqual(result["formats"][0], {"format_id": "hls-720", "ext": "mp4", "height": 720,
                                                "resolution": "1280x720", "vcodec": "avc1", "acodec": "none",
                                                "filesize": 1000})
        self.assertEqual(result["audio_langs"], ["en", "pt"])
        self.assertEqual(result["subtitles"], ["en", "pt"])
        self.assertNotIn("description", result)
        self.assertIs(seen["opts"]["ignore_no_formats_error"], True)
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
