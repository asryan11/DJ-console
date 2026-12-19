from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from dj_server.app import create_app
from dj_server.config import Settings
from dj_server.sampler_store import SamplerStore


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        cache_dir=tmp_path / "cache",
        upload_dir=tmp_path / "uploads",
        music_dirs=[],
        cpu_threads=2,
    )


def test_sampler_store_crud_and_validation(tmp_path: Path, sample_wav: Path) -> None:
    store = SamplerStore(tmp_path / "cache")
    assert store.list_pads() == []
    assert store.get_pad_audio(0) is None

    wav_bytes = sample_wav.read_bytes()
    saved = store.save_pad(
        pad_index=2,
        audio_bytes=wav_bytes,
        meta={
            "label": "Airhorn",
            "loop": True,
            "bpm_sync": True,
            "original_bpm": 120.0,
            "source_type": "capture",
        },
    )
    assert saved["pad_index"] == 2
    assert saved["label"] == "Airhorn"
    assert saved["loop"] is True
    assert saved["bpm_sync"] is True
    assert saved["original_bpm"] == 120.0
    assert saved["source_type"] == "capture"

    audio_path = store.get_pad_audio(2)
    assert audio_path is not None
    assert audio_path.is_file()
    assert audio_path.read_bytes() == wav_bytes

    pads = store.list_pads()
    assert len(pads) == 1
    assert pads[0]["pad_index"] == 2

    # Persistence across instances
    store2 = SamplerStore(tmp_path / "cache")
    assert len(store2.list_pads()) == 1

    # Invalid pad indices
    with pytest.raises(ValueError):
        store.save_pad(-1, wav_bytes, {"label": "Bad"})
    with pytest.raises(ValueError):
        store.save_pad(8, wav_bytes, {"label": "Bad"})
    with pytest.raises(ValueError):
        store.delete_pad(8)

    # Delete pad
    store.delete_pad(2)
    assert store.list_pads() == []
    assert store.get_pad_audio(2) is None


def test_sampler_http_endpoints(tmp_path: Path, sample_wav: Path) -> None:
    client = TestClient(create_app(_make_settings(tmp_path)))
    wav_bytes = sample_wav.read_bytes()

    assert client.get("/api/sampler/pads").json() == []
    assert client.get("/api/sampler/pads/0/audio").status_code == 404

    bad_put = client.put(
        "/api/sampler/pads/9",
        files={"file": ("pad.wav", wav_bytes, "audio/wav")},
        data={"label": "Invalid"},
    )
    assert bad_put.status_code == 400

    res = client.put(
        "/api/sampler/pads/0",
        files={"file": ("pad0.wav", wav_bytes, "audio/wav")},
        data={
            "label": "Kick Loop",
            "loop": "true",
            "bpm_sync": "false",
            "original_bpm": "128.0",
            "source_type": "upload",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["pad_index"] == 0
    assert body["label"] == "Kick Loop"
    assert body["loop"] is True
    assert body["bpm_sync"] is False
    assert body["original_bpm"] == 128.0
    assert body["source_type"] == "upload"

    listed = client.get("/api/sampler/pads")
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    audio_res = client.get("/api/sampler/pads/0/audio")
    assert audio_res.status_code == 200
    assert audio_res.headers["content-type"].startswith("audio/wav")
    assert audio_res.content == wav_bytes

    del_res = client.delete("/api/sampler/pads/0")
    assert del_res.status_code == 200
    assert del_res.json() == {"deleted": True}
    assert client.get("/api/sampler/pads/0/audio").status_code == 404
    assert client.get("/api/sampler/pads").json() == []
