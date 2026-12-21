from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import subprocess

import librosa
import numpy as np
import soundfile as sf

from dj_server.config import configure_ffmpeg, get_settings

ANALYSIS_SAMPLE_RATE = 22050
DEFAULT_BPM = 120.0
MIN_AUDIO_SECONDS_FOR_BPM = 0.5
MAX_ANALYSIS_WINDOW_SECONDS = 60.0
SILENCE_THRESHOLD = 1e-6
SOUNDFILE_EXTENSIONS = frozenset({".wav", ".flac", ".ogg"})

_KS_MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=float,
)
_KS_MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=float,
)
_MAJOR_CAMELOT_LABELS = (
    "8B (C)",
    "3B (Db)",
    "10B (D)",
    "5B (Eb)",
    "12B (E)",
    "7B (F)",
    "2B (F#)",
    "9B (G)",
    "4B (Ab)",
    "11B (A)",
    "6B (Bb)",
    "1B (B)",
)
_MINOR_CAMELOT_LABELS = (
    "5A (Cm)",
    "12A (C#m)",
    "7A (Dm)",
    "2A (Ebm)",
    "9A (Em)",
    "4A (Fm)",
    "11A (F#m)",
    "6A (Gm)",
    "1A (G#m)",
    "8A (Am)",
    "3A (Bbm)",
    "10A (Bm)",
)


@dataclass
class AudioAnalysisResult:
    """Full audio analysis output for a track."""

    duration: float
    bpm: float
    peaks: list[float]
    key: str
    beat_offset: float
    sweet_spot_in: float | None = None
    sweet_spot_out: float | None = None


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

    ffmpeg_exe = ensure_ffmpeg_on_path()
    try:
        proc = subprocess.run(
            [
                ffmpeg_exe,
                "-v",
                "error",
                "-i",
                str(file_path),
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ac",
                "1",
                "-ar",
                str(target_sr),
                "pipe:1",
            ],
            capture_output=True,
            check=True,
        )
        samples = np.frombuffer(proc.stdout, dtype=np.float32).copy()
        if samples.size > 0:
            return samples, target_sr
    except Exception:
        pass

    try:
        samples, sr = librosa.load(str(file_path), sr=target_sr, mono=True)
    except Exception as exc:
        raise ValueError(f"Failed to decode audio file: {file_path}") from exc

    samples = np.asarray(samples, dtype=np.float32)
    if samples.size == 0 or sr <= 0:
        raise ValueError(f"Audio file contains no samples: {file_path}")
    return samples, int(sr)


def _analysis_window(samples: np.ndarray, sr: int) -> tuple[np.ndarray, float]:
    """Return a representative <=60s window and its start offset in seconds for fast BPM/key estimation."""
    max_samples = int(MAX_ANALYSIS_WINDOW_SECONDS * sr)
    if samples.size <= max_samples or max_samples <= 0:
        return samples, 0.0
    # Skip intro if long enough so beat/key estimation targets the main body of the song.
    start_idx = min(int(15.0 * sr), max(0, (samples.size - max_samples) // 2))
    return samples[start_idx : start_idx + max_samples], start_idx / float(sr)


def _estimate_bpm_and_offset(
    samples: np.ndarray, sr: int, duration_seconds: float
) -> tuple[float, float]:
    """Estimate track BPM and first beat offset (seconds), with safe fallbacks for silent/short clips."""
    if duration_seconds < MIN_AUDIO_SECONDS_FOR_BPM or float(np.max(np.abs(samples))) < SILENCE_THRESHOLD:
        return DEFAULT_BPM, 0.0

    try:
        tempo, beat_frames = librosa.beat.beat_track(y=samples, sr=sr)
        tempo_arr = np.asarray(tempo, dtype=float).reshape(-1)
        bpm = float(tempo_arr[0]) if tempo_arr.size > 0 else DEFAULT_BPM
        beat_frames_arr = np.asarray(beat_frames).reshape(-1)
        if beat_frames_arr.size > 0:
            beat_offset = round(float(librosa.frames_to_time(beat_frames_arr[0], sr=sr)), 4)
            if not np.isfinite(beat_offset) or beat_offset < 0.0:
                beat_offset = 0.0
        else:
            beat_offset = 0.0
    except Exception:
        return DEFAULT_BPM, 0.0

    if not np.isfinite(bpm) or bpm <= 0.0:
        return DEFAULT_BPM, beat_offset
    return round(float(np.clip(bpm, 40.0, 240.0)), 2), beat_offset


def _estimate_key(samples: np.ndarray, sr: int, duration_seconds: float) -> str:
    """Estimate musical key using chroma_cqt + Krumhansl-Schmuckler profiles in Camelot format."""
    if duration_seconds < MIN_AUDIO_SECONDS_FOR_BPM or float(np.max(np.abs(samples))) < SILENCE_THRESHOLD:
        return ""

    try:
        chroma = librosa.feature.chroma_cqt(y=samples, sr=sr)
        chroma_mean = np.mean(chroma, axis=1)
    except Exception:
        return ""

    if chroma_mean.size != 12 or float(np.std(chroma_mean)) <= 1e-12:
        return ""

    best_label = ""
    best_corr = float("-inf")

    for profile, labels in (
        (_KS_MAJOR_PROFILE, _MAJOR_CAMELOT_LABELS),
        (_KS_MINOR_PROFILE, _MINOR_CAMELOT_LABELS),
    ):
        for tonic in range(12):
            rotated = np.roll(profile, tonic)
            corr = float(np.corrcoef(chroma_mean, rotated)[0, 1])
            if np.isfinite(corr) and corr > best_corr:
                best_corr = corr
                best_label = labels[tonic]

    return best_label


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


def _snap_to_beat(time_sec: float, bpm: float, beat_offset: float, min_sec: float, max_sec: float) -> float:
    """Snap a timestamp to the nearest detected beat grid line within [min_sec, max_sec]."""
    if bpm <= 0.0:
        return round(float(np.clip(time_sec, min_sec, max_sec)), 2)
    period = 60.0 / bpm
    k = round((time_sec - beat_offset) / period)
    snapped = beat_offset + k * period
    return round(float(np.clip(snapped, min_sec, max_sec)), 2)


def _estimate_sweet_spots(
    samples: np.ndarray, sr: int, duration_seconds: float, bpm: float, beat_offset: float
) -> tuple[float | None, float | None]:
    """Auto-detect beat-snapped Sweet Spot In (main drop/hook) and Out (outro) from RMS energy."""
    if duration_seconds < 12.0 or float(np.max(np.abs(samples))) < SILENCE_THRESHOLD:
        return None, None

    frame_len = max(1, sr)
    num_frames = samples.size // frame_len
    if num_frames < 12:
        return None, None

    trimmed = samples[: num_frames * frame_len].reshape(num_frames, frame_len)
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1))
    ref_energy = float(np.percentile(rms, 85))
    if ref_energy <= SILENCE_THRESHOLD:
        return None, None

    in_thresh = 0.62 * ref_energy
    max_in_frame = max(1, int(num_frames * 0.65))
    raw_in = 0.0
    for idx in range(0, max_in_frame - 2):
        if rms[idx] >= in_thresh and rms[idx + 1] >= in_thresh and rms[idx + 2] >= in_thresh:
            raw_in = float(idx)
            break

    sweet_in = _snap_to_beat(raw_in, bpm, beat_offset, 0.0, duration_seconds * 0.7)

    out_thresh = 0.50 * ref_energy
    min_out_sec = min(duration_seconds - 2.0, sweet_in + 8.0)
    raw_out = max(min_out_sec, duration_seconds - 12.0)
    start_back = max(0, num_frames - 4)
    min_back = min(start_back, int(min_out_sec))
    for idx in range(start_back, min_back - 1, -1):
        if rms[idx] >= out_thresh:
            raw_out = float(idx + 1)
            break

    sweet_out = _snap_to_beat(raw_out, bpm, beat_offset, min_out_sec, max(min_out_sec, duration_seconds - 2.0))
    return sweet_in, sweet_out


def analyze_audio_details(file_path: Path, num_peaks: int = 1200) -> AudioAnalysisResult:
    """Analyze an audio file and return duration, BPM, normalized peaks, key, beat offset, and sweet spots."""
    if num_peaks <= 0:
        raise ValueError("num_peaks must be a positive integer.")

    path = Path(file_path)
    samples, sr = _load_audio_mono(path, target_sr=ANALYSIS_SAMPLE_RATE)
    duration_seconds = float(samples.size) / float(sr)
    peaks = _compute_normalized_peaks(samples, num_peaks)

    window_samples, window_start_sec = _analysis_window(samples, sr)
    window_duration = float(window_samples.size) / float(sr)
    bpm, rel_offset = _estimate_bpm_and_offset(window_samples, sr, window_duration)
    if window_duration >= MIN_AUDIO_SECONDS_FOR_BPM:
        beat_offset = round(window_start_sec + rel_offset, 4)
        if bpm > 0.0 and beat_offset > 0.0:
            beat_offset = round(beat_offset % (60.0 / bpm), 4)
    else:
        beat_offset = 0.0
    key = _estimate_key(window_samples, sr, window_duration)
    sweet_spot_in, sweet_spot_out = _estimate_sweet_spots(samples, sr, duration_seconds, bpm, beat_offset)

    return AudioAnalysisResult(
        duration=duration_seconds,
        bpm=bpm,
        peaks=peaks,
        key=key,
        beat_offset=beat_offset,
        sweet_spot_in=sweet_spot_in,
        sweet_spot_out=sweet_spot_out,
    )


def analyze_audio_file(
    file_path: Path, num_peaks: int = 1200
) -> tuple[float, float, list[float]]:
    """Analyze an audio file and return `(duration_seconds, bpm, normalized_peaks)`."""
    result = analyze_audio_details(file_path, num_peaks=num_peaks)
    return result.duration, result.bpm, result.peaks
