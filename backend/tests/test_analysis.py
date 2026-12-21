from __future__ import annotations

import os
import subprocess
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from dj_server.analysis import (
    AudioAnalysisResult,
    analyze_audio_details,
    analyze_audio_file,
    ensure_ffmpeg_on_path,
)


def test_ensure_ffmpeg_returns_executable_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DJ_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("PATH", os.environ.get("PATH", ""))
    monkeypatch.delenv("FFMPEG_BINARY", raising=False)
    monkeypatch.delenv("AUDIOREAD_FFMPEG_EXE", raising=False)

    exe = ensure_ffmpeg_on_path()
    assert Path(exe).exists()
    assert Path(os.environ["FFMPEG_BINARY"]) == Path(exe)
    assert Path(os.environ["AUDIOREAD_FFMPEG_EXE"]) == Path(exe)


def test_analyze_audio_file_returns_duration_bpm_and_peaks(sample_wav: Path):
    duration, bpm, peaks = analyze_audio_file(sample_wav, num_peaks=200)
    assert 1.9 <= duration <= 2.1
    assert 60.0 <= bpm <= 200.0
    assert len(peaks) == 200
    assert all(0.0 <= p <= 1.0 for p in peaks)


def test_analyze_audio_file_mp3_via_bundled_ffmpeg(
    sample_wav: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("DJ_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("PATH", os.environ.get("PATH", ""))
    exe = ensure_ffmpeg_on_path(tmp_path / "cache")
    mp3_path = tmp_path / "sample.mp3"
    subprocess.run(
        [exe, "-y", "-i", str(sample_wav), "-codec:a", "libmp3lame", "-q:a", "4", str(mp3_path)],
        check=True,
        capture_output=True,
    )

    duration, bpm, peaks = analyze_audio_file(mp3_path, num_peaks=150)
    assert 1.9 <= duration <= 2.2
    assert 60.0 <= bpm <= 200.0
    assert len(peaks) == 150
    assert all(0.0 <= p <= 1.0 for p in peaks)


def test_analyze_audio_file_silent_audio_defaults_bpm_and_zero_peaks(tmp_path: Path):
    silent_wav = tmp_path / "silent.wav"
    sr = 22050
    sf.write(silent_wav, np.zeros(sr * 2, dtype=np.float32), sr, subtype="PCM_16")

    duration, bpm, peaks = analyze_audio_file(silent_wav, num_peaks=100)
    assert 1.9 <= duration <= 2.1
    assert bpm == 120.0
    assert len(peaks) == 100
    assert all(p == 0.0 for p in peaks)


def test_analyze_audio_file_corrupt_raises_value_error(tmp_path: Path):
    corrupt_wav = tmp_path / "corrupt.wav"
    corrupt_wav.write_bytes(b"not a valid audio file at all 12345")

    with pytest.raises(ValueError):
        analyze_audio_file(corrupt_wav)


def test_analyze_audio_file_missing_raises_value_error(tmp_path: Path):
    missing = tmp_path / "does_not_exist.mp3"

    with pytest.raises(ValueError):
        analyze_audio_file(missing)


def test_analyze_audio_details_returns_key_and_beat_offset(sample_wav: Path):
    result = analyze_audio_details(sample_wav, num_peaks=200)
    assert isinstance(result, AudioAnalysisResult)
    assert 1.9 <= result.duration <= 2.1
    assert 60.0 <= result.bpm <= 200.0
    assert len(result.peaks) == 200
    assert isinstance(result.key, str)
    assert len(result.key) > 0
    assert "(" in result.key and ")" in result.key
    assert isinstance(result.beat_offset, float)
    assert 0.0 <= result.beat_offset <= 2.0


def test_analyze_audio_details_silent_returns_empty_key_and_zero_offset(tmp_path: Path):
    silent_wav = tmp_path / "silent_details.wav"
    sr = 22050
    sf.write(silent_wav, np.zeros(sr * 2, dtype=np.float32), sr, subtype="PCM_16")

    result = analyze_audio_details(silent_wav, num_peaks=100)
    assert result.bpm == 120.0
    assert result.key == ""
    assert result.beat_offset == 0.0


def test_analyze_audio_details_auto_detects_sweet_spots(tmp_path: Path) -> None:
    import numpy as np
    import soundfile as sf

    sr = 22050
    t_intro = np.linspace(0, 12, 12 * sr, endpoint=False)
    t_main = np.linspace(0, 20, 20 * sr, endpoint=False)
    t_outro = np.linspace(0, 10, 10 * sr, endpoint=False)
    intro = 0.05 * np.sin(2 * np.pi * 220 * t_intro)
    main = 0.8 * np.sin(2 * np.pi * 440 * t_main)
    outro = 0.05 * np.sin(2 * np.pi * 220 * t_outro)
    audio = np.concatenate([intro, main, outro]).astype(np.float32)

    wav_path = tmp_path / "structured_song.wav"
    sf.write(str(wav_path), audio, sr)

    result = analyze_audio_details(wav_path, num_peaks=200)
    assert result.sweet_spot_in is not None
    assert result.sweet_spot_out is not None
    assert 10.0 <= result.sweet_spot_in <= 14.0
    assert 30.0 <= result.sweet_spot_out <= 34.0
