"""
Módulo core responsável pelo download de mídias encapsulando o yt-dlp.
Adaptado de meu_video_downloader/src/core/downloader.py, sem winreg, PyInstaller ou
leitura de cookies do navegador no disco: cookies chegam opcionalmente em formato Netscape.
"""

import os
import shutil
import tempfile
from typing import Any, Callable, Dict, Optional

import yt_dlp


def get_ffmpeg_path() -> Optional[str]:
    """Retorna o ffmpeg configurado em FFMPEG_PATH ou o encontrado no PATH."""
    configured = os.environ.get("FFMPEG_PATH")
    if configured and os.path.isfile(configured):
        return configured
    return shutil.which("ffmpeg")


class VideoDownloader:
    """
    Controlador de downloads utilizando a engine yt-dlp.
    Oferece suporte a seleção de qualidade, cookies opcionais e monitoramento de progresso.
    """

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

            info_text = f"Baixando{stream_tag}: {percent:.1f}%"
            if details:
                info_text += f" ({', '.join(details)})"

            self.progress_callback(percent, info_text)

        elif status == "finished":
            ext = d.get("info_dict", {}).get("ext", "").strip()
            stream_tag = f" [{ext.upper()}]" if ext else ""
            self.progress_callback(100.0, f"Download{stream_tag} finalizado! Processando...")

    def _get_options(self, quality: str, cookiefile: Optional[str] = None) -> Dict[str, Any]:
        """Gera o dicionário de opções para o YoutubeDL."""
        outtmpl = os.path.join(self.output_dir, "%(title).120s [%(id)s].%(ext)s")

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

        if quality == "audio":
            ydl_opts["format"] = "bestaudio/best"
            if ffmpeg_bin:
                ydl_opts["postprocessors"] = [{
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "192",
                }]
        else:
            if quality == "720p":
                ydl_opts["format"] = "bestvideo[height<=720]+bestaudio/best[height<=720]/best"
            else:  # "best"
                ydl_opts["format"] = "bestvideo+bestaudio/best"
            if ffmpeg_bin:
                ydl_opts["merge_output_format"] = "mp4"

        if cookiefile:
            ydl_opts["cookiefile"] = cookiefile

        return ydl_opts

    def download(
        self, url: str, quality: str = "best", cookies_netscape: Optional[str] = None
    ) -> Dict[str, str]:
        """
        Executa o download do vídeo a partir da URL.
        Retorna {"path", "title", "filename"} do arquivo final pós-processado.
        """
        if self.progress_callback:
            if quality == "audio" and not get_ffmpeg_path():
                self.progress_callback(0.0, "Aviso: FFmpeg não encontrado. O áudio será salvo em formato nativo.")
            else:
                self.progress_callback(0.0, "Iniciando conexão e obtendo informações...")

        cookiefile = None
        if cookies_netscape:
            # mkstemp cria o arquivo com permissão 0600; fica fora do diretório do job para nunca ser servido
            fd, cookiefile = tempfile.mkstemp(prefix="escopetaload-cookies-", suffix=".txt")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(cookies_netscape)

        try:
            with yt_dlp.YoutubeDL(self._get_options(quality, cookiefile)) as ydl:
                info = ydl.extract_info(url, download=True)
        finally:
            if cookiefile:
                os.remove(cookiefile)

        downloads = (info or {}).get("requested_downloads") or []
        path = downloads[0].get("filepath") if downloads else None
        if not path or not os.path.isfile(path):
            raise RuntimeError("Arquivo final não encontrado após o download.")

        return {
            "path": path,
            "title": info.get("title") or "Vídeo",
            "filename": os.path.basename(path),
        }
