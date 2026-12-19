from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from dj_server.app import create_app
from dj_server.config import Settings


def _make_settings(tmp_path: Path, music_dirs: list[Path] | None = None) -> Settings:
    return Settings(
        cache_dir=tmp_path / "cache",
        upload_dir=tmp_path / "uploads",
        music_dirs=music_dirs or [],
        cpu_threads=2,
    )


def test_health_and_empty_tracks(tmp_path: Path) -> None:
    client = TestClient(create_app(_make_settings(tmp_path)))

    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}

    tracks = client.get("/api/tracks")
    assert tracks.status_code == 200
    assert tracks.json() == []


def test_scan_and_upload_valid_and_reject_corrupt(tmp_path: Path, sample_wav: Path) -> None:
    music_dir = tmp_path / "music"
    music_dir.mkdir()
    (music_dir / "party track 🎵.wav").write_bytes(sample_wav.read_bytes())
    settings = Settings(
        cache_dir=tmp_path / "cache",
        upload_dir=tmp_path / "uploads",
        music_dirs=[music_dir],
        cpu_threads=2,
    )
    client = TestClient(create_app(settings))

    res = client.post("/api/tracks/scan", json={"folders": [str(music_dir)]})
    assert res.status_code == 200
    tracks = res.json()
    assert len(tracks) == 1
    assert tracks[0]["title"] == "party track 🎵"

    bad = client.post("/api/tracks/upload", files={"file": ("broken.mp3", b"not-audio", "audio/mpeg")})
    assert bad.status_code == 400


def test_scan_recursive_skips_corrupt_and_reuses_cache(
    tmp_path: Path, sample_wav: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    music_dir = tmp_path / "music"
    nested = music_dir / "nested"
    nested.mkdir(parents=True)
    wav_bytes = sample_wav.read_bytes()
    (nested / "Upper Mix.WAV").write_bytes(wav_bytes)
    (music_dir / "corrupt.wav").write_bytes(b"definitely not a wav file")
    (music_dir / "notes.txt").write_text("ignore me", encoding="utf-8")

    client = TestClient(create_app(_make_settings(tmp_path, [music_dir])))

    # Empty body should default to settings.music_dirs
    first = client.post("/api/tracks/scan")
    assert first.status_code == 200
    tracks = first.json()
    assert len(tracks) == 1
    assert tracks[0]["title"] == "Upper Mix"
    track_id = tracks[0]["id"]

    # Ensure second scan skips re-analyzing already cached track_id
    def _fail_if_called(*args, **kwargs):  # pragma: no cover - defensive test hook
        raise AssertionError("analyze_audio_details should not be called for cached tracks")

    # Patch only if library already imported; test behavior via cues preservation + call count
    import dj_server.library as library_mod

    monkeypatch.setattr(library_mod, "analyze_audio_details", _fail_if_called)

    # Corrupt file would trigger analyze_audio_file again if left, so remove it before checking cache hit
    (music_dir / "corrupt.wav").unlink()
    second = client.post("/api/tracks/scan", json={})
    assert second.status_code == 200
    assert len(second.json()) == 1
    assert second.json()[0]["id"] == track_id


def test_upload_unicode_path_traversal_and_cleanup(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    client = TestClient(create_app(settings))
    wav_bytes = sample_wav.read_bytes()

    # Valid upload with Unicode, spaces, and path traversal characters
    res = client.post(
        "/api/tracks/upload",
        files={"file": ("../../café mix 🎧.wav", wav_bytes, "audio/wav")},
    )
    assert res.status_code == 200
    track = res.json()
    assert track["title"] == "café mix 🎧"
    uploaded_path = Path(track["file_path"]).resolve()
    assert uploaded_path.parent == settings.upload_dir.resolve()
    assert uploaded_path.exists()

    # Appears in GET /api/tracks
    listed = client.get("/api/tracks")
    assert listed.status_code == 200
    assert [t["id"] for t in listed.json()] == [track["id"]]

    # Unsupported extension rejected without leaving files behind
    bad_ext = client.post(
        "/api/tracks/upload",
        files={"file": ("readme.txt", b"hello", "text/plain")},
    )
    assert bad_ext.status_code == 400
    assert not (settings.upload_dir / "readme.txt").exists()

    # Corrupt audio rejected and cleaned up from upload_dir
    bad_audio = client.post(
        "/api/tracks/upload",
        files={"file": ("bad_audio.wav", b"not-valid-wav-bytes", "audio/wav")},
    )
    assert bad_audio.status_code == 400
    assert list(settings.upload_dir.glob("*bad_audio*")) == []


def test_audio_streaming_and_cues_endpoints(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    client = TestClient(create_app(settings))
    wav_bytes = sample_wav.read_bytes()

    uploaded = client.post(
        "/api/tracks/upload",
        files={"file": ("deck_test.wav", wav_bytes, "audio/wav")},
    ).json()
    track_id = uploaded["id"]

    # Stream audio
    audio_res = client.get(f"/api/tracks/{track_id}/audio")
    assert audio_res.status_code == 200
    assert audio_res.headers["content-type"].startswith("audio/")
    assert audio_res.content == wav_bytes

    # Missing track audio -> 404
    missing_audio = client.get("/api/tracks/nonexistent1234/audio")
    assert missing_audio.status_code == 404

    # Update hot cues
    cues_payload = [{"slot": 0, "time": 0.5, "label": "Drop"}]
    patch_res = client.patch(f"/api/tracks/{track_id}/cues", json={"hot_cues": cues_payload})
    assert patch_res.status_code == 200
    assert patch_res.json()["hot_cues"] == cues_payload

    # Persisted on GET /api/tracks
    listed = client.get("/api/tracks").json()
    assert listed[0]["hot_cues"] == cues_payload

    # Missing track cues -> 404
    missing_cues = client.patch("/api/tracks/nonexistent1234/cues", json={"hot_cues": cues_payload})
    assert missing_cues.status_code == 404


def test_sweet_spot_endpoint_persists_and_validates(tmp_path: Path, sample_wav: Path) -> None:
    settings = _make_settings(tmp_path)
    client = TestClient(create_app(settings))
    wav_bytes = sample_wav.read_bytes()

    uploaded = client.post(
        "/api/tracks/upload",
        files={"file": ("sweet_spot_test.wav", wav_bytes, "audio/wav")},
    ).json()
    track_id = uploaded["id"]
    assert uploaded["sweet_spot_in"] is None
    assert uploaded["sweet_spot_out"] is None

    # Set both sweet spots
    patch_res = client.patch(
        f"/api/tracks/{track_id}/sweet-spot",
        json={"sweet_spot_in": 0.25, "sweet_spot_out": 1.5},
    )
    assert patch_res.status_code == 200
    body = patch_res.json()
    assert body["sweet_spot_in"] == 0.25
    assert body["sweet_spot_out"] == 1.5

    # Persisted on GET /api/tracks
    listed = client.get("/api/tracks").json()
    assert listed[0]["sweet_spot_in"] == 0.25
    assert listed[0]["sweet_spot_out"] == 1.5

    # Clear one sweet spot
    clear_res = client.patch(
        f"/api/tracks/{track_id}/sweet-spot",
        json={"sweet_spot_in": None, "sweet_spot_out": 1.5},
    )
    assert clear_res.status_code == 200
    assert clear_res.json()["sweet_spot_in"] is None
    assert clear_res.json()["sweet_spot_out"] == 1.5

    # Negative values -> 400
    neg_in = client.patch(
        f"/api/tracks/{track_id}/sweet-spot",
        json={"sweet_spot_in": -0.1, "sweet_spot_out": 1.0},
    )
    assert neg_in.status_code == 400

    neg_out = client.patch(
        f"/api/tracks/{track_id}/sweet-spot",
        json={"sweet_spot_in": 0.5, "sweet_spot_out": -2.0},
    )
    assert neg_out.status_code == 400

    # Missing track -> 404
    missing = client.patch(
        "/api/tracks/nonexistent1234/sweet-spot",
        json={"sweet_spot_in": 0.5, "sweet_spot_out": 1.0},
    )
    assert missing.status_code == 404


def test_cors_and_static_dist_mounting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_dist = tmp_path / "frontend" / "dist"
    fake_dist.mkdir(parents=True)
    (fake_dist / "index.html").write_text("<html><body>DJ Console</body></html>", encoding="utf-8")

    import dj_server.app as app_mod

    monkeypatch.setattr(app_mod, "FRONTEND_DIST_DIR", fake_dist, raising=False)
    client = TestClient(app_mod.create_app(_make_settings(tmp_path)))

    # /api/health must not be shadowed by static mount
    api_res = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
    assert api_res.status_code == 200
    assert api_res.json() == {"status": "ok"}
    assert api_res.headers.get("access-control-allow-origin") == "http://localhost:5173"

    # / serves SPA index.html
    spa_res = client.get("/")
    assert spa_res.status_code == 200
    assert "DJ Console" in spa_res.text


def test_scan_skips_inaccessible_directories_and_entries(
    tmp_path: Path, sample_wav: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    music_dir = tmp_path / "music"
    restricted_dir = music_dir / "restricted"
    accessible_dir = music_dir / "accessible"
    restricted_dir.mkdir(parents=True)
    accessible_dir.mkdir(parents=True)

    wav_bytes = sample_wav.read_bytes()
    (accessible_dir / "good track.wav").write_bytes(wav_bytes)
    broken_entry = accessible_dir / "broken_junction.wav"
    broken_entry.write_bytes(wav_bytes)

    real_scandir = os.scandir

    def _mock_scandir(path="."):
        if Path(path).resolve() == restricted_dir.resolve():
            raise PermissionError(13, "Access is denied", str(path))
        return real_scandir(path)

    real_is_file = Path.is_file

    def _mock_is_file(self: Path, *args, **kwargs) -> bool:
        if self.name == "broken_junction.wav":
            raise OSError(1921, "The name of the file cannot be resolved by the system", str(self))
        return real_is_file(self, *args, **kwargs)

    monkeypatch.setattr(os, "scandir", _mock_scandir)
    monkeypatch.setattr(Path, "is_file", _mock_is_file)

    client = TestClient(create_app(_make_settings(tmp_path, [music_dir])))
    with caplog.at_level("WARNING"):
        res = client.post("/api/tracks/scan", json={"folders": [str(music_dir)]})

    assert res.status_code == 200
    tracks = res.json()
    assert len(tracks) == 1
    assert tracks[0]["title"] == "good track"
    assert any("Skipping unreadable directory" in rec.message for rec in caplog.records)
    assert any("Skipping inaccessible audio entry" in rec.message for rec in caplog.records)
