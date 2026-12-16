"""
Testes da API: health, validação, fluxo job + SSE + arquivo + limpeza, cancelamento, TTL, probe e headers.
"""

import json
import os
import sys
import threading
import time
import unittest
from unittest.mock import patch

import yt_dlp
from fastapi.testclient import TestClient

import app as app_module
import jobs

VALID_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def fake_download(self, url, quality="best", cookies_netscape=None, start_time=None, end_time=None, headers=None,
                  direct_media=False, **options):
    """Substitui o yt-dlp: reporta progresso e grava um arquivo no diretório do job."""
    self.progress_callback(50.0, "Baixando [MP4]: 50.0%")
    path = os.path.join(self.output_dir, "Teste [dQw4w9WgXcQ].mp4")
    with open(path, "wb") as f:
        f.write(b"video-bytes")
    return {"path": path, "title": "Teste", "filename": os.path.basename(path), "channel": "Canal Teste"}


def wait_until(condition, timeout=5.0):
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "condição não atingida a tempo"
        time.sleep(0.01)


def read_events(client, job_id):
    with client.stream("GET", f"/api/downloads/{job_id}/events") as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        return [json.loads(line[len("data: "):]) for line in resp.iter_lines() if line.startswith("data: ")]


@patch.object(app_module, "POLL_SECONDS", 0.01)
class TestApi(unittest.TestCase):

    def setUp(self):
        self.client = TestClient(app_module.app)

    def tearDown(self):
        for job_id in list(jobs.jobs):
            jobs.discard(job_id)

    def test_health(self):
        body = self.client.get("/api/health").json()
        self.assertEqual(body["status"], "ok")
        self.assertIsInstance(body["ffmpeg"], bool)
        self.assertIs(body["clip"], True)
        self.assertIs(body["probe"], True)
        self.assertTrue(body["yt_dlp_version"])
        self.assertEqual(body["max_parallel_downloads"], jobs.max_parallel)

    def test_rejects_invalid_url_and_quality(self):
        for url in ("http://127.0.0.1:8765/api/health", "file:///etc/passwd", "texto aleatorio"):
            self.assertEqual(self.client.post("/api/downloads", json={"url": url}).status_code, 400, url)
        # format_id só com caracteres de id: operadores do seletor do yt-dlp não passam
        for quality in ("4k!", "best+worst", "bv*", "18/22", "b[height<=1080]", "(18)", "a,b", "", "x" * 65, "18\n"):
            resp = self.client.post("/api/downloads", json={"url": VALID_URL, "quality": quality})
            self.assertEqual(resp.status_code, 422, quality)

    def test_quality_presets_and_format_id_reach_the_job(self):
        seen = []
        with patch.object(jobs, "create", lambda *a: seen.append(a) or jobs.Job(id="x", dir="")):
            for quality in ("best", "1080p", "720p", "480p", "audio", "hls-1080p", "137", "dash_video.v1"):
                resp = self.client.post("/api/downloads", json={"url": VALID_URL, "quality": quality})
                self.assertEqual(resp.status_code, 202, quality)
        self.assertEqual([a[1] for a in seen], ["best", "1080p", "720p", "480p", "audio", "hls-1080p", "137", "dash_video.v1"])

    def test_phase2_options_are_validated_and_forwarded(self):
        seen = []
        defaults = {"container": "mp4", "audio_langs": None, "prefer_original_audio": False, "subtitles": False,
                    "subtitle_langs": None, "throttle_rate": None}
        options = {"container": "mkv", "audio_langs": ["pt", "en", "pt-BR"], "prefer_original_audio": True,
                   "subtitles": True, "subtitle_langs": ["pt", "en-US"], "throttle_rate": 2_000_000}
        with patch.object(jobs, "create", lambda *a: seen.append(a) or jobs.Job(id="x", dir="")):
            self.assertEqual(self.client.post("/api/downloads", json={"url": VALID_URL}).status_code, 202)
            self.assertEqual(self.client.post("/api/downloads", json={"url": VALID_URL, **options}).status_code, 202)
            for bad in ({"container": "avi"}, {"audio_langs": ["pt.*"]}, {"audio_langs": ["pt,en"]},
                        {"audio_langs": ["p"]}, {"subtitle_langs": ["pt-"]}, {"audio_langs": ["en"] * 11},
                        {"subtitle_langs": ["en"] * 11}, {"subtitle_langs": ["en|pt"]}, {"throttle_rate": 9_999},
                        {"throttle_rate": 1_000_000_001}):
                self.assertEqual(self.client.post("/api/downloads", json={"url": VALID_URL, **bad}).status_code, 422, bad)
        self.assertEqual([a[7] for a in seen], [defaults, options])

    @patch.object(app_module, "get_ffmpeg_path", return_value="/usr/bin/ffmpeg")
    def test_clip_range_validation(self, _):
        def post(**times):
            return self.client.post("/api/downloads", json={"url": VALID_URL, **times})

        for times in ({"start_time": -1}, {"end_time": 0}, {"start_time": 10, "end_time": 10},
                      {"start_time": 10, "end_time": 5}, {"end_time": -3}):
            self.assertEqual(post(**times).status_code, 400, times)
        self.assertEqual(post(start_time=10, end_time=5).json()["detail"],
                         "O tempo final deve ser maior que o tempo inicial.")

        seen = []
        with patch.object(jobs, "create", lambda *a: seen.append(a) or jobs.Job(id="x", dir="")):
            for times in ({"start_time": 5, "end_time": 12.5}, {"start_time": 5}, {"end_time": 12}, {}):
                self.assertEqual(post(**times).status_code, 202, times)
        self.assertEqual([a[3:5] for a in seen], [(5, 12.5), (5, None), (None, 12), (None, None)])

    def test_clip_rejects_nan_and_infinity(self):
        # O JSON do Python aceita NaN/Infinity e o pydantic deixa passar: a API precisa barrar
        for raw in ('{"url": "%s", "start_time": NaN}', '{"url": "%s", "end_time": Infinity}'):
            resp = self.client.post("/api/downloads", content=raw % VALID_URL, headers={"Content-Type": "application/json"})
            self.assertEqual(resp.status_code, 400, raw)

    @patch.object(app_module, "get_ffmpeg_path", return_value=None)
    def test_clip_requires_ffmpeg(self, _):
        resp = self.client.post("/api/downloads", json={"url": VALID_URL, "start_time": 5, "end_time": 12})
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json()["detail"], "Recorte de trecho requer FFmpeg instalado.")

    @patch.object(jobs.VideoDownloader, "download", fake_download)
    def test_full_flow_job_sse_file_cleanup(self):
        resp = self.client.post("/api/downloads", json={"url": VALID_URL, "quality": "720p"})
        self.assertEqual(resp.status_code, 202)
        job_id = resp.json()["job_id"]
        job_dir = jobs.jobs[job_id].dir

        events = read_events(self.client, job_id)
        self.assertEqual(events[-1]["status"], "completed")
        self.assertEqual(events[-1]["filename"], "Teste [dQw4w9WgXcQ].mp4")
        self.assertEqual(events[-1]["channel"], "Canal Teste")
        self.assertEqual(events[-1]["percent"], 100.0)

        file_resp = self.client.get(f"/api/downloads/{job_id}/file")
        self.assertEqual(file_resp.status_code, 200)
        self.assertEqual(file_resp.content, b"video-bytes")
        self.assertIn("attachment", file_resp.headers["content-disposition"])

        self.assertFalse(os.path.exists(job_dir))
        self.assertEqual(self.client.get(f"/api/downloads/{job_id}/file").status_code, 404)

    @patch.object(jobs.VideoDownloader, "download", side_effect=Exception("\x1b[0;31mERROR:\x1b[0m Video unavailable"))
    def test_error_event_is_clean(self, _):
        job_id = self.client.post("/api/downloads", json={"url": VALID_URL}).json()["job_id"]
        last = read_events(self.client, job_id)[-1]
        self.assertEqual(last["status"], "error")
        self.assertEqual(last["error"], "ERROR: Video unavailable")
        self.assertEqual(self.client.get(f"/api/downloads/{job_id}/file").status_code, 409)

    def test_delete_cancels_running_job_and_cleans_dir(self):
        started, release = threading.Event(), threading.Event()

        def slow_download(self, url, quality="best", cookies_netscape=None, start_time=None, end_time=None, headers=None,
                          direct_media=False, **options):
            started.set()
            release.wait(5)
            self.progress_callback(10.0, "Baixando")  # dispara Cancelled
            return {}

        with patch.object(jobs.VideoDownloader, "download", slow_download):
            job_id = self.client.post("/api/downloads", json={"url": VALID_URL}).json()["job_id"]
            job = jobs.jobs[job_id]
            started.wait(5)
            self.assertEqual(self.client.delete(f"/api/downloads/{job_id}").status_code, 204)
            # Cancelado continua listado e o SSE fecha com o evento terminal, sem erro falso
            self.assertEqual(read_events(self.client, job_id)[-1], {"status": "cancelled", "percent": 0.0, "message": "Cancelado"})
            release.set()
            wait_until(lambda: not os.path.exists(job.dir))

        self.assertEqual((job.status, job.error), ("cancelled", None))
        self.assertEqual(self.client.delete(f"/api/downloads/{job_id}").status_code, 204)  # terminal: descarta
        self.assertNotIn(job_id, jobs.jobs)
        self.assertEqual(self.client.delete(f"/api/downloads/{job_id}").status_code, 404)

    @patch.object(jobs.VideoDownloader, "download", fake_download)
    def test_ttl_purges_old_jobs(self):
        job_id = self.client.post("/api/downloads", json={"url": VALID_URL}).json()["job_id"]
        job = jobs.jobs[job_id]
        read_events(self.client, job_id)

        jobs.purge_expired(now=job.created + jobs.TTL_SECONDS - 1)
        self.assertIn(job_id, jobs.jobs)
        jobs.purge_expired(now=job.created + jobs.TTL_SECONDS + 1)
        self.assertNotIn(job_id, jobs.jobs)
        self.assertFalse(os.path.exists(job.dir))

    def test_long_signed_urls(self):
        with patch.object(jobs, "create", lambda *a: jobs.Job(id="x", dir="")):
            long_url = VALID_URL + "&sig=" + "a" * (8192 - len(VALID_URL) - 5)
            self.assertEqual(len(long_url), 8192)
            self.assertEqual(self.client.post("/api/downloads", json={"url": long_url}).status_code, 202)
            self.assertEqual(self.client.post("/api/downloads", json={"url": long_url + "a"}).status_code, 422)
            self.assertEqual(self.client.post("/api/probe", json={"url": long_url + "a"}).status_code, 422)

    def test_download_headers_are_whitelisted_and_forwarded(self):
        seen = []
        with patch.object(jobs, "create", lambda *a: seen.append(a) or jobs.Job(id="x", dir="")):
            ok = self.client.post("/api/downloads", json={
                "url": VALID_URL, "headers": {"referer": "https://site.com/", "User-Agent": "Mozilla/5.0"}})
            self.assertEqual(ok.status_code, 202)
            for headers in ({"Cookie": "a=b"}, {"Referer": "https://a\r\nX-Evil: 1"}):
                self.assertEqual(self.client.post("/api/downloads", json={"url": VALID_URL, "headers": headers}).status_code,
                                 400, headers)
            self.assertEqual(self.client.post("/api/downloads", json={"url": VALID_URL}).status_code, 202)
        self.assertEqual([a[5] for a in seen], [{"Referer": "https://site.com/", "User-Agent": "Mozilla/5.0"}, None])
        self.assertEqual([a[6] for a in seen], [False, False])

    def test_direct_media_reaches_job_and_probe(self):
        app_module.probe_cache.clear()
        seen = []
        stream = "https://www.udemy.com/assets/12345/files/playlist.m3u8?token=x"
        with patch.object(jobs, "create", lambda *a: seen.append(a) or jobs.Job(id="x", dir="")), \
                patch("validators.is_public_host", return_value=True):
            self.client.post("/api/downloads", json={"url": stream, "direct_media": True})
            self.assertEqual(seen[0][6], True)
            with patch.object(app_module, "probe", return_value={"has_drm": False, "formats": [{"format_id": "hls"}]}) as probe:
                self.client.post("/api/probe", json={"url": stream})
                self.client.post("/api/probe", json={"url": stream, "direct_media": True})
                self.client.post("/api/probe", json={"url": stream, "direct_media": True})
                # cache separa página x stream direto: 2 análises para 3 chamadas
                self.assertEqual([c.args[3] for c in probe.call_args_list], [False, True])
        app_module.probe_cache.clear()

    @patch.object(jobs.VideoDownloader, "download", autospec=True)
    def test_headers_reach_the_downloader(self, download):
        download.side_effect = lambda self, *a, **kw: fake_download(self, *a, **kw)
        job_id = self.client.post("/api/downloads", json={"url": VALID_URL, "headers": {"Origin": "https://site.com"}}).json()["job_id"]
        self.assertEqual(read_events(self.client, job_id)[-1]["status"], "completed")
        self.assertEqual(download.call_args.args[-2:], ({"Origin": "https://site.com"}, False))

    def test_probe_returns_metadata_and_caches(self):
        app_module.probe_cache.clear()
        result = {"title": "Teste", "has_drm": False, "formats": [{"format_id": "mp4"}]}
        with patch.object(app_module, "probe", return_value=result) as probe:
            first = self.client.post("/api/probe", json={"url": VALID_URL})
            second = self.client.post("/api/probe", json={"url": VALID_URL})
            self.assertEqual((first.status_code, first.json()), (200, result))
            self.assertEqual(second.json(), result)
            self.assertEqual(probe.call_count, 1)
            # headers/cookies diferentes não reaproveitam o cache
            self.client.post("/api/probe", json={"url": VALID_URL, "headers": {"Referer": "https://site.com/"}})
            self.assertEqual(probe.call_args.args, (VALID_URL, None, {"Referer": "https://site.com/"}, False))
            self.assertEqual(probe.call_count, 2)
            # expirado: consulta de novo
            with patch.object(app_module.time, "monotonic", return_value=app_module.time.monotonic() + 61):
                self.client.post("/api/probe", json={"url": VALID_URL})
            self.assertEqual(probe.call_count, 3)
        app_module.probe_cache.clear()

    def test_probe_cache_hashes_cookies_and_skips_empty(self):
        app_module.probe_cache.clear()
        empty = {"title": None, "has_drm": False, "formats": []}
        with patch.object(app_module, "probe", return_value=empty) as probe:
            self.client.post("/api/probe", json={"url": VALID_URL})
            self.client.post("/api/probe", json={"url": VALID_URL})
            self.assertEqual(probe.call_count, 2)  # vazio não entra no cache
            self.assertEqual(app_module.probe_cache, {})
        drm = {"title": "Filme", "has_drm": True, "formats": []}
        with patch.object(app_module, "probe", return_value=drm):
            self.client.post("/api/probe", json={"url": VALID_URL, "cookies_netscape": "SEGREDO-DO-COOKIE"})
        [key] = app_module.probe_cache
        self.assertNotIn("SEGREDO-DO-COOKIE", repr(key))
        self.assertEqual(len(key[1]), 32)  # sha256
        app_module.probe_cache.clear()

    @patch.object(app_module, "SWEEP_SECONDS", 0.01)
    def test_sweep_purges_expired_probe_cache(self):
        app_module.probe_cache.clear()
        with TestClient(app_module.app):  # o with roda o lifespan (e o sweep)
            app_module.probe_cache[("velho",)] = (0.0, {})
            app_module.probe_cache[("novo",)] = (app_module.time.monotonic() + 60, {})
            for _ in range(100):
                if ("velho",) not in app_module.probe_cache:
                    break
                threading.Event().wait(0.02)
            self.assertEqual(list(app_module.probe_cache), [("novo",)])
        app_module.probe_cache.clear()

    def test_probe_validation_and_errors(self):
        app_module.probe_cache.clear()
        with patch.object(app_module, "probe", side_effect=Exception("\x1b[0;31mERROR:\x1b[0m Unsupported URL")) as probe:
            self.assertEqual(self.client.post("/api/probe", json={"url": "http://192.168.0.1/"}).status_code, 400)
            self.assertEqual(self.client.post("/api/probe", json={"url": VALID_URL, "headers": {"Host": "x"}}).status_code, 400)
            probe.assert_not_called()
            resp = self.client.post("/api/probe", json={"url": VALID_URL})
            self.assertEqual((resp.status_code, resp.json()["detail"]), (422, "ERROR: Unsupported URL"))
        self.assertEqual(app_module.probe_cache, {})  # erro não entra no cache

    def test_cors_allows_extensions_only(self):
        def preflight(origin):
            return self.client.options("/api/downloads", headers={
                "Origin": origin, "Access-Control-Request-Method": "POST"})

        self.assertEqual(preflight("chrome-extension://abcdefghijklmnop").status_code, 200)
        self.assertEqual(preflight("http://localhost:5173").status_code, 200)
        self.assertEqual(preflight("https://evil.example").status_code, 400)


if __name__ == "__main__":
    unittest.main()


class Gate:
    """download() falso que segura cada job até ser liberado, para observar a fila."""

    def __init__(self):
        self.running, self.release = [], threading.Event()

    def patch(self):
        def download(downloader, url, *args, **kwargs):
            self.running.append(url)
            self.release.wait(5)
            return fake_download(downloader, url)

        return patch.object(jobs.VideoDownloader, "download", download)


@patch.object(app_module, "POLL_SECONDS", 0.01)
class TestQueue(unittest.TestCase):

    def setUp(self):
        self.client = TestClient(app_module.app)
        self.addCleanup(jobs.set_max_parallel, jobs.max_parallel)

    def tearDown(self):
        for job_id in list(jobs.jobs):
            jobs.discard(job_id)
        wait_until(lambda: jobs.active_downloads == 0)

    def post(self, n):
        return self.client.post("/api/downloads", json={"url": f"{VALID_URL}&n={n}"}).json()["job_id"]

    def test_settings_validates_and_updates_health(self):
        for bad in (0, 6, "x", None):
            self.assertEqual(self.client.put("/api/settings", json={"max_parallel_downloads": bad}).status_code, 422, bad)
        self.assertEqual(self.client.put("/api/settings", json={"max_parallel_downloads": 4}).json(), {"max_parallel_downloads": 4})
        self.assertEqual(self.client.get("/api/health").json()["max_parallel_downloads"], 4)

    def test_env_default_is_clamped(self):
        for raw, expected in (("3", 3), ("9", 5), ("0", 1), ("abc", 2)):
            with patch.dict(os.environ, {"ESCOPETALOAD_MAX_PARALLEL": raw}):
                self.assertEqual(jobs._env_parallel(), expected, raw)

    def test_queue_limits_parallel_and_lists_newest_first(self):
        gate = Gate()
        jobs.set_max_parallel(1)
        with gate.patch():
            first = self.post(1)
            wait_until(lambda: len(gate.running) == 1)
            second = self.post(2)
            time.sleep(0.1)
            self.assertEqual(len(gate.running), 1)  # só uma vaga
            listed = self.client.get("/api/downloads").json()
            self.assertEqual([j["job_id"] for j in listed], [second, first])
            self.assertEqual((listed[0]["status"], listed[0]["message"]), ("queued", "Na fila..."))
            self.assertEqual(set(listed[0]), {"job_id", "created", "status", "percent", "message"})

            jobs.set_max_parallel(2)  # mudar em runtime acorda quem espera vaga
            wait_until(lambda: len(gate.running) == 2)
            gate.release.set()
            wait_until(lambda: all(jobs.jobs[j].status == "completed" for j in (first, second)))
        self.assertEqual(self.client.get("/api/downloads").json()[0]["filename"], "Teste [dQw4w9WgXcQ].mp4")

    def test_cancel_while_queued_never_runs(self):
        gate = Gate()
        jobs.set_max_parallel(1)
        with gate.patch():
            first = self.post(1)
            wait_until(lambda: len(gate.running) == 1)
            queued = self.post(2)
            job = jobs.jobs[queued]
            self.assertEqual(self.client.delete(f"/api/downloads/{queued}").status_code, 204)
            self.assertEqual(read_events(self.client, queued)[-1]["status"], "cancelled")
            wait_until(lambda: not os.path.exists(job.dir))
            gate.release.set()
            wait_until(lambda: jobs.jobs[first].status == "completed")
        self.assertEqual(len(gate.running), 1)  # o cancelado nunca chamou o yt-dlp
        self.assertEqual(job.status, "cancelled")

    def test_cancel_kills_only_that_jobs_ffmpeg(self):
        procs = {}

        def ffmpeg_download(downloader, url, *args, **kwargs):
            # Mesmo caminho do FFmpegFD do yt-dlp: Popen do yt-dlp e espera o processo terminar
            proc = yt_dlp.utils.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
            procs[url] = proc
            if proc.wait() != 0:
                raise RuntimeError(f"ffmpeg exited with code {proc.returncode}")
            return fake_download(downloader, url)

        jobs.set_max_parallel(2)
        with patch.object(jobs.VideoDownloader, "download", ffmpeg_download):
            victim, other = self.post(1), self.post(2)
            wait_until(lambda: len(procs) == 2)
            job = jobs.jobs[victim]
            self.assertEqual(self.client.delete(f"/api/downloads/{victim}").status_code, 204)
            self.assertIsNotNone(procs[f"{VALID_URL}&n=1"].poll())  # FFmpeg do job cancelado morreu
            self.assertIsNone(procs[f"{VALID_URL}&n=2"].poll())  # o do download paralelo segue vivo
            self.assertEqual(read_events(self.client, victim)[-1]["status"], "cancelled")
            wait_until(lambda: not os.path.exists(job.dir))
            self.assertEqual((job.status, job.error), ("cancelled", None))  # FFmpeg morto não vira erro
            self.assertEqual(jobs.jobs[other].status, "queued")
            jobs.cancel(jobs.jobs[other])

    def test_single_stream_for_all_jobs(self):
        gate = Gate()
        jobs.set_max_parallel(2)
        with gate.patch():
            ids = [self.post(n) for n in range(3)]  # 2 baixando + 1 na fila
            wait_until(lambda: len(gate.running) == 2)
            # "events" não é um job_id: a rota da fila não conflita com /{job_id}/events
            self.assertEqual(self.client.get("/api/downloads/events/events").status_code, 404)
            threading.Timer(0.2, gate.release.set).start()
            with self.client.stream("GET", "/api/downloads/events") as resp:
                self.assertTrue(resp.headers["content-type"].startswith("text/event-stream"))
                snapshots = [json.loads(line[6:])["jobs"] for line in resp.iter_lines() if line.startswith("data: ")]
        self.assertEqual(set(snapshots[0]), set(ids))
        self.assertEqual(sorted(e["status"] for e in snapshots[0].values()), ["queued", "queued", "queued"])
        # o stream acaba sozinho depois de mandar o estado terminal de todos
        self.assertEqual({e["status"] for e in snapshots[-1].values()}, {"completed"})
        self.assertEqual(read_events(self.client, ids[0])[-1]["status"], "completed")  # rota por job intacta

    def test_single_stream_closes_right_away_without_active_jobs(self):
        with self.client.stream("GET", "/api/downloads/events") as resp:
            lines = [line for line in resp.iter_lines() if line.startswith("data: ")]
        self.assertEqual(lines, ['data: {"jobs": {}}'])
