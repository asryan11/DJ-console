from __future__ import annotations

import os
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

from dj_server.config import configure_ffmpeg, get_settings

ANALYSIS_SAMPLE_RATE = 22050
DEFAULT_BPM = 120.0
MIN_AUDIO_SECONDS_FOR_BPM = 0.5
SILENCE_THRESHOLD = 1e-6
SOUNDFILE_EXTENSIONS = frozenset({".wav", ".flac", ".ogg"})


def ensure_ffmpeg_on_path(cache_dir: Path | None = None) -> str:
    """Ensure bundled ffmpeg is on PATH and ffmpeg environment variables are set."""
    resolved_cache_dir = Path(cache_dir) if cache_dir is not None else get_settings().cache_dir
    exe_path = configure_ffmpeg(resolved_cache_dir / "bin")
    if exe_path is None or not exe_path.exists():
        raise RuntimeError("Could not locate or configure a usable ffmpeg executable.")

    exe_str = str(exe_path)
    os.environ.setdefault("FFMPEG_BINARY", exe_str)
    os.environ.setdefault("AUDIOREAD_FFMPEG_EXE", exe_str)
    return exe_str


def _load_audio_mono(file_path: Path, target_sr: int = ANALYSIS_SAMPLE_RATE) -> tuple[np.ndarray, int]:
    """Load an audio file as a 1D float32 mono array at `target_sr` Hz."""
    if not file_path.is_file():
        raise ValueError(f"Audio file does not exist: {file_path}")

    if file_path.suffix.lower() in SOUNDFILE_EXTENSIONS:
        try:
            samples, orig_sr = sf.read(str(file_path), dtype="float32", always_2d=False)
            if samples.ndim > 1:
                samples = np.mean(samples, axis=1, dtype=np.float32)
            else:
                samples = np.asarray(samples, dtype=np.float32)
            if orig_sr != target_sr and samples.size > 0:
                samples = librosa.resample(samples, orig_sr=orig_sr, target_sr=target_sr).astype(np.float32)
            if samples.size == 0:
                raise ValueError(f"Audio file contains no samples: {file_path}")
            return samples, target_sr
        except ValueError:
            raise
        except Exception:
            # Fall back to librosa/ffmpeg if soundfile cannot decode the container/codec.
            pass

    ensure_ffmpeg_on_path()
    try:
        samples, sr = librosa.load(str(file_path), sr=target_sr, mono=True)
    except Exception as exc:
        raise ValueError(f"Failed to decode audio file: {file_path}") from exc

    samples = np.asarray(samples, dtype=np.float32)
    if samples.size == 0 or sr <= 0:
        raise ValueError(f"Audio file contains no samples: {file_path}")
    return samples, int(sr)


def _estimate_bpm(samples: np.ndarray, sr: int, duration_seconds: float) -> float:
    """Estimate track BPM, falling back to `DEFAULT_BPM` for silent or very short clips."""
    if duration_seconds < MIN_AUDIO_SECONDS_FOR_BPM or float(np.max(np.abs(samples))) < SILENCE_THRESHOLD:
        return DEFAULT_BPM

    try:
        tempo, _ = librosa.beat.beat_track(y=samples, sr=sr)
        tempo_arr = np.asarray(tempo, dtype=float).reshape(-1)
        bpm = float(tempo_arr[0]) if tempo_arr.size > 0 else DEFAULT_BPM
    except Exception:
        return DEFAULT_BPM

    if not np.isfinite(bpm) or bpm <= 0.0:
        return DEFAULT_BPM
    return round(float(np.clip(bpm, 40.0, 240.0)), 2)


def _compute_normalized_peaks(samples: np.ndarray, num_peaks: int) -> list[float]:
    """Downsample the absolute amplitude envelope into `num_peaks` values in [0.0, 1.0]."""
    abs_samples = np.abs(samples)
    max_amp = float(np.max(abs_samples))
    if max_amp <= 0.0 or not np.isfinite(max_amp):
        return [0.0] * num_peaks

    if abs_samples.size >= num_peaks:
        bucket_starts = np.linspace(0, abs_samples.size, num_peaks, endpoint=False, dtype=int)
        envelope = np.maximum.reduceat(abs_samples, bucket_starts)
    else:
        x_old = np.arange(abs_samples.size, dtype=float)
        x_new = np.linspace(0.0, float(abs_samples.size - 1), num_peaks)
        envelope = np.interp(x_new, x_old, abs_samples)

    normalized = np.clip(envelope / max_amp, 0.0, 1.0)
    return [round(float(val), 4) for val in normalized]


def analyze_audio_file(
    file_path: Path, num_peaks: int = 1200
) -> tuple[float, float, list[float]]:
    """Analyze an audio file and return `(duration_seconds, bpm, normalized_peaks)`."""
    if num_peaks <= 0:
        raise ValueError("num_peaks must be a positive integer.")

    path = Path(file_path)
    samples, sr = _load_audio_mono(path, target_sr=ANALYSIS_SAMPLE_RATE)
    duration_seconds = float(samples.size) / float(sr)
    bpm = _estimate_bpm(samples, sr, duration_seconds)
    peaks = _compute_normalized_peaks(samples, num_peaks)
    return duration_seconds, bpm, peaks
