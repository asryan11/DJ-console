from __future__ import annotations

import os
import shutil
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from dj_server.analysis import ensure_ffmpeg_on_path
from dj_server.cache import MetadataStore
from dj_server.config import Settings, configure_cpu_threads

STEM_NAMES: tuple[str, ...] = ("vocals", "drums", "bass", "other")

SeparatorFn = Callable[[Path, Path, int], None]


class StemService:
    """Single-worker background queue for CPU-throttled Demucs stem separation."""

    def __init__(
        self,
        settings: Settings,
        store: MetadataStore,
        separator_fn: SeparatorFn | None = None,
    ) -> None:
        self.settings = settings
        self.store = store
        self._separator_fn: SeparatorFn = separator_fn or self._default_separator
        self._stems_root = self.settings.cache_dir / "stems"
        self._stems_root.mkdir(parents=True, exist_ok=True)
        configure_cpu_threads(self.settings.cpu_threads)

        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="stem-worker")
        self._lock = threading.RLock()
        self._states: dict[str, tuple[str, str | None]] = {}

    def _track_stem_dir(self, track_id: str) -> Path:
        return self._stems_root / track_id

    def _has_all_stems(self, track_id: str) -> bool:
        stem_dir = self._track_stem_dir(track_id)
        return all((stem_dir / f"{name}.wav").is_file() for name in STEM_NAMES)

    @staticmethod
    def _status_payload(track_id: str, status: str, error: str | None) -> dict[str, Any]:
        return {"track_id": track_id, "status": status, "error": error}

    def _update_store_status(self, track_id: str, status: str) -> None:
        track = self.store.get(track_id)
        if track is not None:
            track.stems_status = status
            self.store.upsert(track)

    def get_status(self, track_id: str) -> dict[str, Any]:
        """Return the current stem separation status for `track_id`."""
        track = self.store.get(track_id)
        if track is None:
            raise KeyError(f"Track not found: {track_id}")

        with self._lock:
            if track_id in self._states:
                status, error = self._states[track_id]
                if status == "ready" and not self._has_all_stems(track_id):
                    self._states.pop(track_id, None)
                    return self._status_payload(track_id, "not_split", None)
                return self._status_payload(track_id, status, error)

            if track.stems_status == "ready" and self._has_all_stems(track_id):
                return self._status_payload(track_id, "ready", None)
            if track.stems_status == "error":
                return self._status_payload(track_id, "error", None)
            return self._status_payload(track_id, "not_split", None)

    def enqueue(self, track_id: str) -> dict[str, Any]:
        """Queue stem separation for `track_id`, deduplicating active or cached jobs."""
        track = self.store.get(track_id)
        if track is None:
            raise KeyError(f"Track not found: {track_id}")

        with self._lock:
            current = self.get_status(track_id)
            if current["status"] == "ready" and self._has_all_stems(track_id):
                return current
            if current["status"] in ("queued", "splitting"):
                return current

            self._states[track_id] = ("queued", None)
            self._update_store_status(track_id, "queued")
            self._executor.submit(self._run_job, track_id)
            return self._status_payload(track_id, "queued", None)

    def get_stem_path(self, track_id: str, stem_name: str) -> Path | None:
        """Return the cached WAV path for `stem_name` if valid and present."""
        if stem_name not in STEM_NAMES:
            raise ValueError(f"Invalid stem name: {stem_name}")
        stem_path = self._track_stem_dir(track_id) / f"{stem_name}.wav"
        return stem_path if stem_path.is_file() else None

    def _run_job(self, track_id: str) -> None:
        track = self.store.get(track_id)
        if track is None:
            with self._lock:
                self._states[track_id] = ("error", f"Track not found: {track_id}")
            return

        src_path = Path(track.file_path)
        if not src_path.is_file():
            msg = f"Source audio file not found: {src_path}"
            with self._lock:
                self._states[track_id] = ("error", msg)
                self._update_store_status(track_id, "error")
            return

        with self._lock:
            self._states[track_id] = ("splitting", None)
            self._update_store_status(track_id, "splitting")

        staging_dir = self._stems_root / f".{track_id}.{os.getpid()}.{threading.get_ident()}.tmp"
        shutil.rmtree(staging_dir, ignore_errors=True)
        staging_dir.mkdir(parents=True, exist_ok=True)

        try:
            threads = max(1, int(self.settings.cpu_threads))
            self._separator_fn(src_path, staging_dir, threads)

            for name in STEM_NAMES:
                produced = staging_dir / f"{name}.wav"
                if not produced.is_file():
                    raise RuntimeError(f"Stem separation did not produce {name}.wav")

            final_dir = self._track_stem_dir(track_id)
            shutil.rmtree(final_dir, ignore_errors=True)
            final_dir.mkdir(parents=True, exist_ok=True)
            for name in STEM_NAMES:
                shutil.move(str(staging_dir / f"{name}.wav"), str(final_dir / f"{name}.wav"))

            with self._lock:
                self._states[track_id] = ("ready", None)
                self._update_store_status(track_id, "ready")
        except (Exception, SystemExit) as exc:
            msg = str(exc) or exc.__class__.__name__
            with self._lock:
                self._states[track_id] = ("error", msg)
                self._update_store_status(track_id, "error")
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)

    def _default_separator(self, src: Path, out_dir: Path, threads: int) -> None:
        import demucs.separate
        import torch

        ensure_ffmpeg_on_path(self.settings.cache_dir)
        effective_threads = max(1, int(threads))
        torch.set_num_threads(effective_threads)

        out_dir.mkdir(parents=True, exist_ok=True)
        tmp_demucs_out = out_dir / "_demucs_out"
        tmp_demucs_out.mkdir(parents=True, exist_ok=True)

        try:
            demucs.separate.main(
                [
                    "-n",
                    "htdemucs",
                    "--overlap",
                    "0.1",
                    "--jobs",
                    str(effective_threads),
                    "-o",
                    str(tmp_demucs_out),
                    str(src),
                ]
            )

            track_folder_name = src.name.rsplit(".", 1)[0]
            expected_dir = tmp_demucs_out / "htdemucs" / track_folder_name
            for name in STEM_NAMES:
                candidate = expected_dir / f"{name}.wav"
                if not candidate.is_file():
                    matches = list(tmp_demucs_out.rglob(f"{name}.wav"))
                    if not matches:
                        raise RuntimeError(f"Demucs did not produce {name}.wav")
                    candidate = matches[0]
                shutil.move(str(candidate), str(out_dir / f"{name}.wav"))
        finally:
            shutil.rmtree(tmp_demucs_out, ignore_errors=True)

    def shutdown(self, wait: bool = True) -> None:
        """Shut down the background stem separation worker pool."""
        self._executor.shutdown(wait=wait)
