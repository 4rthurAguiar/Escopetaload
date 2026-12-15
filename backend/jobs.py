"""
Gerenciador simples em memória de jobs de download, com limpeza por TTL.
"""

import re
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, Optional

from downloader import VideoDownloader

TTL_SECONDS = 15 * 60
TERMINAL = ("completed", "error")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[a-zA-Z]")


class Cancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    dir: str
    created: float = field(default_factory=time.monotonic)
    status: str = "queued"
    percent: float = 0.0
    message: str = "Na fila..."
    title: Optional[str] = None
    filename: Optional[str] = None
    error: Optional[str] = None
    path: Optional[str] = None
    cancelled: bool = False

    def event(self) -> Dict[str, Any]:
        event: Dict[str, Any] = {"status": self.status, "percent": round(self.percent, 1), "message": self.message}
        for key in ("title", "filename", "error"):
            if getattr(self, key):
                event[key] = getattr(self, key)
        return event


# shortcut: estado só em memória de um processo, perdido ao reiniciar; trocar por Redis se houver vários workers
jobs: Dict[str, Job] = {}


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
    def on_progress(percent: float, text: str) -> None:
        if job.cancelled:
            raise Cancelled("Download cancelado.")
        job.percent, job.message = percent, text
        job.status = "processing" if percent >= 100 else "downloading"

    try:
        result = VideoDownloader(job.dir, on_progress).download(
            url, quality, cookies_netscape, start_time, end_time, headers, direct_media, **options
        )
        job.path, job.title, job.filename = result["path"], result["title"], result["filename"]
        job.percent, job.message = 100.0, f"Concluído: {job.title}"
        job.status = "completed"
    except Exception as exc:
        job.error = ANSI_RE.sub("", str(exc)).strip() or "Erro desconhecido."
        job.message = "Erro no download"
        job.status = "error"
    finally:
        # discard() só apaga o diretório de jobs já terminados; os em andamento são limpos aqui
        if job.cancelled:
            shutil.rmtree(job.dir, ignore_errors=True)


def discard(job_id: str) -> bool:
    """Remove o job e apaga seus temporários (ou agenda, se ainda estiver baixando)."""
    job = jobs.pop(job_id, None)
    if not job:
        return False
    job.cancelled = True
    if job.status in TERMINAL:
        shutil.rmtree(job.dir, ignore_errors=True)
    return True


def purge_expired(now: Optional[float] = None) -> None:
    now = time.monotonic() if now is None else now
    for job_id, job in list(jobs.items()):
        if now - job.created > TTL_SECONDS:
            discard(job_id)
