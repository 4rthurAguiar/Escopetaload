"""
API HTTP do EscopetaLoad: cria jobs de download, transmite progresso via SSE e entrega o arquivo.
"""

import asyncio
import json
import math
import re
import time
from contextlib import asynccontextmanager
from typing import Literal, Optional

import yt_dlp
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

import jobs
from downloader import get_ffmpeg_path
from validators import is_valid_url

ALLOWED_ORIGIN_REGEX = r"^(chrome-extension|moz-extension)://[^/]+$|^http://(localhost|127\.0\.0\.1)(:\d+)?$"
POLL_SECONDS = 0.3
# Reenvia o estado mesmo sem mudança para manter vivo o service worker MV3 (encerrado após ~30s ocioso)
HEARTBEAT_SECONDS = 10.0
SWEEP_SECONDS = 60.0


@asynccontextmanager
async def lifespan(_app: FastAPI):
    async def sweep() -> None:
        while True:
            await asyncio.sleep(SWEEP_SECONDS)
            jobs.purge_expired()

    task = asyncio.create_task(sweep())
    yield
    task.cancel()


app = FastAPI(title="EscopetaLoad", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type"],
)


router = APIRouter(prefix="/api/downloads")


class DownloadRequest(BaseModel):
    url: str = Field(max_length=2048)
    quality: Literal["best", "720p", "audio"] = "best"
    cookies_netscape: Optional[str] = Field(None, max_length=1_000_000)
    # Trecho em segundos; ambos None = download completo
    start_time: Optional[float] = None
    end_time: Optional[float] = None


def get_job(job_id: str) -> jobs.Job:
    job = jobs.jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job não encontrado.")
    return job


@app.get("/api/health")
def health():
    # "clip" anuncia suporte a start_time/end_time: backends antigos ignorariam os campos e baixariam tudo
    return {
        "status": "ok",
        "ffmpeg": bool(get_ffmpeg_path()),
        "clip": True,
        "yt_dlp_version": yt_dlp.version.__version__,
    }


@router.post("", status_code=202)
def create_download(req: DownloadRequest):
    url = req.url.strip()
    if not is_valid_url(url):
        raise HTTPException(400, "URL inválida! Insira um link válido do YouTube ou Instagram.")
    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = "https://" + url
    start, end = req.start_time, req.end_time
    if any(t is not None and (not math.isfinite(t) or t < 0) for t in (start, end)):
        raise HTTPException(400, "Tempo inválido: use segundos não negativos.")
    if end is not None and end <= 0:
        raise HTTPException(400, "O tempo final deve ser maior que zero.")
    if start is not None and end is not None and end <= start:
        raise HTTPException(400, "O tempo final deve ser maior que o tempo inicial.")
    if (start is not None or end is not None) and not get_ffmpeg_path():
        raise HTTPException(400, "Recorte de trecho requer FFmpeg instalado.")
    return {"job_id": jobs.create(url, req.quality, req.cookies_netscape, start, end).id}


@router.get("/{job_id}/events")
async def download_events(job_id: str):
    job = get_job(job_id)

    async def stream():
        last, last_sent = None, 0.0
        while True:
            event = job.event()
            if event != last or time.monotonic() - last_sent >= HEARTBEAT_SECONDS:
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                last, last_sent = event, time.monotonic()
            if event["status"] in jobs.TERMINAL:
                return
            await asyncio.sleep(POLL_SECONDS)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@router.get("/{job_id}/file")
def download_file(job_id: str):
    job = get_job(job_id)
    if job.status != "completed":
        raise HTTPException(409, "Download ainda não concluído.")
    return FileResponse(job.path, filename=job.filename, background=BackgroundTask(jobs.discard, job_id))


@router.delete("/{job_id}", status_code=204)
def delete_download(job_id: str):
    if not jobs.discard(job_id):
        raise HTTPException(404, "Job não encontrado.")
    return Response(status_code=204)


app.include_router(router)


if __name__ == "__main__":
    import os
    import sys

    import uvicorn

    # Sob pythonw.exe não há console: scripts/start_backend.ps1 manda os logs (e tracebacks) para um arquivo
    log_file = os.environ.get("ESCOPETALOAD_LOG")
    if log_file:
        sys.stdout = sys.stderr = open(log_file, "a", buffering=1, encoding="utf-8")

    # Só loopback: o backend é de uso pessoal e não tem autenticação
    uvicorn.run(app, host="127.0.0.1", port=8765, access_log=False)
