from pathlib import Path
from dj_server.cache import MetadataStore, TrackMetadata, compute_track_id


def test_track_id_is_deterministic_and_handles_unicode(tmp_path: Path):
    song = tmp_path / "Bolly Mix 🔥 (2026).mp3"
    song.write_bytes(b"fake-audio-bytes-12345")
    id1 = compute_track_id(song)
    id2 = compute_track_id(song)
    assert id1 == id2
    assert id1.isalnum()


def test_metadata_store_roundtrip_and_hot_cues(tmp_path: Path):
    store = MetadataStore(tmp_path / "cache")
    meta = TrackMetadata(
        id="abc123",
        title="Test Track",
        file_path=str(tmp_path / "a.wav"),
        duration=120.5,
        bpm=128.0,
        peaks=[0.1, 0.8],
        hot_cues=[],
        stems_status="not_split",
    )
    store.upsert(meta)
    updated = store.update_hot_cues(
        "abc123", [{"slot": 0, "time": 16.2, "label": "Hook", "color": "#ff3b30"}]
    )
    assert updated is not None
    assert updated.hot_cues[0]["label"] == "Hook"
    assert store.get("abc123").bpm == 128.0


def test_metadata_store_list_all_missing_and_persistence(tmp_path: Path):
    cache_dir = tmp_path / "cache"
    store1 = MetadataStore(cache_dir)
    assert store1.get("missing") is None
    assert store1.update_hot_cues("missing", []) is None
    assert store1.list_all() == []

    meta = TrackMetadata(
        id="t1",
        title="Dhol Beat 🥁",
        file_path=str(tmp_path / "dhol.mp3"),
        duration=180.0,
        bpm=100.0,
        peaks=[0.2, 0.9],
    )
    store1.upsert(meta)

    store2 = MetadataStore(cache_dir)
    items = store2.list_all()
    assert len(items) == 1
    assert items[0].title == "Dhol Beat 🥁"
    assert items[0].stems_status == "not_split"
    assert items[0].key == ""
    assert items[0].beat_offset == 0.0
    assert items[0].sweet_spot_in is None
    assert items[0].sweet_spot_out is None


def test_metadata_from_dict_legacy_and_with_key_beat_offset(tmp_path: Path):
    legacy = {
        "id": "legacy1",
        "title": "Legacy Track",
        "file_path": str(tmp_path / "legacy.mp3"),
        "duration": 210.0,
        "bpm": 124.0,
        "peaks": [0.1, 0.5],
        "hot_cues": [],
        "stems_status": "not_split",
    }
    meta_legacy = TrackMetadata.from_dict(legacy)
    assert meta_legacy.key == ""
    assert meta_legacy.beat_offset == 0.0
    assert meta_legacy.sweet_spot_in is None
    assert meta_legacy.sweet_spot_out is None

    modern = {
        **legacy,
        "id": "modern1",
        "key": "8A (Am)",
        "beat_offset": 0.125,
        "sweet_spot_in": 12.5,
        "sweet_spot_out": 165.0,
    }
    meta_modern = TrackMetadata.from_dict(modern)
    assert meta_modern.key == "8A (Am)"
    assert meta_modern.beat_offset == 0.125
    assert meta_modern.sweet_spot_in == 12.5
    assert meta_modern.sweet_spot_out == 165.0
    serialized = meta_modern.to_dict()
    assert serialized["key"] == "8A (Am)"
    assert serialized["beat_offset"] == 0.125
    assert serialized["sweet_spot_in"] == 12.5
    assert serialized["sweet_spot_out"] == 165.0


def test_metadata_store_update_sweet_spot(tmp_path: Path):
    cache_dir = tmp_path / "cache"
    store = MetadataStore(cache_dir)
    assert store.update_sweet_spot("missing", 10.0, 90.0) is None

    meta = TrackMetadata(
        id="ss1",
        title="Sweet Spot Track",
        file_path=str(tmp_path / "ss.wav"),
        duration=180.0,
        bpm=128.0,
        peaks=[0.1, 0.9],
    )
    store.upsert(meta)

    updated = store.update_sweet_spot("ss1", 16.0, 140.5)
    assert updated is not None
    assert updated.sweet_spot_in == 16.0
    assert updated.sweet_spot_out == 140.5

    reloaded = MetadataStore(cache_dir).get("ss1")
    assert reloaded is not None
    assert reloaded.sweet_spot_in == 16.0
    assert reloaded.sweet_spot_out == 140.5

    cleared = store.update_sweet_spot("ss1", None, 140.5)
    assert cleared is not None
    assert cleared.sweet_spot_in is None
    assert cleared.sweet_spot_out == 140.5


def test_config_settings_and_ffmpeg(tmp_path: Path, monkeypatch):
    import os
    import shutil
    from dj_server.config import SUPPORTED_EXTENSIONS, Settings, get_settings

    assert SUPPORTED_EXTENSIONS == (".mp3", ".wav", ".m4a", ".flac", ".ogg")
    monkeypatch.setenv("DJ_CACHE_DIR", str(tmp_path / "djcache"))
    monkeypatch.setenv("DJ_UPLOAD_DIR", str(tmp_path / "uploads"))
    monkeypatch.setenv("DJ_MUSIC_DIRS", str(tmp_path / "music"))
    monkeypatch.setenv("DJ_CPU_THREADS", "3")
    monkeypatch.setenv("PATH", os.environ.get("PATH", ""))
    monkeypatch.delenv("TORCH_NUM_THREADS", raising=False)
    monkeypatch.delenv("OMP_NUM_THREADS", raising=False)

    settings = get_settings()
    assert isinstance(settings, Settings)
    assert settings.cache_dir == (tmp_path / "djcache").resolve()
    assert settings.upload_dir == (tmp_path / "uploads").resolve()
    assert settings.music_dirs == [(tmp_path / "music").resolve()]
    assert settings.cpu_threads == 3
    assert os.environ["TORCH_NUM_THREADS"] == "3"
    assert os.environ["OMP_NUM_THREADS"] == "3"
    assert shutil.which("ffmpeg") is not None


def test_sample_wav_fixture(sample_wav: Path):
    import soundfile as sf

    assert sample_wav.exists()
    data, sr = sf.read(sample_wav)
    assert sr == 44100
    assert len(data) == 88200

