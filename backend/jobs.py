"""
Gerenciador simples em memória de jobs de download: fila com paralelismo limitado, cancelamento real e limpeza por TTL.
"""

import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import yt_dlp

from downloader import VideoDownloader

TTL_SECONDS = 15 * 60
TERMINAL = ("completed", "error", "cancelled")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")
MIN_PARALLEL, MAX_PARALLEL = 1, 5


class Cancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    dir: str
    created: float = field(default_factory=time.time)
    status: str = "queued"
    percent: float = 0.0
    message: str = "Na fila..."
    title: Optional[str] = None
    filename: Optional[str] = None
    channel: Optional[str] = None
    error: Optional[str] = None
    path: Optional[str] = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    # FFmpeg e outros subprocessos que o yt-dlp abriu para este job (e só para ele)
    procs: List[subprocess.Popen] = field(default_factory=list)

    @property
    def cancelled(self) -> bool:
        return self.cancel_event.is_set()

    def event(self) -> Dict[str, Any]:
        event: Dict[str, Any] = {"status": self.status, "percent": round(self.percent, 1), "message": self.message}
        for key in ("title", "filename", "channel", "error"):
            if getattr(self, key):
                event[key] = getattr(self, key)
        return event


def _env_parallel() -> int:
    try:
        value = int(os.environ.get("ESCOPETALOAD_MAX_PARALLEL", "2"))
    except ValueError:
        value = 2
    return min(MAX_PARALLEL, max(MIN_PARALLEL, value))


# shortcut: estado só em memória de um processo, perdido ao reiniciar; trocar por Redis se houver vários workers
jobs: Dict[str, Job] = {}
max_parallel = _env_parallel()
active_downloads = 0
# Protege a fila (active_downloads/max_parallel) e as transições de status entre a thread do job e o cancelamento
_slots = threading.Condition()
_local = threading.local()  # job da thread atual, para atribuir a ele os subprocessos que o yt-dlp abrir

_popen_init = yt_dlp.utils.Popen.__init__


def _tracked_popen_init(self: subprocess.Popen, *args: Any, **kwargs: Any) -> None:
    _popen_init(self, *args, **kwargs)
    job = getattr(_local, "job", None)
    if job:
        job.procs.append(self)
        if job.cancelled:
            _kill(job)  # nasceu depois do cancelamento (ex.: merge do pós-processamento)


# shortcut: troca o __init__ do Popen do yt-dlp (FFmpegFD e pós-processadores usam essa classe); se o yt-dlp
# passar a abrir o FFmpeg por outro caminho, trocar por um hook oficial de subprocesso
yt_dlp.utils.Popen.__init__ = _tracked_popen_init


def _kill(job: Job) -> None:
    for proc in list(job.procs):
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


def set_max_parallel(value: int) -> None:
    global max_parallel
    with _slots:
        max_parallel = min(MAX_PARALLEL, max(MIN_PARALLEL, value))
        _slots.notify_all()  # mais vagas: quem está na fila começa já


def create(
    url: str,
    quality: str,
    cookies_netscape: Optional[str] = None,
    start_time: Optional[float] = None,
    end_time: Optional[float] = None,
    headers: Optional[Dict[str, str]] = None,
    direct_media: bool = False,
    options: Optional[Dict[str, Any]] = None,
) -> Job:
    job = Job(id=uuid.uuid4().hex, dir=tempfile.mkdtemp(prefix="escopetaload-"))
    jobs[job.id] = job
    args = (job, url, quality, cookies_netscape, start_time, end_time, headers, direct_media, options or {})
    threading.Thread(target=_run, args=args, daemon=True).start()
    return job


def _run(
    job: Job,
    url: str,
    quality: str,
    cookies_netscape: Optional[str],
    start_time: Optional[float],
    end_time: Optional[float],
    headers: Optional[Dict[str, str]],
    direct_media: bool,
    options: Dict[str, Any],
) -> None:
    global active_downloads
    with _slots:
        while not job.cancelled and active_downloads >= max_parallel:
            _slots.wait()
        if job.cancelled:  # cancelado na fila: nem chega a chamar o yt-dlp
            shutil.rmtree(job.dir, ignore_errors=True)
            return
        active_downloads += 1

    def on_progress(percent: float, text: str) -> None:
        with _slots:
            if job.cancelled:
                raise Cancelled("Download cancelado.")
            job.percent, job.message = percent, text
            job.status = "processing" if percent >= 100 else "downloading"

    _local.job = job
    try:
        result = VideoDownloader(job.dir, on_progress).download(
            url, quality, cookies_netscape, start_time, end_time, headers, direct_media, **options
        )
        with _slots:
            if not job.cancelled:
                job.path, job.title, job.filename = result["path"], result["title"], result["filename"]
                job.channel = result.get("channel")
                job.percent, job.message = 100.0, f"Concluído: {job.title}"
                job.status = "completed"
    except Exception as exc:
        with _slots:
            if not job.cancelled:  # FFmpeg morto pelo cancelamento também cai aqui: não é erro
                job.error = ANSI_RE.sub("", str(exc)).strip() or "Erro desconhecido."
                job.message = "Erro no download"
                job.status = "error"
    finally:
        _local.job = None
        with _slots:
            active_downloads -= 1
            _slots.notify_all()
        # discard() só apaga o diretório de jobs já terminados; os cancelados são limpos aqui, com o FFmpeg já morto
        if job.cancelled:
            shutil.rmtree(job.dir, ignore_errors=True)


def cancel(job: Job) -> bool:
    """Cancela um job na fila ou baixando e encerra só os subprocessos dele; False se já tinha terminado."""
    with _slots:
        if job.status in TERMINAL:
            return False
        job.cancel_event.set()
        job.status, job.message = "cancelled", "Cancelado"
        _slots.notify_all()  # job na fila acorda e sai
    _kill(job)
    return True


def discard(job_id: str) -> bool:
    """Remove o job e apaga seus temporários (cancelando-o antes, se ainda estiver ativo)."""
    job = jobs.pop(job_id, None)
    if not job:
        return False
    cancel(job)
    if not job.cancelled:
        shutil.rmtree(job.dir, ignore_errors=True)
    return True


def purge_expired(now: Optional[float] = None) -> None:
    now = time.time() if now is None else now
    for job_id, job in list(jobs.items()):
        if now - job.created > TTL_SECONDS:
            discard(job_id)
