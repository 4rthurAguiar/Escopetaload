"""
Testes do VideoDownloader: opções por qualidade, noplaylist e ciclo de vida do arquivo de cookies.
"""

import os
import unittest
from unittest.mock import MagicMock, patch

from downloader import VideoDownloader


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


if __name__ == "__main__":
    unittest.main()
