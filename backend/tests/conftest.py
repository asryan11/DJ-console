from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf


@pytest.fixture
def sample_wav(tmp_path: Path) -> Path:
    """Generate a 2-second 120 BPM click + sine WAV file for audio tests."""
    sample_rate = 44100
    duration = 2.0
    num_samples = int(sample_rate * duration)
    t = np.linspace(0.0, duration, num_samples, endpoint=False)

    # Low-level continuous sine bed
    signal = 0.15 * np.sin(2.0 * np.pi * 220.0 * t)

    # Add 120 BPM beat clicks (0.0s, 0.5s, 1.0s, 1.5s)
    click_len = int(0.025 * sample_rate)
    click_t = np.linspace(0.0, 0.025, click_len, endpoint=False)
    click = 0.8 * np.sin(2.0 * np.pi * 1000.0 * click_t) * np.exp(-click_t * 140.0)

    for beat_time in (0.0, 0.5, 1.0, 1.5):
        start = int(beat_time * sample_rate)
        end = min(start + click_len, num_samples)
        signal[start:end] += click[: end - start]

    signal = np.clip(signal, -0.99, 0.99).astype(np.float32)
    wav_path = tmp_path / "sample_120bpm.wav"
    sf.write(wav_path, signal, sample_rate, subtype="PCM_16")
    return wav_path
