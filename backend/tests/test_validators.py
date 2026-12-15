"""
Testes unitários para o módulo de validação de URLs (YouTube, Instagram, sites genéricos e SSRF) e headers.
"""

import socket
import unittest
from unittest.mock import patch

from validators import is_instagram_url, is_valid_url, is_youtube_url, safe_headers

# DNS falso: os testes não dependem de rede
FAKE_DNS = {
    "google.com": ["142.250.79.46"],
    "twitter.com": ["104.244.42.1"],
    "cdn.example.com": ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
    "localhost": ["127.0.0.1", "::1"],
    "intranet.corp": ["10.0.0.5"],
    "rebind.example.com": ["93.184.216.34", "192.168.0.10"],
    "mapped.example.com": ["::ffff:127.0.0.1"],
}


def fake_getaddrinfo(host, *_args, **_kwargs):
    try:
        import ipaddress
        ips = [str(ipaddress.ip_address(host))]
    except ValueError:
        if host not in FAKE_DNS:
            raise socket.gaierror("nome não resolvido")
        ips = FAKE_DNS[host]
    return [(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0)) for ip in ips]


class TestValidators(unittest.TestCase):
    """Testa os validadores de URL contra links suportados e entradas inválidas."""

    def test_youtube_valid_urls(self):
        valid_urls = [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?v=dQw4w9WgXcQ",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ",
            "https://www.youtube.com/watch?feature=shared&v=dQw4w9WgXcQ&t=10s",
            "youtube.com/watch?v=dQw4w9WgXcQ",
            "youtu.be/dQw4w9WgXcQ",
        ]
        for url in valid_urls:
            with self.subTest(url=url):
                self.assertTrue(is_youtube_url(url), f"Falha para YouTube URL válida: {url}")
                self.assertTrue(is_valid_url(url))

    def test_instagram_valid_urls(self):
        valid_urls = [
            "https://www.instagram.com/p/DFxyz123/",
            "https://instagram.com/p/DFxyz123",
            "https://www.instagram.com/reel/DFxyz123/",
            "https://www.instagram.com/reels/DFxyz123/",
            "https://www.instagram.com/tv/DFxyz123/",
            "https://www.instagram.com/reel/DFxyz123/?igsh=abcdef",
            "instagram.com/reel/DFxyz123",
        ]
        for url in valid_urls:
            with self.subTest(url=url):
                self.assertTrue(is_instagram_url(url), f"Falha para Instagram URL válida: {url}")
                self.assertTrue(is_valid_url(url))

    def test_youtube_and_instagram_patterns_reject_other_pages(self):
        for url in ("https://youtube.com/watch", "https://youtube.com/watch?v=curto", "https://youtube.com/about",
                    "https://instagram.com/usuario_perfil", "https://google.com"):
            with self.subTest(url=url):
                self.assertFalse(is_youtube_url(url) or is_instagram_url(url))

    @patch("validators.socket.getaddrinfo", side_effect=fake_getaddrinfo)
    def test_generic_public_urls(self, _):
        for url in (
            "https://google.com",
            "https://twitter.com/user/status/123",
            "http://cdn.example.com/hls/master.m3u8?token=abc",
            "cdn.example.com/video.mp4",
            "https://cdn.example.com:8443/manifest.mpd",
            "https://93.184.216.34/video.mp4",
        ):
            with self.subTest(url=url):
                self.assertTrue(is_valid_url(url), url)

    @patch("validators.socket.getaddrinfo", side_effect=fake_getaddrinfo)
    def test_invalid_urls_and_ssrf(self, _):
        invalid_urls = [
            "",
            "   ",
            "texto aleatorio",
            None,
            "ftp://cdn.example.com/video.mp4",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "chrome://extensions",
            "https://nao-existe.invalid/video.mp4",
            "http://localhost:8765/api/health",
            "localhost:8765/api/health",
            "http://127.0.0.1/",
            "http://127.1/",
            "http://0.0.0.0/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://10.0.0.1/",
            "http://172.16.5.4/",
            "http://192.168.1.1/admin",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://224.0.0.1/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
            "http://240.0.0.1/",
            "http://intranet.corp/video.mp4",
            "http://rebind.example.com/video.mp4",
            "http://mapped.example.com/video.mp4",
            "https://cdn.example.com:99999/video.mp4",
        ]
        for url in invalid_urls:
            with self.subTest(url=url):
                self.assertFalse(is_valid_url(url), f"URL inválida foi aceita: {url}")

    def test_safe_headers(self):
        self.assertIsNone(safe_headers(None))
        self.assertIsNone(safe_headers({}))
        self.assertEqual(
            safe_headers({"referer": "https://site.com/v", "ORIGIN": "https://site.com", "User-Agent": "Mozilla/5.0"}),
            {"Referer": "https://site.com/v", "Origin": "https://site.com", "User-Agent": "Mozilla/5.0"},
        )
        long_referer = "https://site.com/aula?" + "x" * 4000
        self.assertEqual(safe_headers({"Referer": long_referer}), {"Referer": long_referer})
        for bad in ({"Cookie": "a=b"}, {"Host": "127.0.0.1"}, {"Referer": "https://a\r\nX-Evil: 1"},
                    {"Referer": "https://site.com/?" + "x" * 4100}, {"Origin": "https://site.com/" + "x" * 2100},
                    {"Referer": long_referer + "\r\nX-Evil: 1"},
                    {"Origin": "https://a\n"}, {"User-Agent": "x" * 3000}, {"Referer": "a\x00b"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                safe_headers(bad)


if __name__ == "__main__":
    unittest.main()
