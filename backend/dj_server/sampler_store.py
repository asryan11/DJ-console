from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

MAX_SAMPLER_PADS = 8


class SamplerStore:
    """Thread-safe persistence store for 8 sampler pads under `cache_dir / sampler`."""

    def __init__(self, cache_dir: Path | str) -> None:
        self.sampler_dir = Path(cache_dir) / "sampler"
        self.sampler_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.sampler_dir / "pads.json"
        self._lock = threading.RLock()

    @staticmethod
    def _validate_pad_index(pad_index: int) -> None:
        if not isinstance(pad_index, int) or isinstance(pad_index, bool) or not (0 <= pad_index < MAX_SAMPLER_PADS):
            raise ValueError(f"pad_index must be an integer between 0 and {MAX_SAMPLER_PADS - 1}.")

    def _pad_audio_path(self, pad_index: int) -> Path:
        return self.sampler_dir / f"pad_{pad_index}.wav"

    def _read_all(self) -> dict[str, dict[str, Any]]:
        if not self.db_path.exists():
            return {}
        raw = self.db_path.read_text(encoding="utf-8").strip()
        if not raw:
            return {}
        data = json.loads(raw)
        if not isinstance(data, dict):
            return {}
        return data

    def _write_all(self, data: dict[str, dict[str, Any]]) -> None:
        tmp_path = self.sampler_dir / f".pads.{os.getpid()}.{threading.get_ident()}.tmp"
        serialized = json.dumps(data, indent=2, ensure_ascii=False)
        tmp_path.write_text(serialized, encoding="utf-8")
        os.replace(tmp_path, self.db_path)

    def list_pads(self) -> list[dict[str, Any]]:
        """Return saved pad metadata dicts for pads 0..7 that have saved audio."""
        with self._lock:
            records = self._read_all()
            result: list[dict[str, Any]] = []
            for pad_index in range(MAX_SAMPLER_PADS):
                entry = records.get(str(pad_index))
                if entry is not None and self._pad_audio_path(pad_index).is_file():
                    result.append(dict(entry))
            return result

    def save_pad(self, pad_index: int, audio_bytes: bytes, meta: dict[str, Any]) -> dict[str, Any]:
        """Validate pad_index, atomically write pad WAV audio, and persist metadata."""
        self._validate_pad_index(pad_index)
        if not audio_bytes:
            raise ValueError("Sampler pad audio cannot be empty.")

        with self._lock:
            audio_path = self._pad_audio_path(pad_index)
            tmp_audio = self.sampler_dir / f".pad_{pad_index}.{os.getpid()}.{threading.get_ident()}.tmp.wav"
            tmp_audio.write_bytes(audio_bytes)
            os.replace(tmp_audio, audio_path)

            entry = {
                "pad_index": pad_index,
                "label": str(meta.get("label") or f"Pad {pad_index + 1}"),
                "loop": bool(meta.get("loop", False)),
                "bpm_sync": bool(meta.get("bpm_sync", False)),
                "original_bpm": float(meta["original_bpm"]) if meta.get("original_bpm") is not None else None,
                "source_type": str(meta.get("source_type") or "capture"),
            }
            records = self._read_all()
            records[str(pad_index)] = entry
            self._write_all(records)
            return dict(entry)

    def delete_pad(self, pad_index: int) -> None:
        """Remove saved pad audio and metadata entry."""
        self._validate_pad_index(pad_index)
        with self._lock:
            self._pad_audio_path(pad_index).unlink(missing_ok=True)
            records = self._read_all()
            if str(pad_index) in records:
                del records[str(pad_index)]
                self._write_all(records)

    def get_pad_audio(self, pad_index: int) -> Path | None:
        """Return the WAV file path for `pad_index` if valid and present on disk."""
        if not isinstance(pad_index, int) or isinstance(pad_index, bool) or not (0 <= pad_index < MAX_SAMPLER_PADS):
            return None
        audio_path = self._pad_audio_path(pad_index)
        return audio_path if audio_path.is_file() else None
