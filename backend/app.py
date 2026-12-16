"""
API HTTP do EscopetaLoad: cria jobs de download, transmite progresso via SSE e entrega o arquivo.
"""

import asyncio
import hashlib
import json
import math
import re
import time
from contextlib import asynccontextmanager
from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple

import yt_dlp
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

import jobs
from downloader import get_ffmpeg_path, probe
from validators import is_valid_url, safe_headers

ALLOWED_ORIGIN_REGEX = r"^(chrome-extension|moz-extension)://[^/]+$|^http://(localhost|127\.0\.0\.1)(:\d+)?$"
POLL_SECONDS = 0.3
# Reenvia o estado mesmo sem mudança para manter vivo o service worker MV3 (encerrado após ~30s ocioso)
HEARTBEAT_SECONDS = 10.0
SWEEP_SECONDS = 60.0
PROBE_CACHE_SECONDS = 60.0
INVALID_URL = "URL inválida ou não permitida! Use um link http(s) de um site público."


@asynccontextmanager
async def lifespan(_app: FastAPI):
    async def sweep() -> None:
        while True:
            await asyncio.sleep(SWEEP_SECONDS)
            jobs.purge_expired()
            purge_probe_cache()

    task = asyncio.create_task(sweep())
    yield
    task.cancel()


app = FastAPI(title="EscopetaLoad", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type"],
)


router = APIRouter(prefix="/api/downloads")


# URLs assinadas de CDN (CloudFront, Akamai...) passam fácil de 2048 caracteres
MAX_URL_LENGTH = 8192
# Código de idioma (pt, en, pt-BR): sem os regex/vírgulas que o yt-dlp aceitaria em subtitleslangs
Lang = Annotated[str, Field(pattern=r"^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$")]
# Campos repassados como estão ao VideoDownloader._get_options
DOWNLOAD_OPTIONS = {"container", "audio_langs", "prefer_original_audio", "subtitles", "subtitle_langs", "throttle_rate"}


class DownloadRequest(BaseModel):
    url: str = Field(max_length=MAX_URL_LENGTH)
    # "best", "1080p", "720p", "480p", "audio" ou um format_id do /api/probe: só caracteres de id, nunca
    # operadores do seletor do yt-dlp (+ / [ ] ( ) , * ? etc.)
    quality: str = Field("best", pattern=r"^[a-zA-Z0-9_.-]{1,64}$")
    container: Literal["mp4", "mkv"] = "mp4"
    audio_langs: Optional[List[Lang]] = Field(None, max_length=10)
    prefer_original_audio: bool = False
    subtitles: bool = False
    subtitle_langs: Optional[List[Lang]] = Field(None, max_length=10)
    # bytes/s (ratelimit do yt-dlp)
    throttle_rate: Optional[int] = Field(None, ge=10_000, le=1_000_000_000)
    cookies_netscape: Optional[str] = Field(None, max_length=1_000_000)
    # Trecho em segundos; ambos None = download completo
    start_time: Optional[float] = None
    end_time: Optional[float] = None
    # Referer/Origin/User-Agent capturados pelo sniffer da extensão
    headers: Optional[Dict[str, str]] = None
    # URL de stream (.m3u8/.mpd/.mp4...) do sniffer, não de página: só o extrator genérico do yt-dlp
    direct_media: bool = False


class SettingsRequest(BaseModel):
    max_parallel_downloads: int = Field(ge=jobs.MIN_PARALLEL, le=jobs.MAX_PARALLEL)


class ProbeRequest(BaseModel):
    url: str = Field(max_length=MAX_URL_LENGTH)
    cookies_netscape: Optional[str] = Field(None, max_length=1_000_000)
    headers: Optional[Dict[str, str]] = None
    direct_media: bool = False


# Chave inclui cookies (só o hash) e headers: logado o resultado muda; valor = (expira_em, resultado)
probe_cache: Dict[Tuple[Any, ...], Tuple[float, Dict[str, Any]]] = {}


def purge_probe_cache(now: Optional[float] = None) -> None:
    now = time.monotonic() if now is None else now
    # Rotas síncronas rodam em threads: list() copia de uma vez e pop() tolera outra thread ter removido
    for key, (expires, _) in list(probe_cache.items()):
        if expires <= now:
            probe_cache.pop(key, None)


def clean_request(url: str, headers: Optional[Dict[str, str]]) -> Tuple[str, Optional[Dict[str, str]]]:
    """Valida URL (com proteção contra SSRF) e headers; devolve a URL com scheme e os headers normalizados."""
    url = url.strip()
    if not is_valid_url(url):
        raise HTTPException(400, INVALID_URL)
    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = "https://" + url
    try:
        return url, safe_headers(headers)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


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
        # "probe" anuncia POST /api/probe, headers do sniffer e URLs de qualquer site público
        "probe": True,
        "yt_dlp_version": yt_dlp.version.__version__,
        "max_parallel_downloads": jobs.max_parallel,
    }


@app.put("/api/settings")
def update_settings(req: SettingsRequest):
    jobs.set_max_parallel(req.max_parallel_downloads)
    return {"max_parallel_downloads": jobs.max_parallel}


@router.get("")
def list_downloads():
    # list() copia de uma vez: as threads dos jobs podem mexer no dicionário enquanto isso
    recent = sorted(list(jobs.jobs.values()), key=lambda job: job.created, reverse=True)
    return [{"job_id": job.id, "created": job.created, **job.event()} for job in recent]


@router.post("", status_code=202)
def create_download(req: DownloadRequest):
    url, headers = clean_request(req.url, req.headers)
    start, end = req.start_time, req.end_time
    if any(t is not None and (not math.isfinite(t) or t < 0) for t in (start, end)):
        raise HTTPException(400, "Tempo inválido: use segundos não negativos.")
    if end is not None and end <= 0:
        raise HTTPException(400, "O tempo final deve ser maior que zero.")
    if start is not None and end is not None and end <= start:
        raise HTTPException(400, "O tempo final deve ser maior que o tempo inicial.")
    if (start is not None or end is not None) and not get_ffmpeg_path():
        raise HTTPException(400, "Recorte de trecho requer FFmpeg instalado.")
    options = req.model_dump(include=DOWNLOAD_OPTIONS)
    return {"job_id": jobs.create(url, req.quality, req.cookies_netscape, start, end, headers, req.direct_media, options).id}


@app.post("/api/probe")
def probe_media(req: ProbeRequest):
    url, headers = clean_request(req.url, req.headers)
    cookies = req.cookies_netscape
    key = (url, hashlib.sha256(cookies.encode("utf-8")).digest() if cookies else None, tuple(sorted((headers or {}).items())), req.direct_media)
    now = time.monotonic()
    purge_probe_cache(now)
    if key in probe_cache:
        return probe_cache[key][1]
    try:
        result = probe(url, req.cookies_netscape, headers, req.direct_media)
    except Exception as exc:
        raise HTTPException(422, jobs.ANSI_RE.sub("", str(exc)).strip() or "Não foi possível analisar a URL.")
    # Resultado vazio não fica em cache: "Recarregar detecção" precisa poder tentar de novo na hora
    if result["formats"] or result["has_drm"]:
        probe_cache[key] = (now + PROBE_CACHE_SECONDS, result)
    return result


@router.get("/events")
async def all_download_events():
    """SSE único com o estado de todos os jobs: o Chrome só abre 6 conexões HTTP/1.1 por origem, um SSE por
    download travaria Cancelar, novos downloads e o probe. Fecha quando tudo terminou (lista vazia inclusive)."""

    async def stream():
        last, last_sent = None, 0.0
        while True:
            snapshot = {job.id: job.event() for job in list(jobs.jobs.values())}
            if snapshot != last or time.monotonic() - last_sent >= HEARTBEAT_SECONDS:
                yield f"data: {json.dumps({'jobs': snapshot}, ensure_ascii=False)}\n\n"
                last, last_sent = snapshot, time.monotonic()
            if all(event["status"] in jobs.TERMINAL for event in snapshot.values()):
                return
            await asyncio.sleep(POLL_SECONDS)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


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
    # Ativo ou na fila: cancela e fica na lista como "cancelled" para o SSE e o GET /api/downloads mostrarem o fim.
    # Já terminado: descarta e limpa
    if not jobs.cancel(get_job(job_id)):
        jobs.discard(job_id)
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
