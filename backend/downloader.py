"""
Módulo core responsável pelo download de mídias encapsulando o yt-dlp.
Adaptado de meu_video_downloader/src/core/downloader.py, sem winreg, PyInstaller ou
leitura de cookies do navegador no disco: cookies chegam opcionalmente em formato Netscape.
"""

import json
import os
import re
import shutil
import tempfile
import threading
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlencode, urlparse

import yt_dlp
from yt_dlp.utils.networking import std_headers

from validators import is_valid_url

SPALLA_REFERER = "https://beyond.spalla.io/"
DRM_MESSAGE = "Este vídeo é protegido por DRM e não pode ser baixado: o EscopetaLoad não contorna essa proteção."
# yt-dlp: "This video is DRM protected", "... DRM protected and only images are available..."
DRM_ERROR = re.compile(r"\bDRM\b")
HEIGHTS = {"1080p": 1080, "720p": 720, "480p": 480}
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


def format_clip_time(seconds: float) -> str:
    """Formata segundos para nome de arquivo seguro no Windows: 75 -> 01m15s, 3725 -> 1h02m05s."""
    hours, rest = divmod(int(seconds), 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}h{minutes:02d}m{secs:02d}s" if hours else f"{minutes:02d}m{secs:02d}s"


def parse_ffmpeg_progress(text: str, target_duration: float) -> Tuple[Optional[float], str]:
    """Lê a saída de `ffmpeg -progress`: devolve (percentual limitado a 99, velocidade) do último bloco válido."""
    out_us, speed = None, ""
    for line in text.splitlines():
        key, _, value = line.strip().partition("=")
        if key == "out_time_us" and value.isdigit():  # ignora "N/A" e negativos do início
            out_us = int(value)
        elif key == "speed" and value and value != "N/A":
            speed = value
    if out_us is None or target_duration <= 0:
        return None, speed
    # 99 no máximo: em jobs.py 100% já significa "processing"; o hook "finished" do yt-dlp é que fecha em 100
    return min(99.0, out_us / 1_000_000 / target_duration * 100.0), speed


def get_ffmpeg_path() -> Optional[str]:
    """Retorna o ffmpeg configurado em FFMPEG_PATH ou o encontrado no PATH."""
    configured = os.environ.get("FFMPEG_PATH")
    if configured and os.path.isfile(configured):
        return configured
    return shutil.which("ffmpeg")


def write_cookiefile(cookies_netscape: Optional[str]) -> Optional[str]:
    """Grava os cookies Netscape num temporário (o chamador apaga) ou devolve None se não houver cookies."""
    if not cookies_netscape:
        return None
    # mkstemp cria o arquivo com permissão 0600; fica fora do diretório do job para nunca ser servido
    fd, cookiefile = tempfile.mkstemp(prefix="escopetaload-cookies-", suffix=".txt")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(cookies_netscape)
    return cookiefile


def summarize_info(info: Dict[str, Any]) -> Dict[str, Any]:
    """Reduz o info_dict do yt-dlp ao que o popup mostra (o original tem centenas de campos)."""
    # Vídeo único (ex.: .mp4 direto) vem com a URL no topo e sem lista de formatos
    formats = info.get("formats") or ([info] if info.get("url") else [])
    return {
        "title": info.get("title"),
        "thumbnail": info.get("thumbnail"),
        "duration": info.get("duration"),
        "is_live": bool(info.get("is_live")),
        # _has_drm vem do yt-dlp, que já tira da lista os formatos com DRM
        "has_drm": bool(info.get("_has_drm")) or any(f.get("has_drm") is True for f in formats),
        "formats": [
            {
                "format_id": f.get("format_id"),
                "ext": f.get("ext"),
                "height": f.get("height"),
                "resolution": f.get("resolution"),
                "vcodec": f.get("vcodec"),
                "acodec": f.get("acodec"),
                "filesize": f.get("filesize") or f.get("filesize_approx"),
                "tbr": f.get("tbr"),
            }
            for f in formats
        ],
        "audio_langs": sorted({f["language"] for f in formats if f.get("language") and f.get("acodec") != "none"}),
        "subtitles": sorted(info.get("subtitles") or {}),
    }


def spalla_video_id(url: str) -> Optional[str]:
    """ID do vídeo se a URL for o player https://beyond.spalla.io/player/?video=<uuid>, senão None."""
    parsed = urlparse(url.strip())
    if parsed.scheme != "https" or parsed.hostname != "beyond.spalla.io" or parsed.path.rstrip("/") != "/player":
        return None
    video = parse_qs(parsed.query).get("video", [])
    return video[0].lower() if len(video) == 1 and UUID_RE.match(video[0]) else None


def resolve_spalla(
    url: str, headers: Optional[Dict[str, str]] = None
) -> Optional[Tuple[str, Dict[str, Any], Dict[str, str]]]:
    """
    O og:video da página do player Spalla tem token falso (sjwt=og, HTTP 403): pede à API pública do player o
    token assinado e a CDN, como o próprio player faz. Devolve (url_hls, {title, duration}, headers) ou None.
    """
    video_id = spalla_video_id(url)
    if not video_id:
        return None
    headers = {"Referer": SPALLA_REFERER, **(headers or {})}

    def get_json(path: str) -> Dict[str, Any]:
        request = urllib.request.Request(f"https://beyond.spalla.io{path}", headers={
            "User-Agent": headers.get("User-Agent") or std_headers["User-Agent"], "Referer": headers["Referer"]})
        try:
            with urllib.request.urlopen(request, timeout=10) as resp:
                data = json.load(resp)
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"A API da Spalla respondeu HTTP {exc.code}: vídeo inexistente ou indisponível.") from exc
        return data if isinstance(data, dict) else {}

    auth = get_json(f"/cache/auth/{video_id}?{urlencode({'video': video_id})}")
    if auth.get("gated"):
        raise RuntimeError("Este vídeo da Spalla tem acesso restrito (gated): o EscopetaLoad não contorna isso.")
    uid = auth.get("uid")
    config = get_json(f"/cache/config/{video_id}?{urlencode({'uid': uid})}") if isinstance(uid, str) else {}
    token = config.get("lm_live_jwt_token")
    cdns = [c for c in config.get("lm_live_cdns") or [] if isinstance(c, dict) and isinstance(c.get("URL"), str)]
    cdns.sort(key=lambda c: c.get("Nome") != config.get("lm_live_cdn_inicial"))  # a CDN inicial primeiro
    # A CDN vem de resposta externa: mesma proteção contra SSRF das URLs do usuário
    cdn = next((c["URL"] for c in cdns if c["URL"].startswith("https://") and is_valid_url(c["URL"])), None)
    if not isinstance(uid, str) or not isinstance(token, str) or not token or not cdn:
        raise RuntimeError("A Spalla não devolveu token ou CDN para este vídeo.")

    hls = f"{cdn.rstrip('/')}/{video_id}/playlist.m3u8?{urlencode({'sjwt': token, 'uid': uid})}"
    title = re.sub(r"\.mp4$", "", str(config.get("lm_live_nome") or ""), flags=re.IGNORECASE).strip()
    duration = config.get("sp_duracao")
    meta = {"id": video_id, "title": title or None, "duration": duration if isinstance(duration, (int, float)) else None}
    return hls, meta, headers


# Stream direto capturado pelo sniffer: extratores de página com regex amplo (ex.: udemy:course casa qualquer
# udemy.com/<x>) tratariam a URL do .m3u8 como página e falhariam; o genérico lê HLS/DASH/MP4 e marca DRM
GENERIC_ONLY = {"allowed_extractors": ["generic"]}


def probe(
    url: str,
    cookies_netscape: Optional[str] = None,
    headers: Optional[Dict[str, str]] = None,
    direct_media: bool = False,
) -> Dict[str, Any]:
    """Extrai os metadados da URL sem baixar nada."""
    spalla = resolve_spalla(url, headers)
    if spalla:
        url, _, headers = spalla
    cookiefile = write_cookiefile(cookies_netscape)
    opts: Dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "extract_flat": False,
        # Canal ou playlist do YouTube: só o primeiro item, senão o popup trava raspando centenas de vídeos
        "playlist_items": "1",
        "socket_timeout": 15,
        # Vídeo só com DRM vira aviso em vez de erro: o info volta com _has_drm para o popup avisar
        "ignore_no_formats_error": True,
    }
    if cookiefile:
        opts["cookiefile"] = cookiefile
    if headers:
        opts["http_headers"] = headers
    if direct_media and not spalla:
        opts.update(GENERIC_ONLY)
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False) or {}
            # Dentro do with: entries pode ser preguiçoso e ainda precisar do ydl (e do cookiefile)
            # shortcut: página com vários vídeos mostra só o primeiro; listar todos quando o popup tiver seletor (Fase 2)
            if info.get("_type") == "playlist" and info.get("entries"):
                info = next((e for e in info["entries"] if e), {})
    except Exception as exc:
        if not DRM_ERROR.search(str(exc)):
            raise
        info = {"_has_drm": True}  # extrator recusou por DRM: o popup mostra o aviso em vez de um erro cru
    finally:
        if cookiefile:
            os.remove(cookiefile)
    result = summarize_info(info)
    if spalla:
        result.update({k: v for k, v in spalla[1].items() if k != "id" and v is not None})
    return result


class VideoDownloader:
    """
    Controlador de downloads utilizando a engine yt-dlp.
    Oferece suporte a seleção de qualidade, cookies opcionais e monitoramento de progresso.
    """

    clip = False  # True durante o download de um trecho
    target_duration = 0.0  # duração esperada do trecho, em segundos (0 = desconhecida)

    def __init__(
        self,
        output_dir: str,
        progress_callback: Optional[Callable[[float, str], None]] = None,
    ):
        """
        :param output_dir: Diretório de destino (um diretório temporário próprio por job).
        :param progress_callback: Função chamada com (percentual: float, texto_status: str).
        """
        self.output_dir = output_dir
        self.progress_callback = progress_callback

    def _progress_hook(self, d: Dict[str, Any]) -> None:
        """Hook invocado pelo yt-dlp durante as etapas do download."""
        if not self.progress_callback:
            return

        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            downloaded = d.get("downloaded_bytes", 0)

            if total > 0:
                percent = (downloaded / total) * 100.0
            else:
                raw_percent = d.get("_percent_str", "0%").replace("%", "").strip()
                try:
                    percent = float(raw_percent)
                except ValueError:
                    percent = 0.0

            speed = d.get("_speed_str", "").strip()
            eta = d.get("_eta_str", "").strip()
            ext = d.get("info_dict", {}).get("ext", "").strip()
            stream_tag = f" [{ext.upper()}]" if ext else ""

            details = []
            if speed:
                details.append(speed)
            if eta:
                details.append(f"ETA: {eta}")

            if self.clip and not total:
                # Recorte via FFmpeg não informa o tamanho total: mostra o que já baixou em vez de 0.0% parado
                info_text = f"Baixando trecho{stream_tag}..."
                if downloaded:
                    info_text += f" {yt_dlp.utils.format_bytes(downloaded)}"
            else:
                info_text = f"{'Baixando trecho' if self.clip else 'Baixando'}{stream_tag}: {percent:.1f}%"
            if details:
                info_text += f" ({', '.join(details)})"

            self.progress_callback(percent, info_text)

        elif status == "finished":
            ext = d.get("info_dict", {}).get("ext", "").strip()
            stream_tag = f" [{ext.upper()}]" if ext else ""
            self.progress_callback(100.0, f"Download{stream_tag} finalizado! Processando...")

    def _watch_progress(self, progress_file: str, stop: threading.Event) -> None:
        """Repassa o progresso real do corte (tempo já gravado / duração do trecho) sem nunca regredir."""
        best = 0.0
        while not stop.wait(0.3):
            try:
                with open(progress_file, encoding="utf-8", errors="ignore") as f:
                    percent, speed = parse_ffmpeg_progress(f.read(), self.target_duration)
            except OSError:
                continue  # arquivo ocupado pelo FFmpeg neste instante: tenta na próxima volta
            if percent is None or percent <= best:
                continue
            best = percent
            try:
                self.progress_callback(percent, f"Baixando trecho: {percent:.1f}%" + (f" ({speed})" if speed else ""))
            except Exception:
                return  # Cancelled: o hook do yt-dlp repete o cancelamento quando o corte termina

    def _get_options(
        self,
        quality: str,
        cookiefile: Optional[str] = None,
        start_time: Optional[float] = None,
        end_time: Optional[float] = None,
        progress_file: Optional[str] = None,
        headers: Optional[Dict[str, str]] = None,
        direct_media: bool = False,
        container: str = "mp4",
        audio_langs: Optional[List[str]] = None,
        prefer_original_audio: bool = False,
        subtitles: bool = False,
        subtitle_langs: Optional[List[str]] = None,
        throttle_rate: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Gera o dicionário de opções para o YoutubeDL. `quality` é um preset ou um format_id do probe, que a API
        já validou (sem operadores do seletor do yt-dlp).
        """
        clip = start_time is not None or end_time is not None
        start = start_time if start_time is not None else 0.0
        end = end_time if end_time is not None else float("inf")
        # Sufixo do trecho evita sobrescrever o vídeo completo ou outros trechos do mesmo vídeo
        suffix = f" {format_clip_time(start)}-{format_clip_time(end) if end_time is not None else 'fim'}" if clip else ""
        outtmpl = os.path.join(self.output_dir, f"%(title).120s [%(id)s]{suffix}.%(ext)s")

        ydl_opts: Dict[str, Any] = {
            "outtmpl": outtmpl,
            "progress_hooks": [self._progress_hook],
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            # O arquivo vai para o navegador do usuário, que pode estar no Windows mesmo com backend Linux
            "windowsfilenames": True,
        }

        ffmpeg_bin = get_ffmpeg_path()
        if ffmpeg_bin:
            ydl_opts["ffmpeg_location"] = ffmpeg_bin

        # Idiomas preferidos viram alternativas do seletor; o último "bestaudio" garante que nunca falha por idioma
        audio = "/".join([f"bestaudio[language^={lang}]" for lang in audio_langs or []] + ["bestaudio"])
        postprocessors: List[Dict[str, Any]] = []
        if quality == "audio":
            ydl_opts["format"] = f"{audio}/best"
            if ffmpeg_bin:
                postprocessors.append({
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "192",
                })
        else:
            plus = f"({audio})" if audio_langs else audio
            if quality in HEIGHTS:
                height = HEIGHTS[quality]
                ydl_opts["format"] = f"bestvideo[height<={height}]+{plus}/best[height<={height}]/best"
            elif quality == "best":
                ydl_opts["format"] = f"bestvideo+{plus}/best"
            else:
                # format_id do probe: vídeo sem áudio (DASH do YouTube) ganha áudio; já muxado baixa direto
                ydl_opts["format"] = f"{quality}+{plus}/{quality}"
            if ffmpeg_bin:
                ydl_opts["merge_output_format"] = container
                if container == "mkv":
                    # Formato já muxado (sem merge) também sai em MKV: remux com -c copy, sem re-encode
                    postprocessors.append({"key": "FFmpegVideoRemuxer", "preferedformat": "mkv"})
                if subtitles:
                    # Legenda só serve embutida (o job entrega um arquivo); idioma ausente só gera aviso no yt-dlp
                    ydl_opts["writesubtitles"] = True
                    ydl_opts["subtitleslangs"] = subtitle_langs or ["pt", "pt-BR", "en"]
                    postprocessors.append({"key": "FFmpegEmbedSubtitle", "already_have_subtitle": False})
        if postprocessors:
            ydl_opts["postprocessors"] = postprocessors

        if prefer_original_audio:
            # "lang" ordena pela language_preference do extrator, que o YouTube usa para marcar a faixa original
            ydl_opts["format_sort"] = ["lang"]

        if throttle_rate:
            ydl_opts["ratelimit"] = throttle_rate

        if cookiefile:
            ydl_opts["cookiefile"] = cookiefile

        if headers:
            # Referer/Origin/User-Agent capturados pelo sniffer: CDNs de streams diretos costumam exigi-los
            ydl_opts["http_headers"] = headers

        if direct_media:
            ydl_opts.update(GENERIC_ONLY)

        if clip:
            ranges = yt_dlp.utils.download_range_func(None, [(start, end)])

            def download_ranges(info: Dict[str, Any], ydl: Any):
                duration = info.get("duration")
                if duration and start >= duration:
                    raise ValueError(
                        f"O início do trecho ({format_clip_time(start)}) passa da duração do vídeo "
                        f"({format_clip_time(duration)})."
                    )
                effective_end = min(end, duration) if duration else end
                self.target_duration = max(effective_end - start, 0.0) if effective_end != float("inf") else 0.0
                return ranges(info, ydl)

            # Sem force_keyframes_at_cuts o FFmpeg usa -c copy: qualidade original e corte em segundos, mas o
            # início cai no keyframe anterior, então o trecho pode sair alguns segundos maior
            ydl_opts["download_ranges"] = download_ranges
            # Com -c copy o FFmpeg mantém o áudio anterior ao início (um WebM de 5s-12s saía com 12s): descarta-o
            ffmpeg_out = ["-copypriorss:a", "0"]
            if progress_file:
                ffmpeg_out += ["-progress", progress_file, "-stats_period", "0.5"]
            ydl_opts["external_downloader_args"] = {"ffmpeg_o": ffmpeg_out}

        return ydl_opts

    def download(
        self,
        url: str,
        quality: str = "best",
        cookies_netscape: Optional[str] = None,
        start_time: Optional[float] = None,
        end_time: Optional[float] = None,
        headers: Optional[Dict[str, str]] = None,
        direct_media: bool = False,
        **options: Any,
    ) -> Dict[str, str]:
        """
        Executa o download do vídeo a partir da URL (inteiro ou só o trecho start_time..end_time, em segundos).
        `options` são as preferências de container, áudio, legendas e throttle repassadas a _get_options.
        Retorna {"path", "title", "filename"} do arquivo final pós-processado.
        """
        self.clip = start_time is not None or end_time is not None
        if self.progress_callback:
            if quality == "audio" and not get_ffmpeg_path():
                self.progress_callback(0.0, "Aviso: FFmpeg não encontrado. O áudio será salvo em formato nativo.")
            elif self.clip:
                self.progress_callback(0.0, "Obtendo informações do trecho...")
            else:
                self.progress_callback(0.0, "Iniciando conexão e obtendo informações...")

        spalla = resolve_spalla(url, headers)
        if spalla:
            url, _, headers = spalla
        cookiefile = write_cookiefile(cookies_netscape)

        # O yt-dlp não emite progresso enquanto o FFmpeg corta: lemos o `-progress` do FFmpeg numa thread
        progress_file, stop, watcher = None, threading.Event(), None
        self.target_duration = 0.0
        if self.clip and self.progress_callback:
            fd, progress_file = tempfile.mkstemp(prefix="escopetaload-progress-", suffix=".txt")
            os.close(fd)
            watcher = threading.Thread(target=self._watch_progress, args=(progress_file, stop), daemon=True)

        try:
            opts = self._get_options(
                quality, cookiefile, start_time, end_time, progress_file, headers, direct_media and not spalla, **options
            )
            if watcher:
                watcher.start()
            with yt_dlp.YoutubeDL(opts) as ydl:
                if spalla:
                    # A playlist HLS se chama "playlist": título/duração reais entram antes do download (nome e recorte)
                    info = ydl.extract_info(url, download=False, process=False)
                    info.update({k: v for k, v in spalla[1].items() if v is not None})
                    info = ydl.process_ie_result(info, download=True)
                else:
                    info = ydl.extract_info(url, download=True)
        except Exception as exc:
            if DRM_ERROR.search(str(exc)):
                raise RuntimeError(DRM_MESSAGE) from exc
            raise
        finally:
            stop.set()
            if watcher and watcher.is_alive():
                watcher.join()
            for temp in (cookiefile, progress_file):
                if temp:
                    os.remove(temp)

        downloads = (info or {}).get("requested_downloads") or []
        path = downloads[0].get("filepath") if downloads else None
        if self.clip and (not path or not os.path.isfile(path) or not os.path.getsize(path)):
            raise RuntimeError("O trecho recortado não foi gerado ou ficou vazio. Confira os tempos de início e fim.")
        if not path or not os.path.isfile(path):
            raise RuntimeError("Arquivo final não encontrado após o download.")

        result = {
            "path": path,
            "title": info.get("title") or "Vídeo",
            "filename": os.path.basename(path),
        }
        channel = info.get("channel") or info.get("uploader")
        if isinstance(channel, str) and channel.strip():
            result["channel"] = channel.strip()  # {canal} no template de nome da extensão
        return result
