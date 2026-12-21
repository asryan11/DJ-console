from __future__ import annotations

import logging
import os
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

from dj_server.analysis import analyze_audio_details
from dj_server.cache import MetadataStore, TrackMetadata, compute_track_id
from dj_server.config import SUPPORTED_EXTENSIONS, Settings

logger = logging.getLogger(__name__)

_INVALID_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def _sanitize_upload_filename(filename: str) -> tuple[str, str, str]:
    """Return `(clean_name, stem, lower_suffix)` or raise `ValueError` if invalid."""
    raw_name = PurePosixPath((filename or "").replace("\\", "/")).name.strip()
    clean_name = _INVALID_FILENAME_CHARS_RE.sub("", raw_name).strip()
    if not clean_name or clean_name in {".", ".."}:
        raise ValueError("Uploaded filename is missing or invalid.")

    parsed = Path(clean_name)
    suffix = parsed.suffix.lower()
    stem = parsed.stem.strip()
    if suffix not in SUPPORTED_EXTENSIONS:
        raise ValueError(f"Unsupported audio format: {suffix or '<none>'}")
    if not stem or stem in {".", ".."}:
        raise ValueError("Uploaded filename must have a valid base name.")

    return f"{stem}{suffix}", stem, suffix


class LibraryService:
    """Scans local music folders and ingests uploaded audio tracks into the metadata cache."""

    def __init__(self, settings: Settings, store: MetadataStore) -> None:
        self.settings = settings
        self.store = store
        self.settings.cache_dir.mkdir(parents=True, exist_ok=True)
        self.settings.upload_dir.mkdir(parents=True, exist_ok=True)

    def scan_folders(self, folders: list[Path] | None = None) -> list[TrackMetadata]:
        """Recursively scan folders for supported audio files, caching newly analyzed tracks."""
        target_folders = folders or self.settings.music_dirs
        discovered_paths: list[Path] = []
        seen_paths: set[Path] = set()

        for raw_folder in target_folders:
            try:
                folder = Path(raw_folder).expanduser().resolve()
                is_dir = folder.is_dir()
            except OSError as exc:
                logger.warning("Skipping inaccessible music folder %s: %s", raw_folder, exc)
                continue
            if not is_dir:
                logger.warning("Skipping non-existent music folder: %s", folder)
                continue

            def _on_walk_error(exc: OSError) -> None:
                logger.warning("Skipping unreadable directory during scan: %s", exc)

            folder_candidates: list[Path] = []
            for root, dirnames, filenames in os.walk(folder, onerror=_on_walk_error):
                dirnames.sort(key=str.lower)
                for name in sorted(filenames, key=str.lower):
                    candidate = Path(root) / name
                    if candidate.suffix.lower() not in SUPPORTED_EXTENSIONS:
                        continue
                    try:
                        if not candidate.is_file():
                            continue
                        resolved = candidate.resolve()
                    except OSError as exc:
                        logger.warning("Skipping inaccessible audio entry %s: %s", candidate, exc)
                        continue
                    if resolved not in seen_paths:
                        seen_paths.add(resolved)
                        folder_candidates.append(resolved)

            folder_candidates.sort(key=lambda p: str(p).lower())
            discovered_paths.extend(folder_candidates)

        results_by_index: list[TrackMetadata | None] = [None] * len(discovered_paths)
        pending_items: list[tuple[int, str, Path]] = []
        seen_ids: set[str] = set()

        for idx, file_path in enumerate(discovered_paths):
            try:
                track_id = compute_track_id(file_path)
            except OSError as exc:
                logger.warning("Skipping unreadable audio file %s: %s", file_path, exc)
                continue

            if track_id in seen_ids:
                continue
            seen_ids.add(track_id)

            existing = self.store.get(track_id)
            if existing is not None:
                results_by_index[idx] = existing
                continue

            pending_items.append((idx, track_id, file_path))

        def _analyze_entry(item: tuple[int, str, Path]) -> tuple[int, TrackMetadata | None]:
            idx, track_id, file_path = item
            try:
                analysis = analyze_audio_details(file_path, num_peaks=480)
            except Exception as exc:
                logger.warning("Skipping corrupt or undecodable audio file %s: %s", file_path, exc)
                return idx, None
            return idx, TrackMetadata(
                id=track_id,
                title=file_path.stem,
                file_path=str(file_path),
                duration=analysis.duration,
                bpm=analysis.bpm,
                peaks=analysis.peaks,
                key=analysis.key,
                beat_offset=analysis.beat_offset,
                sweet_spot_in=analysis.sweet_spot_in,
                sweet_spot_out=analysis.sweet_spot_out,
            )

        new_tracks: list[TrackMetadata] = []
        if pending_items:
            workers = min(4, len(pending_items), os.cpu_count() or 2)
            with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
                for idx, meta in pool.map(_analyze_entry, pending_items):
                    if meta is not None:
                        results_by_index[idx] = meta
                        new_tracks.append(meta)
            self.store.upsert_many(new_tracks)

        return [meta for meta in results_by_index if meta is not None]

    def ingest_upload(self, filename: str, data: bytes) -> TrackMetadata:
        """Validate, store, analyze, and cache an uploaded audio file."""
        clean_name, stem, suffix = _sanitize_upload_filename(filename)
        if not data:
            raise ValueError("Uploaded audio file is empty.")

        upload_dir = self.settings.upload_dir.resolve()
        upload_dir.mkdir(parents=True, exist_ok=True)
        tmp_path = upload_dir / f".upload_{uuid.uuid4().hex}{suffix}"

        try:
            tmp_path.write_bytes(data)
            try:
                analysis = analyze_audio_details(tmp_path, num_peaks=480)
            except Exception as exc:
                raise ValueError(f"Invalid or corrupt audio file: {clean_name}") from exc

            dest_path = upload_dir / clean_name
            if dest_path.exists():
                dest_path = upload_dir / f"{stem}_{uuid.uuid4().hex[:8]}{suffix}"

            os.replace(tmp_path, dest_path)
        finally:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)

        resolved_dest = dest_path.resolve()
        track_id = compute_track_id(resolved_dest)
        meta = TrackMetadata(
            id=track_id,
            title=stem,
            file_path=str(resolved_dest),
            duration=analysis.duration,
            bpm=analysis.bpm,
            peaks=analysis.peaks,
            key=analysis.key,
            beat_offset=analysis.beat_offset,
            sweet_spot_in=analysis.sweet_spot_in,
            sweet_spot_out=analysis.sweet_spot_out,
        )
        self.store.upsert(meta)
        return meta
