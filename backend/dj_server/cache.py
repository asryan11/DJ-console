from __future__ import annotations

import hashlib
import json
import os
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any


def compute_track_id(file_path: Path | str) -> str:
    """Return a deterministic 16-char hex ID from resolved path, size, and mtime."""
    resolved = Path(file_path).resolve()
    stat = resolved.stat()
    payload = f"{resolved}|{stat.st_size}|{stat.st_mtime_ns}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]


@dataclass
class TrackMetadata:
    """Cached analysis, cues, and stem status for a local audio track."""

    id: str
    title: str
    file_path: str
    duration: float
    bpm: float
    peaks: list[float] = field(default_factory=list)
    hot_cues: list[dict[str, Any]] = field(default_factory=list)
    stems_status: str = "not_split"
    key: str = ""
    beat_offset: float = 0.0
    sweet_spot_in: float | None = None
    sweet_spot_out: float | None = None

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> TrackMetadata:
        sweet_spot_in = data.get("sweet_spot_in")
        sweet_spot_out = data.get("sweet_spot_out")
        return cls(
            id=str(data["id"]),
            title=str(data["title"]),
            file_path=str(data["file_path"]),
            duration=float(data["duration"]),
            bpm=float(data["bpm"]),
            peaks=[float(v) for v in data.get("peaks", [])],
            hot_cues=[dict(cue) for cue in data.get("hot_cues", [])],
            stems_status=str(data.get("stems_status", "not_split")),
            key=str(data.get("key", "")),
            beat_offset=float(data.get("beat_offset", 0.0)),
            sweet_spot_in=float(sweet_spot_in) if sweet_spot_in is not None else None,
            sweet_spot_out=float(sweet_spot_out) if sweet_spot_out is not None else None,
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class MetadataStore:
    """Thread-safe JSON-backed metadata store persisted in `cache_dir / metadata.json`."""

    def __init__(self, cache_dir: Path | str) -> None:
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.cache_dir / "metadata.json"
        self._lock = threading.RLock()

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
        tmp_path = self.cache_dir / f".metadata.{os.getpid()}.{threading.get_ident()}.tmp"
        serialized = json.dumps(data, indent=2, ensure_ascii=False)
        tmp_path.write_text(serialized, encoding="utf-8")
        os.replace(tmp_path, self.db_path)

    def get(self, track_id: str) -> TrackMetadata | None:
        with self._lock:
            records = self._read_all()
            entry = records.get(track_id)
            return TrackMetadata.from_dict(entry) if entry is not None else None

    def upsert(self, meta: TrackMetadata) -> None:
        with self._lock:
            records = self._read_all()
            records[meta.id] = meta.to_dict()
            self._write_all(records)

    def upsert_many(self, metas: list[TrackMetadata]) -> None:
        if not metas:
            return
        with self._lock:
            records = self._read_all()
            for meta in metas:
                records[meta.id] = meta.to_dict()
            self._write_all(records)

    def list_all(self) -> list[TrackMetadata]:
        with self._lock:
            records = self._read_all()
            return [TrackMetadata.from_dict(entry) for entry in records.values()]

    def update_hot_cues(self, track_id: str, cues: list[dict[str, Any]]) -> TrackMetadata | None:
        with self._lock:
            records = self._read_all()
            entry = records.get(track_id)
            if entry is None:
                return None
            meta = TrackMetadata.from_dict(entry)
            meta.hot_cues = [dict(cue) for cue in cues]
            records[track_id] = meta.to_dict()
            self._write_all(records)
            return meta

    def update_sweet_spot(
        self,
        track_id: str,
        sweet_spot_in: float | None,
        sweet_spot_out: float | None,
    ) -> TrackMetadata | None:
        with self._lock:
            records = self._read_all()
            entry = records.get(track_id)
            if entry is None:
                return None
            meta = TrackMetadata.from_dict(entry)
            meta.sweet_spot_in = float(sweet_spot_in) if sweet_spot_in is not None else None
            meta.sweet_spot_out = float(sweet_spot_out) if sweet_spot_out is not None else None
            records[track_id] = meta.to_dict()
            self._write_all(records)
            return meta
