from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
import math
import mimetypes
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from dj_server.cache import MetadataStore
from dj_server.config import Settings, get_settings
from dj_server.library import LibraryService
from dj_server.requests_store import GuestRequestStore
from dj_server.sampler_store import SamplerStore
from dj_server.stems import STEM_NAMES, StemService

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


class SweetSpotUpdateRequest(BaseModel):
    sweet_spot_in: float | None = None
    sweet_spot_out: float | None = None


class GuestRequestCreate(BaseModel):
    track_id: str
    guest_name: str = "Guest"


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
    stems = StemService(resolved_settings, store)
    sampler = SamplerStore(resolved_settings.cache_dir)
    requests = GuestRequestStore()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        try:
            yield
        finally:
            app.state.stems.shutdown(wait=False)

    application = FastAPI(title="Local DJ Console API", lifespan=lifespan)
    application.state.settings = resolved_settings
    application.state.store = store
    application.state.library = library
    application.state.stems = stems
    application.state.sampler = sampler
    application.state.requests = requests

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

        return FileResponse(
            path=audio_path,
            media_type=_guess_audio_mime_type(audio_path),
            headers={"Cache-Control": "private, max-age=3600"},
        )

    @application.patch("/api/tracks/{track_id}/cues")
    async def update_track_cues(track_id: str, payload: CuesUpdateRequest) -> dict[str, Any]:
        updated = store.update_hot_cues(track_id, payload.hot_cues)
        if updated is None:
            raise HTTPException(status_code=404, detail="Track not found")
        return updated.to_dict()

    @application.patch("/api/tracks/{track_id}/sweet-spot")
    async def update_track_sweet_spot(
        track_id: str, payload: SweetSpotUpdateRequest
    ) -> dict[str, Any]:
        for value in (payload.sweet_spot_in, payload.sweet_spot_out):
            if value is not None and (not math.isfinite(value) or value < 0):
                raise HTTPException(
                    status_code=400,
                    detail="Sweet spot timestamps must be non-negative",
                )
        updated = store.update_sweet_spot(
            track_id, payload.sweet_spot_in, payload.sweet_spot_out
        )
        if updated is None:
            raise HTTPException(status_code=404, detail="Track not found")
        return updated.to_dict()

    @application.post("/api/tracks/{track_id}/stems")
    async def enqueue_track_stems(track_id: str) -> JSONResponse:
        try:
            status = stems.enqueue(track_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Track not found") from exc
        status_code = 200 if status["status"] == "ready" else 202
        return JSONResponse(content=status, status_code=status_code)

    @application.get("/api/tracks/{track_id}/stems/status")
    async def get_track_stems_status(track_id: str) -> dict[str, Any]:
        try:
            return stems.get_status(track_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Track not found") from exc

    @application.get("/api/tracks/{track_id}/stems/{stem_name}")
    async def get_track_stem_audio(track_id: str, stem_name: str) -> FileResponse:
        if stem_name not in STEM_NAMES:
            raise HTTPException(status_code=400, detail=f"Invalid stem name: {stem_name}")
        if store.get(track_id) is None:
            raise HTTPException(status_code=404, detail="Track not found")
        stem_path = stems.get_stem_path(track_id, stem_name)
        if stem_path is None:
            raise HTTPException(status_code=404, detail="Stem file not found")
        return FileResponse(
            path=stem_path,
            media_type="audio/wav",
            headers={"Cache-Control": "private, max-age=3600"},
        )

    @application.get("/api/sampler/pads")
    async def list_sampler_pads() -> list[dict[str, Any]]:
        return sampler.list_pads()

    @application.put("/api/sampler/pads/{pad_index}")
    async def save_sampler_pad(
        pad_index: int,
        file: UploadFile = File(...),
        label: str = Form(...),
        loop: bool = Form(False),
        bpm_sync: bool = Form(False),
        original_bpm: float | None = Form(None),
        source_type: str = Form("capture"),
    ) -> dict[str, Any]:
        data = await file.read()
        meta = {
            "label": label,
            "loop": loop,
            "bpm_sync": bpm_sync,
            "original_bpm": original_bpm,
            "source_type": source_type,
        }
        try:
            return await run_in_threadpool(sampler.save_pad, pad_index, data, meta)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @application.get("/api/sampler/pads/{pad_index}/audio")
    async def get_sampler_pad_audio(pad_index: int) -> FileResponse:
        audio_path = sampler.get_pad_audio(pad_index)
        if audio_path is None:
            raise HTTPException(status_code=404, detail="Sampler pad audio not found")
        return FileResponse(path=audio_path, media_type="audio/wav")

    @application.delete("/api/sampler/pads/{pad_index}")
    async def delete_sampler_pad(pad_index: int) -> dict[str, bool]:
        try:
            await run_in_threadpool(sampler.delete_pad, pad_index)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"deleted": True}

    @application.get("/api/requests")
    async def list_guest_requests() -> list[dict[str, Any]]:
        return requests.list_requests()

    @application.post("/api/requests")
    async def create_guest_request(payload: GuestRequestCreate) -> dict[str, Any]:
        track = store.get(payload.track_id)
        if track is None:
            raise HTTPException(status_code=404, detail="Track not found")
        return requests.add_request(track.id, track.title, payload.guest_name)

    @application.post("/api/requests/{req_id}/upvote")
    async def upvote_guest_request(req_id: str) -> dict[str, Any]:
        updated = requests.upvote(req_id)
        if updated is None:
            raise HTTPException(status_code=404, detail="Request not found")
        return updated

    @application.delete("/api/requests/{req_id}")
    async def dismiss_guest_request(req_id: str) -> dict[str, bool]:
        if not requests.dismiss(req_id):
            raise HTTPException(status_code=404, detail="Request not found")
        return {"dismissed": True}

    if FRONTEND_DIST_DIR.is_dir():
        application.mount("/", StaticFiles(directory=str(FRONTEND_DIST_DIR), html=True), name="frontend")

    return application


app = create_app()
