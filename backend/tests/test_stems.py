from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from dj_server.app import create_app
from dj_server.cache import MetadataStore, TrackMetadata
from dj_server.config import Settings
from dj_server.stems import STEM_NAMES, StemService


def _make_settings(tmp_path: Path, cpu_threads: int = 2) -> Settings:
    return Settings(
        cache_dir=tmp_path / "cache",
        upload_dir=tmp_path / "uploads",
        music_dirs=[],
        cpu_threads=cpu_threads,
    )


def _wait_for_terminal_status(svc: StemService, track_id: str, timeout: float = 3.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = svc.get_status(track_id)
        if status["status"] in ("ready", "error"):
            return status
        time.sleep(0.02)
    return svc.get_status(track_id)


def test_stem_queue_separates_and_caches_stems(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    store = MetadataStore(settings.cache_dir)
    store.upsert(
        TrackMetadata(
            id="t1",
            title="S",
            file_path=str(sample_wav),
            duration=2.0,
            bpm=120.0,
            peaks=[],
            hot_cues=[],
            stems_status="not_split",
        )
    )

    calls = 0

    def fake_sep(src: Path, out_dir: Path, threads: int) -> None:
        nonlocal calls
        calls += 1
        assert threads == 2
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (out_dir / f"{name}.wav").write_bytes(src.read_bytes())

    svc = StemService(settings, store, separator_fn=fake_sep)
    try:
        initial = svc.enqueue("t1")
        assert initial["track_id"] == "t1"
        assert initial["status"] in ("queued", "splitting", "ready")

        final = _wait_for_terminal_status(svc, "t1")
        assert final == {"track_id": "t1", "status": "ready", "error": None}
        assert calls == 1

        for name in STEM_NAMES:
            stem_path = svc.get_stem_path("t1", name)
            assert stem_path is not None
            assert stem_path.exists()
            assert stem_path.read_bytes() == sample_wav.read_bytes()

        persisted = store.get("t1")
        assert persisted is not None
        assert persisted.stems_status == "ready"

        # Re-enqueuing an already-ready track must reuse cached stems without re-splitting
        cached = svc.enqueue("t1")
        assert cached == {"track_id": "t1", "status": "ready", "error": None}
        assert calls == 1
    finally:
        svc.shutdown()


def test_stem_queue_deduplicates_active_jobs_and_missing_track(
    tmp_path: Path, sample_wav: Path
) -> None:
    settings = _make_settings(tmp_path)
    store = MetadataStore(settings.cache_dir)
    store.upsert(
        TrackMetadata(
            id="t1",
            title="S",
            file_path=str(sample_wav),
            duration=2.0,
            bpm=120.0,
            peaks=[],
            hot_cues=[],
            stems_status="not_split",
        )
    )

    started = threading.Event()
    release = threading.Event()
    calls = 0

    def slow_sep(src: Path, out_dir: Path, threads: int) -> None:
        nonlocal calls
        calls += 1
        started.set()
        assert release.wait(timeout=3.0)
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (out_dir / f"{name}.wav").write_bytes(src.read_bytes())

    svc = StemService(settings, store, separator_fn=slow_sep)
    try:
        with pytest.raises(KeyError):
            svc.enqueue("missing")
        with pytest.raises(KeyError):
            svc.get_status("missing")

        first = svc.enqueue("t1")
        assert first["status"] in ("queued", "splitting")
        assert started.wait(timeout=2.0)

        second = svc.enqueue("t1")
        assert second["status"] in ("queued", "splitting")

        release.set()
        final = _wait_for_terminal_status(svc, "t1")
        assert final["status"] == "ready"
        assert calls == 1
    finally:
        release.set()
        svc.shutdown()


def test_stem_queue_records_error_when_separator_fails(
    tmp_path: Path, sample_wav: Path
) -> None:
    settings = _make_settings(tmp_path)
    store = MetadataStore(settings.cache_dir)
    store.upsert(
        TrackMetadata(
            id="t1",
            title="S",
            file_path=str(sample_wav),
            duration=2.0,
            bpm=120.0,
            peaks=[],
            hot_cues=[],
            stems_status="not_split",
        )
    )

    should_fail = True

    def flaky_sep(src: Path, out_dir: Path, threads: int) -> None:
        if should_fail:
            raise RuntimeError("demucs crashed")
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (out_dir / f"{name}.wav").write_bytes(src.read_bytes())

    svc = StemService(settings, store, separator_fn=flaky_sep)
    try:
        svc.enqueue("t1")
        errored = _wait_for_terminal_status(svc, "t1")
        assert errored["track_id"] == "t1"
        assert errored["status"] == "error"
        assert errored["error"] is not None
        assert "demucs crashed" in errored["error"]
        assert svc.get_stem_path("t1", "vocals") is None

        persisted = store.get("t1")
        assert persisted is not None
        assert persisted.stems_status == "error"

        # Should allow retry after error
        should_fail = False
        svc.enqueue("t1")
        recovered = _wait_for_terminal_status(svc, "t1")
        assert recovered == {"track_id": "t1", "status": "ready", "error": None}
        assert svc.get_stem_path("t1", "vocals") is not None
    finally:
        svc.shutdown()


def test_stem_path_validation_and_incomplete_output(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    store = MetadataStore(settings.cache_dir)
    store.upsert(
        TrackMetadata(
            id="t1",
            title="S",
            file_path=str(sample_wav),
            duration=2.0,
            bpm=120.0,
            peaks=[],
            hot_cues=[],
            stems_status="not_split",
        )
    )

    def incomplete_sep(src: Path, out_dir: Path, threads: int) -> None:
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "vocals.wav").write_bytes(src.read_bytes())

    svc = StemService(settings, store, separator_fn=incomplete_sep)
    try:
        with pytest.raises(ValueError):
            svc.get_stem_path("t1", "guitar")

        svc.enqueue("t1")
        errored = _wait_for_terminal_status(svc, "t1")
        assert errored["status"] == "error"
        assert errored["error"] is not None
        assert svc.get_stem_path("t1", "vocals") is None
    finally:
        svc.shutdown()


def test_default_separator_wires_ffmpeg_torch_and_demucs(
    tmp_path: Path, sample_wav: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import demucs.separate
    import torch
    import dj_server.stems as stems_mod

    settings = _make_settings(tmp_path, cpu_threads=3)
    store = MetadataStore(settings.cache_dir)
    store.upsert(
        TrackMetadata(
            id="t1",
            title="S",
            file_path=str(sample_wav),
            duration=2.0,
            bpm=120.0,
            peaks=[],
            hot_cues=[],
            stems_status="not_split",
        )
    )

    recorded: dict[str, object] = {}

    def fake_ensure_ffmpeg(cache_dir: Path | None = None) -> str:
        recorded["ffmpeg_cache_dir"] = cache_dir
        return "ffmpeg"

    def fake_set_num_threads(threads: int) -> None:
        recorded["torch_threads"] = threads

    def fake_demucs_main(opts=None) -> None:
        recorded["demucs_opts"] = list(opts or [])
        out_idx = recorded["demucs_opts"].index("-o") + 1
        out_root = Path(recorded["demucs_opts"][out_idx])
        src_arg = Path(recorded["demucs_opts"][-1])
        stem_dir = out_root / "htdemucs" / src_arg.stem
        stem_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (stem_dir / f"{name}.wav").write_bytes(src_arg.read_bytes())

    monkeypatch.setattr(stems_mod, "ensure_ffmpeg_on_path", fake_ensure_ffmpeg)
    monkeypatch.setattr(torch, "set_num_threads", fake_set_num_threads)
    monkeypatch.setattr(demucs.separate, "main", fake_demucs_main)

    svc = StemService(settings, store)
    try:
        svc.enqueue("t1")
        final = _wait_for_terminal_status(svc, "t1")
        assert final == {"track_id": "t1", "status": "ready", "error": None}
        assert recorded["ffmpeg_cache_dir"] == settings.cache_dir
        assert recorded["torch_threads"] == 3
        opts = recorded["demucs_opts"]
        assert isinstance(opts, list)
        assert "-n" in opts and "htdemucs" in opts
        assert "--jobs" in opts and "3" in opts
        for name in STEM_NAMES:
            path = svc.get_stem_path("t1", name)
            assert path is not None and path.exists()
    finally:
        svc.shutdown()


def test_stem_http_endpoints(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    app = create_app(settings)
    wav_bytes = sample_wav.read_bytes()

    def fake_sep(src: Path, out_dir: Path, threads: int) -> None:
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (out_dir / f"{name}.wav").write_bytes(src.read_bytes())

    app.state.stems._separator_fn = fake_sep

    client = TestClient(app)
    try:
        uploaded = client.post(
            "/api/tracks/upload",
            files={"file": ("stem_song.wav", wav_bytes, "audio/wav")},
        )
        assert uploaded.status_code == 200
        track_id = uploaded.json()["id"]

        # Initial status is not_split
        initial = client.get(f"/api/tracks/{track_id}/stems/status")
        assert initial.status_code == 200
        assert initial.json() == {"track_id": track_id, "status": "not_split", "error": None}

        # Stem not split yet -> 404
        not_ready = client.get(f"/api/tracks/{track_id}/stems/vocals")
        assert not_ready.status_code == 404

        # Invalid stem name -> 400
        bad_stem = client.get(f"/api/tracks/{track_id}/stems/trumpet")
        assert bad_stem.status_code == 400

        # Enqueue stem separation -> 202 (or 200 if already finished)
        enqueued = client.post(f"/api/tracks/{track_id}/stems")
        assert enqueued.status_code in (200, 202)
        assert enqueued.json()["track_id"] == track_id

        # Poll until ready
        status_json = enqueued.json()
        for _ in range(50):
            res = client.get(f"/api/tracks/{track_id}/stems/status")
            assert res.status_code == 200
            status_json = res.json()
            if status_json["status"] == "ready":
                break
            time.sleep(0.02)
        assert status_json == {"track_id": track_id, "status": "ready", "error": None}

        # Re-posting when already ready returns 200 ready
        cached_post = client.post(f"/api/tracks/{track_id}/stems")
        assert cached_post.status_code == 200
        assert cached_post.json() == {"track_id": track_id, "status": "ready", "error": None}

        # Download each stem WAV
        for name in STEM_NAMES:
            stem_res = client.get(f"/api/tracks/{track_id}/stems/{name}")
            assert stem_res.status_code == 200
            assert stem_res.headers["content-type"].startswith("audio/wav")
            assert stem_res.content == wav_bytes

        # Missing track -> 404 across all stem endpoints
        assert client.post("/api/tracks/missing-track/stems").status_code == 404
        assert client.get("/api/tracks/missing-track/stems/status").status_code == 404
        assert client.get("/api/tracks/missing-track/stems/vocals").status_code == 404
    finally:
        app.state.stems.shutdown()
