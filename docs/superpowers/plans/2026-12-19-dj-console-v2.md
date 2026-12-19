# PulseDeck DJ Console v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Musical Key & Downbeat Detection, Beat-Grid Phase Sync / Beat Jump / Pitch Nudge, Live Set Recording (`REC`), Batch "Split All Stems", and Persistent Sampler Hooks to PulseDeck.

**Architecture:** Extend `analysis.py` and `cache.py` with backward-compatible `key` and `beat_offset` metadata, add `/api/sampler/pads*` endpoints in `app.py` backed by `.djcache/sampler/`, add `MediaRecorder` recording in `AudioEngine.ts` + WAV serialization for sampler persistence, and wire the new controls into `Deck.tsx`, `WaveformCanvas.tsx`, `TopBar.tsx`, `CrateLibrary.tsx`, and `App.tsx`.

**Tech Stack:** Python 3.12 (FastAPI, Librosa, SoundFile, NumPy), React 18, TypeScript, Web Audio API, Vitest, Pytest.

**Spec:** [2026-12-19-dj-console-v2-design.md](file:///c:/Users/KIIT/OneDrive/img/Documents/DJ%20console/docs/superpowers/specs/2026-12-19-dj-console-v2-design.md)

## Global Constraints
- Backward-compatible with existing `.djcache/metadata.json` (missing `key` / `beat_offset` default cleanly).
- Runs completely locally and offline on Windows.
- Strict TypeScript (`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`).

---

### Task 10: Backend Key & Downbeat Detection + Sampler Persistence API

**Files:**
- Modify: `backend/dj_server/cache.py`
- Modify: `backend/dj_server/analysis.py`
- Modify: `backend/dj_server/library.py`
- Modify: `backend/dj_server/app.py`
- Create: `backend/dj_server/sampler_store.py`
- Modify: `backend/tests/test_cache.py`, `backend/tests/test_analysis.py`
- Create: `backend/tests/test_sampler_store.py`

**Interfaces:**
- `TrackMetadata` gains `key: str = ""` and `beat_offset: float = 0.0` (backward-compatible `from_dict`).
- `analyze_audio_file(file_path, num_peaks=1200)` keeps existing signature OR returns a dataclass/4-tuple; to preserve existing callers/tests cleanly, add `analyze_audio_details(file_path: Path, num_peaks: int = 1200) -> AudioAnalysisResult` (`duration`, `bpm`, `peaks`, `key`, `beat_offset`) and have `analyze_audio_file` delegate to it!
- `SamplerStore(cache_dir: Path)` with `list_pads() -> list[dict]`, `save_pad(pad_index: int, audio_bytes: bytes, meta: dict) -> dict`, `delete_pad(pad_index: int) -> None`, `get_pad_audio(pad_index: int) -> Path | None`.
- Endpoints in `app.py`: `GET /api/sampler/pads`, `PUT /api/sampler/pads/{pad_index}` (multipart `file` + JSON/form metadata), `GET /api/sampler/pads/{pad_index}/audio`, `DELETE /api/sampler/pads/{pad_index}`.

- [ ] **Step 1: Write failing tests** for `AudioAnalysisResult` (Camelot key format + `beat_offset >= 0`), legacy `metadata.json` without `key`/`beat_offset`, and `SamplerStore` + `/api/sampler/pads*` endpoints.
- [ ] **Step 2: Run tests to confirm RED** (`backend\.venv\Scripts\python.exe -m pytest backend\tests -v`).
- [ ] **Step 3: Implement `key` + `beat_offset` analysis, `MetadataStore` compatibility, `SamplerStore`, and FastAPI routes**.
- [ ] **Step 4: Run tests to confirm GREEN** (`backend\.venv\Scripts\python.exe -m pytest backend\tests -v`) and commit.

---

### Task 11: Frontend Audio Recording (`REC`), Phase Sync Math & Sampler WAV Serialization

**Files:**
- Modify: `frontend/src/types/dj.ts` (`TrackInfo` adds `key?: string; beat_offset?: number`)
- Modify: `frontend/src/audio/math.ts` (add `phaseAlignedSeekTime(targetCurrentTime, targetBpm, targetBeatOffset, sourceCurrentTime, sourceBpm, sourceBeatOffset, duration) -> number` and `audioBufferToWav(buffer: AudioBuffer) -> Blob`)
- Modify: `frontend/src/api/client.ts` (add `fetchSavedPads`, `saveSamplerPad`, `deleteSamplerPad`, `samplerPadAudioUrl`)
- Modify: `frontend/src/audio/AudioEngine.ts` (add `startRecording()`, `stopRecording(): Promise<Blob | null>`, `isRecording(): boolean` via `MediaStreamAudioDestinationNode` + `MediaRecorder`)
- Modify: `frontend/src/audio/SamplerEngine.ts` (add `loadSavedPads()` and auto-persist on `captureFromDeck`/`loadFileToPad`/`clearPad`/`setPadOptions`)
- Modify: `frontend/src/tests/math.test.ts`, `frontend/src/tests/api.test.ts`, `frontend/src/tests/sampler.test.ts`

- [ ] **Step 1: Write failing tests** for `phaseAlignedSeekTime`, `audioBufferToWav` (valid RIFF/WAVE header), and sampler API client helpers.
- [ ] **Step 2: Run `npx vitest run` to confirm RED**.
- [ ] **Step 3: Implement math, API client, `AudioEngine` recording, and `SamplerEngine` persistence**.
- [ ] **Step 4: Run `npx vitest run` and `npx tsc --noEmit` to confirm GREEN**, and commit.

---

### Task 12: UI Upgrades (Key Badges, Beat Jump, Nudge, Phase Sync, REC Button & Split All Stems)

**Files:**
- Modify: `frontend/src/components/WaveformCanvas.tsx` (anchor beat grid ticks to `track.beat_offset ?? 0`)
- Modify: `frontend/src/components/Deck.tsx` (display `track.key` badge, `-4 / -1 / +1 / +4` Beat Jump buttons, momentary `- / +` Pitch Nudge buttons)
- Modify: `frontend/src/components/TopBar.tsx` (add `REC` toggle button with live `MM:SS` timer and auto-download on stop)
- Modify: `frontend/src/components/CrateLibrary.tsx` (show `Key` column/badge and **"Split All"** button)
- Modify: `frontend/src/App.tsx` (wire Beat Jump, Nudge, Phase Sync, Recording, Batch Split All, and `loadSavedPads()` on audio init)
- Modify: `frontend/src/index.css`

- [ ] **Step 1: Implement all UI upgrades cleanly**.
- [ ] **Step 2: Run `cd frontend; npx tsc --noEmit; npx vitest run; npm run build` and `backend\.venv\Scripts\python.exe -m pytest backend\tests -v`**.
- [ ] **Step 3: Commit on `feat/dj-console`**.
