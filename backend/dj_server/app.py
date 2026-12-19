from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from dj_server.cache import MetadataStore
from dj_server.config import Settings, get_settings
from dj_server.library import LibraryService

FRONTEND_DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"

ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]

AUDIO_MIME_TYPES: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
}


class ScanRequest(BaseModel):
    folders: list[str] | None = None


class CuesUpdateRequest(BaseModel):
    hot_cues: list[dict[str, Any]]


def _guess_audio_mime_type(file_path: Path) -> str:
    suffix = file_path.suffix.lower()
    if suffix in AUDIO_MIME_TYPES:
        return AUDIO_MIME_TYPES[suffix]
    guessed, _ = mimetypes.guess_type(str(file_path))
    return guessed or "application/octet-stream"


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the FastAPI application for the local DJ console."""
    resolved_settings = settings or get_settings()
    resolved_settings.cache_dir.mkdir(parents=True, exist_ok=True)
    resolved_settings.upload_dir.mkdir(parents=True, exist_ok=True)

    store = MetadataStore(resolved_settings.cache_dir)
    library = LibraryService(resolved_settings, store)

    application = FastAPI(title="Local DJ Console API")
    application.state.settings = resolved_settings
    application.state.store = store
    application.state.library = library

    application.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @application.get("/api/tracks")
    async def list_tracks() -> list[dict[str, Any]]:
        return [track.to_dict() for track in store.list_all()]

    @application.post("/api/tracks/scan")
    async def scan_tracks(payload: ScanRequest | None = Body(default=None)) -> list[dict[str, Any]]:
        folders = [Path(folder) for folder in payload.folders] if payload and payload.folders is not None else None
        tracks = await run_in_threadpool(library.scan_folders, folders)
        return [track.to_dict() for track in tracks]

    @application.post("/api/tracks/upload")
    async def upload_track(file: UploadFile = File(...)) -> dict[str, Any]:
        data = await file.read()
        try:
            track = await run_in_threadpool(library.ingest_upload, file.filename or "", data)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return track.to_dict()

    @application.get("/api/tracks/{track_id}/audio")
    async def get_track_audio(track_id: str) -> FileResponse:
        track = store.get(track_id)
        if track is None:
            raise HTTPException(status_code=404, detail="Track not found")

        audio_path = Path(track.file_path)
        if not audio_path.is_file():
            raise HTTPException(status_code=404, detail="Audio file not found")

        return FileResponse(path=audio_path, media_type=_guess_audio_mime_type(audio_path))

    @application.patch("/api/tracks/{track_id}/cues")
    async def update_track_cues(track_id: str, payload: CuesUpdateRequest) -> dict[str, Any]:
        updated = store.update_hot_cues(track_id, payload.hot_cues)
        if updated is None:
            raise HTTPException(status_code=404, detail="Track not found")
        return updated.to_dict()

    if FRONTEND_DIST_DIR.is_dir():
        application.mount("/", StaticFiles(directory=str(FRONTEND_DIST_DIR), html=True), name="frontend")

    return application


app = create_app()
