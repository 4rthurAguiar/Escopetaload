"""
Validação de URLs e headers antes do download: YouTube/Instagram reconhecidos por padrão e qualquer outro
site http(s) desde que o host seja público (proteção contra SSRF).
"""

import ipaddress
import re
import socket
from typing import Dict, Optional
from urllib.parse import parse_qs, urlparse

# RegEx para identificadores de vídeo do YouTube (11 caracteres alfanuméricos com hífens/underscores)
YOUTUBE_ID_REGEX = re.compile(r"^[a-zA-Z0-9_-]{11}$")

# RegEx para códigos curtos (shortcodes) de posts/reels do Instagram
INSTAGRAM_CODE_REGEX = re.compile(r"^[a-zA-Z0-9_-]+$")


def is_youtube_url(url: str) -> bool:
    """
    Valida se a string fornecida corresponde a uma URL válida do YouTube
    (vídeos padrão, shorts, transmissões ao vivo ou links encurtados youtu.be).
    """
    if not url or not isinstance(url, str):
        return False

    url = url.strip()
    if not url:
        return False

    # Adiciona scheme caso o usuário tenha colado sem 'http(s)://'
    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = "https://" + url

    try:
        parsed = urlparse(url)
    except Exception:
        return False

    domain = parsed.netloc.lower()
    # Remove prefixos comuns de subdomínio
    for prefix in ("www.", "m.", "music."):
        if domain.startswith(prefix):
            domain = domain[len(prefix):]

    # Validação para links encurtados youtu.be/ID
    if domain == "youtu.be":
        video_id = parsed.path.lstrip("/").split("/")[0]
        return bool(YOUTUBE_ID_REGEX.match(video_id))

    # Validação para domínios youtube.com
    if domain == "youtube.com":
        path = parsed.path.rstrip("/")

        # Formato padrão: /watch?v=ID
        if path == "/watch":
            params = parse_qs(parsed.query)
            v_param = params.get("v", [])
            return len(v_param) == 1 and bool(YOUTUBE_ID_REGEX.match(v_param[0]))

        # Formatos de caminho direto: /shorts/ID, /live/ID, /embed/ID
        path_parts = [p for p in path.split("/") if p]
        if len(path_parts) >= 2 and path_parts[0] in ("shorts", "live", "embed"):
            return bool(YOUTUBE_ID_REGEX.match(path_parts[1]))

    return False


def is_instagram_url(url: str) -> bool:
    """
    Valida se a string fornecida corresponde a uma URL válida de post, reel ou TV do Instagram.
    """
    if not url or not isinstance(url, str):
        return False

    url = url.strip()
    if not url:
        return False

    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = "https://" + url

    try:
        parsed = urlparse(url)
    except Exception:
        return False

    domain = parsed.netloc.lower()
    if domain.startswith("www."):
        domain = domain[4:]

    if domain == "instagram.com":
        path_parts = [p for p in parsed.path.split("/") if p]
        # Padrões comuns: /p/CODE/, /reel/CODE/, /reels/CODE/, /tv/CODE/
        if len(path_parts) >= 2 and path_parts[0] in ("p", "reel", "reels", "tv"):
            return bool(INSTAGRAM_CODE_REGEX.match(path_parts[1]))

    return False


def is_public_host(host: str) -> bool:
    """True se o host (IP ou nome) só resolve para IPs públicos: barra loopback, privados, link-local etc."""
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except (OSError, UnicodeError, ValueError):
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])  # IPv6 link-local vem com "%zona"
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        # is_global já exclui privados, loopback, link-local, reservados, 0.0.0.0 e 100.64/10
        if not ip.is_global or ip.is_multicast:
            return False
    return bool(infos)


def is_valid_url(url: str) -> bool:
    """
    Retorna True se a URL puder ser baixada: YouTube/Instagram conhecidos ou qualquer http(s) de host público.
    shortcut: só valida a URL inicial; redirects e DNS rebinding para a rede local passam, checar no socket se o
    backend deixar de ser só loopback de uso pessoal.
    """
    if is_youtube_url(url) or is_instagram_url(url):
        return True
    if not url or not isinstance(url, str) or any(c.isspace() for c in url.strip()):
        return False
    url = url.strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.IGNORECASE):
        url = "https://" + url
    try:
        parsed = urlparse(url)
        host = parsed.hostname
        parsed.port  # porta inválida levanta ValueError
    except ValueError:
        return False
    return parsed.scheme.lower() in ("http", "https") and bool(host) and is_public_host(host)


ALLOWED_HEADERS = {"referer": "Referer", "origin": "Origin", "user-agent": "User-Agent"}
CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def safe_headers(headers: Optional[Dict[str, str]]) -> Optional[Dict[str, str]]:
    """Normaliza os headers vindos do sniffer: só Referer/Origin/User-Agent, sem CR/LF nem controles."""
    if not headers:
        return None
    clean = {}
    for name, value in headers.items():
        canonical = ALLOWED_HEADERS.get(name.strip().lower())
        if not canonical:
            raise ValueError(f"Header não permitido: {name}")
        # Referer é a URL da página, que pode ter query longa
        limit = 4096 if canonical == "Referer" else 2048
        if not isinstance(value, str) or len(value) > limit or CONTROL_CHARS.search(value):
            raise ValueError(f"Valor inválido no header {canonical}.")
        clean[canonical] = value
    return clean
