# DJ Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a free, offline-capable, club-style DJ console for Windows with two Web Audio mixing decks, live AI vocal/beat stem separation, headphone pre-cueing, an 8-pad hype sampler (including live deck hook capture), and a one-click launcher.

**Architecture:** A React + TypeScript + Web Audio API frontend served on `localhost:8000` handles zero-latency mixing, scrolling Canvas waveforms, 3-band EQ, filters, Echo/Reverb FX, hot cues, loops, headphone cueing, and the 8-pad sampler. A local Python FastAPI backend (running in a Python 3.12 virtualenv) handles local folder scanning, BPM/waveform peak analysis, persistent `.djcache` metadata, and CPU-throttled background `demucs` stem separation.

**Tech Stack:** Python 3.12, FastAPI, Uvicorn, Demucs (`htdemucs`), Librosa, SoundFile, `imageio-ffmpeg`, React 18, TypeScript, Vite, Web Audio API, Vitest, Pytest.

**Spec:** [2026-12-19-dj-console-design.md](file:///c:/Users/KIIT/OneDrive/img/Documents/DJ%20console/docs/superpowers/specs/2026-12-19-dj-console-design.md)

## Global Constraints

- Runs completely locally and offline on Windows (`11th Gen Intel Core i7-1165G7`, 8 logical processors, integrated `Intel Iris Xe` — CPU-only for stem separation).
- Supported local audio formats: `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`.
- `ffmpeg` is not on system `PATH`; backend must provide `ffmpeg` via `imageio-ffmpeg` (or bundled binary) without requiring manual user installation.
- Backend Python environment must use `py -3.12` (available at `C:\Python312\python.exe`) for reliable `torch`/`demucs`/`librosa` wheel compatibility.
- Background stem separation must throttle CPU threads (`TORCH_NUM_THREADS=3`, `OMP_NUM_THREADS=3`, `max_workers=1`) so live browser audio never stutters.
- Single-click Windows launcher (`start.bat`) must start the server and open the console in the browser without requiring terminal commands at party time.

## Review Focus

- **Corrupt or unsupported audio files** dropped into the library or uploaded: backend rejects invalid files with HTTP 400/422 JSON error and UI displays a non-blocking toast without breaking the crate.
- **Unicode, spaces, or special characters in song filenames**: all track IDs use content/path hashes in URLs (never raw filenames in route segments) and `Content-Disposition` / `urllib.parse` handle Unicode cleanly.
- **Browser `AudioContext` autoplay policy**: every user transport action (`play`, `cue`, `triggerPad`) awaits `audioContext.resume()` before scheduling playback.
- **Splitting stems on a track currently playing on a deck**: live playback continues uninterrupted; once finished, deck shows `Stems Ready — Reload Stems` rather than glitching mid-beat.
- **Secondary headphone device missing or `setSinkId` unsupported**: `AudioEngine` catches device errors and falls back to `Single Output` with a visible status notice.

---

## File Structure

```text
DJ console/
├── setup.bat                          # One-time Windows setup (Python 3.12 venv + npm build)
├── start.bat                          # One-click party launcher (starts FastAPI + opens browser)
├── backend/
│   ├── requirements.txt
│   ├── dj_server/
│   │   ├── __init__.py
│   │   ├── config.py                  # Paths (.djcache, uploads, music folders), CPU thread caps
│   │   ├── cache.py                   # Track ID hashing, JSON metadata & hot cue persistence
│   │   ├── analysis.py                # Waveform peaks + BPM detection + ffmpeg path setup
│   │   ├── library.py                 # Folder scanning, upload validation, track listing
│   │   ├── stems.py                   # Background Demucs 4-stem queue & status store
│   │   └── app.py                     # FastAPI routes + static frontend serving
│   └── tests/
│       ├── conftest.py                # Synthetic WAV fixture generator
│       ├── test_cache.py
│       ├── test_analysis.py
│       ├── test_library.py
│       └── test_stems.py
└── frontend/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── index.html
    └── src/
        ├── types/dj.ts                # Track, StemStatus, HotCue, DeckState, SamplerPad types
        ├── api/client.ts              # Typed fetch wrapper for backend endpoints
        ├── audio/
        │   ├── AudioEngine.ts         # Master AudioContext, limiter, Headphone Cue bus (Dual/SplitMono)
        │   ├── DeckAudio.ts           # Multi-stem/single-mix Web Audio graph, 3-band EQ, FX, Loop, Cue
        │   ├── SamplerEngine.ts       # 8-pad sampler, built-in SFX synthesis, Deck-to-Pad capture
        │   └── math.ts                # Equal-power crossfader, BPM sync ratio, filter curve math
        ├── components/
        │   ├── TopBar.tsx             # Master meter, Headphone output mode, Shortcuts help
        │   ├── Deck.tsx               # Transport, Pitch/Sync, Hot Cues, Auto-Loop, Stem controls
        │   ├── WaveformCanvas.tsx     # 60fps scrolling waveform + overview bar + cue flags
        │   ├── Mixer.tsx              # Channel faders, 3-band EQ + Kill, Filter, FX, Cue/Master, Crossfader
        │   ├── SamplerBank.tsx        # 8 Hype Sampler pads + Capture from A/B controls
        │   └── CrateLibrary.tsx       # Music folder picker, drag-drop upload, search, Split Stems actions
        ├── App.tsx
        └── tests/
            ├── math.test.ts
            ├── sampler.test.ts
            └── api.test.ts
```

---

### Task 1: Backend Environment, Config & Track Cache

**Files:**
- Create: `backend/requirements.txt`
- Create: `backend/dj_server/__init__.py`
- Create: `backend/dj_server/config.py`
- Create: `backend/dj_server/cache.py`
- Create: `backend/tests/conftest.py`
- Create: `backend/tests/test_cache.py`

**Interfaces:**
- Produces in `config.py`: `SUPPORTED_EXTENSIONS: tuple[str, ...]`, `Settings` dataclass (`cache_dir: Path`, `upload_dir: Path`, `music_dirs: list[Path]`, `cpu_threads: int`), `get_settings() -> Settings`.
- Produces in `cache.py`: `compute_track_id(file_path: Path) -> str`, `TrackMetadata` dataclass (`id`, `title`, `file_path`, `duration`, `bpm`, `peaks`, `hot_cues`, `stems_status`), `MetadataStore` with `get(track_id: str) -> TrackMetadata | None`, `upsert(meta: TrackMetadata) -> None`, `list_all() -> list[TrackMetadata]`, `update_hot_cues(track_id: str, cues: list[dict]) -> TrackMetadata | None`.

- [ ] **Step 1: Create Python 3.12 virtualenv and `backend/requirements.txt`**

Create `backend/requirements.txt` with `fastapi`, `uvicorn[standard]`, `python-multipart`, `librosa`, `soundfile`, `numpy`, `scipy`, `demucs`, `torch`, `torchaudio`, `imageio-ffmpeg`, `pytest`, `httpx`.
Run: `py -3.12 -m venv backend\.venv; backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt`
Expected: All packages install cleanly in `backend\.venv`.

- [ ] **Step 2: Write the failing test in `backend/tests/test_cache.py`**

```python
from pathlib import Path
from dj_server.cache import MetadataStore, TrackMetadata, compute_track_id

def test_track_id_is_deterministic_and_handles_unicode(tmp_path: Path):
    song = tmp_path / "Bolly Mix 🔥 (2026).mp3"
    song.write_bytes(b"fake-audio-bytes-12345")
    id1 = compute_track_id(song)
    id2 = compute_track_id(song)
    assert id1 == id2
    assert id1.isalnum()

def test_metadata_store_roundtrip_and_hot_cues(tmp_path: Path):
    store = MetadataStore(tmp_path / "cache")
    meta = TrackMetadata(
        id="abc123", title="Test Track", file_path=str(tmp_path / "a.wav"),
        duration=120.5, bpm=128.0, peaks=[0.1, 0.8], hot_cues=[], stems_status="not_split"
    )
    store.upsert(meta)
    updated = store.update_hot_cues("abc123", [{"slot": 0, "time": 16.2, "label": "Hook", "color": "#ff3b30"}])
    assert updated is not None
    assert updated.hot_cues[0]["label"] == "Hook"
    assert store.get("abc123").bpm == 128.0
```

- [ ] **Step 3: Run test to verify it fails**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_cache.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'dj_server'`.

- [ ] **Step 4: Implement `backend/dj_server/config.py`, `backend/dj_server/cache.py`, and `backend/tests/conftest.py`**

Implement `Settings`, `get_settings()`, `compute_track_id(file_path: Path) -> str` (SHA-256 of resolved path + size + mtime, first 16 hex chars), and JSON-backed `MetadataStore` in `cache_dir / "metadata.json"` with thread-safe locking. Also create `backend/tests/conftest.py` with a `sample_wav(tmp_path)` fixture generating a 2-second 120 BPM click/sine WAV via `soundfile`.

- [ ] **Step 5: Run test to verify it passes**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_cache.py -v`
Expected: PASS (2 passed).

---

### Task 2: Audio Analysis (BPM, Peaks & Bundled FFmpeg)

**Files:**
- Create: `backend/dj_server/analysis.py`
- Create: `backend/tests/test_analysis.py`

**Interfaces:**
- Consumes: `Settings` from `config.py`.
- Produces in `analysis.py`: `ensure_ffmpeg_on_path() -> str`, `analyze_audio_file(file_path: Path, num_peaks: int = 1200) -> tuple[float, float, list[float]]` returning `(duration_seconds, bpm, normalized_peaks)`.

- [ ] **Step 1: Write the failing test in `backend/tests/test_analysis.py`**

```python
from pathlib import Path
from dj_server.analysis import analyze_audio_file, ensure_ffmpeg_on_path

def test_ensure_ffmpeg_returns_executable_path():
    exe = ensure_ffmpeg_on_path()
    assert Path(exe).exists()

def test_analyze_audio_file_returns_duration_bpm_and_peaks(sample_wav: Path):
    duration, bpm, peaks = analyze_audio_file(sample_wav, num_peaks=200)
    assert 1.9 <= duration <= 2.1
    assert 60.0 <= bpm <= 200.0
    assert len(peaks) == 200
    assert all(0.0 <= p <= 1.0 for p in peaks)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_analysis.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'dj_server.analysis'`.

- [ ] **Step 3: Implement `backend/dj_server/analysis.py`**

Use `imageio_ffmpeg.get_ffmpeg_exe()` to locate the bundled `ffmpeg` executable and prepend its directory to `os.environ["PATH"]` (plus set `AUDIOREAD_FFMPEG_EXE` / `FFMPEG_BINARY`). Load audio mono at `22050` Hz via `librosa.load` (with `soundfile` fast-path for WAV/FLAC), compute duration, estimate BPM via `librosa.beat.beat_track` (defaulting to `120.0` if silent/short), and downsample absolute amplitude envelope into `num_peaks` values normalized `[0.0, 1.0]`.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_analysis.py -v`
Expected: PASS (2 passed).

---

### Task 3: Library Scanner & FastAPI Endpoints

**Files:**
- Create: `backend/dj_server/library.py`
- Create: `backend/dj_server/app.py`
- Create: `backend/tests/test_library.py`

**Interfaces:**
- Consumes: `Settings`, `MetadataStore`, `compute_track_id`, `analyze_audio_file`.
- Produces in `library.py`: `LibraryService(settings: Settings, store: MetadataStore)` with `scan_folders(folders: list[Path] | None = None) -> list[TrackMetadata]`, `ingest_upload(filename: str, data: bytes) -> TrackMetadata` (raises `ValueError` on unsupported/corrupt audio).
- Produces in `app.py`: `create_app(settings: Settings | None = None) -> FastAPI` exposing `GET /api/health`, `GET /api/tracks`, `POST /api/tracks/scan`, `POST /api/tracks/upload`, `GET /api/tracks/{track_id}/audio`, `PATCH /api/tracks/{track_id}/cues`, and static file serving for `frontend/dist` when present.

- [ ] **Step 1: Write the failing test in `backend/tests/test_library.py`**

```python
from pathlib import Path
from fastapi.testclient import TestClient
from dj_server.app import create_app
from dj_server.config import Settings

def test_scan_and_upload_valid_and_reject_corrupt(tmp_path: Path, sample_wav: Path):
    music_dir = tmp_path / "music"
    music_dir.mkdir()
    (music_dir / "party track 🎵.wav").write_bytes(sample_wav.read_bytes())
    settings = Settings(cache_dir=tmp_path / "cache", upload_dir=tmp_path / "uploads", music_dirs=[music_dir], cpu_threads=2)
    client = TestClient(create_app(settings))

    res = client.post("/api/tracks/scan", json={"folders": [str(music_dir)]})
    assert res.status_code == 200
    tracks = res.json()
    assert len(tracks) == 1
    assert tracks[0]["title"] == "party track 🎵"

    bad = client.post("/api/tracks/upload", files={"file": ("broken.mp3", b"not-audio", "audio/mpeg")})
    assert bad.status_code == 400
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_library.py -v`
Expected: FAIL with `ModuleNotFoundError`.

- [ ] **Step 3: Implement `backend/dj_server/library.py` and `backend/dj_server/app.py`**

Implement `LibraryService` (validating extension against `SUPPORTED_EXTENSIONS` and verifying decodability via `analyze_audio_file` before adding to `MetadataStore`). Implement `create_app()` with CORS enabled for local dev (`localhost:5173` and `localhost:8000`), `FileResponse` with proper MIME types for `/api/tracks/{track_id}/audio`, and `StaticFiles` fallback for `frontend/dist`.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_library.py -v`
Expected: PASS (1 passed).

---

### Task 4: Background CPU-Throttled Stem Separation Queue

**Files:**
- Create: `backend/dj_server/stems.py`
- Modify: `backend/dj_server/app.py` (wire stem endpoints)
- Create: `backend/tests/test_stems.py`

**Interfaces:**
- Consumes: `Settings`, `MetadataStore`, `ensure_ffmpeg_on_path`.
- Produces in `stems.py`: `STEM_NAMES = ("vocals", "drums", "bass", "other")`, `StemService(settings: Settings, store: MetadataStore, separator_fn=None)` with `enqueue(track_id: str) -> dict`, `get_status(track_id: str) -> dict`, `get_stem_path(track_id: str, stem_name: str) -> Path | None`.
- Endpoints in `app.py`: `POST /api/tracks/{track_id}/stems`, `GET /api/tracks/{track_id}/stems/status`, `GET /api/tracks/{track_id}/stems/{stem_name}`.

- [ ] **Step 1: Write the failing test in `backend/tests/test_stems.py`**

```python
import time
from pathlib import Path
from dj_server.cache import MetadataStore, TrackMetadata
from dj_server.config import Settings
from dj_server.stems import STEM_NAMES, StemService

def test_stem_queue_separates_and_caches_stems(tmp_path: Path, sample_wav: Path):
    settings = Settings(cache_dir=tmp_path / "cache", upload_dir=tmp_path / "uploads", music_dirs=[], cpu_threads=2)
    store = MetadataStore(settings.cache_dir)
    store.upsert(TrackMetadata(id="t1", title="S", file_path=str(sample_wav), duration=2.0, bpm=120.0, peaks=[], hot_cues=[], stems_status="not_split"))

    def fake_sep(src: Path, out_dir: Path, threads: int) -> None:
        out_dir.mkdir(parents=True, exist_ok=True)
        for name in STEM_NAMES:
            (out_dir / f"{name}.wav").write_bytes(src.read_bytes())

    svc = StemService(settings, store, separator_fn=fake_sep)
    svc.enqueue("t1")
    for _ in range(30):
        if svc.get_status("t1")["status"] == "ready":
            break
        time.sleep(0.05)
    assert svc.get_status("t1")["status"] == "ready"
    assert svc.get_stem_path("t1", "vocals").exists()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_stems.py -v`
Expected: FAIL with `ModuleNotFoundError`.

- [ ] **Step 3: Implement `backend/dj_server/stems.py` and wire routes in `backend/dj_server/app.py`**

Use `ThreadPoolExecutor(max_workers=1)` and default `separator_fn` invoking `demucs.separate.main(["-n", "htdemucs", "--jobs", str(threads), "-o", str(tmp_out), str(src)])` with `torch.set_num_threads(settings.cpu_threads)` and `ensure_ffmpeg_on_path()` called first. Move resulting `vocals.wav`, `drums.wav`, `bass.wav`, `other.wav` into `cache_dir / "stems" / track_id` and update `MetadataStore.stems_status`.

- [ ] **Step 4: Run test to verify it passes**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests\test_stems.py -v`
Expected: PASS (1 passed).

---

### Task 5: Frontend Scaffold, Math Utilities & API Client

**Files:**
- Create: `frontend/package.json`
- Create: `frontend/tsconfig.json`
- Create: `frontend/vite.config.ts`
- Create: `frontend/index.html`
- Create: `frontend/src/types/dj.ts`
- Create: `frontend/src/audio/math.ts`
- Create: `frontend/src/api/client.ts`
- Create: `frontend/src/tests/math.test.ts`
- Create: `frontend/src/tests/api.test.ts`

**Interfaces:**
- Produces in `types/dj.ts`: `StemName = 'vocals' | 'drums' | 'bass' | 'other'`, `HotCue`, `TrackInfo`, `HeadphoneMode = 'single' | 'dual' | 'split_mono'`, `DeckId = 'A' | 'B'`.
- Produces in `audio/math.ts`: `crossfaderGains(position: number) -> { gainA: number; gainB: number }` (`position` in `[-1, 1]`, equal-power curve), `syncPlaybackRate(sourceBpm: number, targetBpm: number) -> number`, `filterParams(knob: number) -> { type: 'lowpass' | 'highpass'; frequency: number }` (`knob` in `[-1, 1]`, `0` = bypass).
- Produces in `api/client.ts`: `fetchTracks()`, `scanFolders(folders?: string[])`, `uploadTrack(file: File)`, `saveHotCues(trackId: string, cues: HotCue[])`, `triggerStemSplit(trackId: string)`, `getStemStatus(trackId: string)`, `trackAudioUrl(trackId: string)`, `stemAudioUrl(trackId: string, stem: StemName)`.

- [ ] **Step 1: Initialize Vite + React + TypeScript + Vitest in `frontend/`**

Create `frontend/package.json` (`react`, `react-dom`, `lucide-react`, `vite`, `@vitejs/plugin-react`, `typescript`, `vitest`, `@vitest/coverage-v8`), `tsconfig.json`, `vite.config.ts` (with `/api` proxy to `http://127.0.0.1:8000`), and `index.html`.
Run: `cd frontend; npm install`
Expected: `node_modules` installed with 0 errors.

- [ ] **Step 2: Write failing tests in `frontend/src/tests/math.test.ts` and `frontend/src/tests/api.test.ts`**

Test `crossfaderGains(-1)` (`{1, 0}`), `crossfaderGains(1)` (`{0, 1}`), `crossfaderGains(0)` (equal-power `~0.707, ~0.707`), `syncPlaybackRate(100, 125)` (`1.25`), `filterParams(-0.5)` (`lowpass`), `filterParams(0.5)` (`highpass`), and `trackAudioUrl('id_1')` (`/api/tracks/id_1/audio`).

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd frontend; npx vitest run`
Expected: FAIL with missing module errors.

- [ ] **Step 4: Implement `types/dj.ts`, `audio/math.ts`, and `api/client.ts`**

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd frontend; npx vitest run`
Expected: PASS.

---

### Task 6: Web Audio Engine (Master, Headphone Cue Bus, Multi-Stem Decks, EQ & FX)

**Files:**
- Create: `frontend/src/audio/AudioEngine.ts`
- Create: `frontend/src/audio/DeckAudio.ts`

**Interfaces:**
- Consumes: `crossfaderGains`, `filterParams`, `syncPlaybackRate` from `audio/math.ts`; `StemName`, `HeadphoneMode` from `types/dj.ts`.
- Produces in `AudioEngine.ts`: `AudioEngine` singleton/class with `init() -> Promise<void>`, `resume() -> Promise<void>`, `setMasterVolume(v: number)`, `setCrossfader(pos: number)`, `setHeadphoneMode(mode: HeadphoneMode, cueDeviceId?: string) -> Promise<{ ok: boolean; warning?: string }>`, `setCueMix(mix: number)`, `getMasterLevel() -> number`, `deckA: DeckAudio`, `deckB: DeckAudio`, `cueBus: GainNode`, `masterInput: GainNode`.
- Produces in `DeckAudio.ts`: `DeckAudio` with `loadMix(buffer: AudioBuffer)`, `loadStems(stems: Record<StemName, AudioBuffer>)`, `play()`, `pause()`, `cue(time?: number)`, `seek(time: number)`, `setPlaybackRate(rate: number)`, `setVolume(v: number)`, `setEQ(band: 'low' | 'mid' | 'high', db: number)`, `setEQKill(band: 'low' | 'mid' | 'high', killed: boolean)`, `setFilter(knob: number)`, `setEcho(amount: number)`, `setReverb(amount: number)`, `setCueEnabled(enabled: boolean)`, `setStemGain(stem: StemName, gain: number)`, `setLoop(start: number | null, end: number | null)`, `getCurrentTime() -> number`, `isPlaying() -> boolean`, `captureAudioSlice(startSec: number, durationSec: number, vocalsOnly?: boolean) -> AudioBuffer | null`.

- [ ] **Step 1: Implement `frontend/src/audio/AudioEngine.ts`**

Create primary `AudioContext` with `DynamicsCompressorNode` master limiter (`threshold: -2`, `ratio: 12`) → `masterGain` → `AnalyserNode` → `destination`. Implement `HeadphoneMode`: `'single'` (cue muted), `'dual'` (secondary `AudioContext` or `MediaStreamAudioDestinationNode` → `<audio>` element with `setSinkId(cueDeviceId)` + graceful fallback on unsupported/unplugged device), and `'split_mono'` (`ChannelMergerNode(2)` routing Cue to Left channel 0 and Master to Right channel 1).

- [ ] **Step 2: Implement `frontend/src/audio/DeckAudio.ts`**

Route `AudioBufferSourceNode`(s) → per-stem `GainNode`s → `lowEQ` (`lowshelf` 320Hz) → `midEQ` (`peaking` 1000Hz) → `highEQ` (`highshelf` 3200Hz) → `filterNode` → `channelGain` → (`crossfaderGain` → `masterInput` AND `cueSendGain` → `cueBus`) + parallel `echoSend` (`DelayNode` 0.375s + feedback) & `reverbSend` (`ConvolverNode` with generated exponential-decay stereo impulse). Implement `captureAudioSlice` using `OfflineAudioContext` or direct `AudioBuffer` channel slice copy so the Hype Sampler can grab loops or isolated vocals cleanly.

- [ ] **Step 3: Verify TypeScript compilation**

Run: `cd frontend; npx tsc --noEmit`
Expected: 0 TypeScript errors.

---

### Task 7: 8-Pad Hype Sampler Engine

**Files:**
- Create: `frontend/src/audio/SamplerEngine.ts`
- Create: `frontend/src/tests/sampler.test.ts`

**Interfaces:**
- Consumes: `AudioEngine`, `DeckId` from `types/dj.ts`.
- Produces in `SamplerEngine.ts`: `SamplerEngine` managing 8 `SamplerPad` slots (`id: 0..7`, `label`, `sourceType: 'sfx' | 'file' | 'capture'`, `loop: boolean`, `bpmSync: boolean`, `originalBpm: number | null`, `buffer: AudioBuffer | null`), with `initBuiltInSfx()`, `loadFileToPad(padIndex: number, file: File)`, `captureFromDeck(padIndex: number, deckId: DeckId, durationSec: number, vocalsOnly: boolean, deckBpm: number)`, `triggerPad(padIndex: number, masterBpm?: number)`, `stopPad(padIndex: number)`.

- [ ] **Step 1: Write failing test in `frontend/src/tests/sampler.test.ts`**

Test pad initialization (8 pads, first 4 pre-populated with built-in SFX labels `Airhorn`, `Riser`, `Drop`, `Clap`), `bpmSync` playback rate calculation when triggering a captured `120 BPM` pad at `128 BPM` master (`128 / 120`), and pad stop/clear state transitions.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd frontend; npx vitest run src/tests/sampler.test.ts`
Expected: FAIL with missing `SamplerEngine`.

- [ ] **Step 3: Implement `frontend/src/audio/SamplerEngine.ts`**

Synthesize clean built-in party SFX buffers (Airhorn dual-sawtooth, White-noise Riser, Sub-bass Drop, Crisp Clap) using `AudioBuffer` math so they work offline with zero external asset files, plus `captureFromDeck` calling `DeckAudio.captureAudioSlice`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd frontend; npx vitest run src/tests/sampler.test.ts`
Expected: PASS.

---

### Task 8: DJ Console UI Components & Styling

**Files:**
- Create: `frontend/src/index.css`
- Create: `frontend/src/components/TopBar.tsx`
- Create: `frontend/src/components/WaveformCanvas.tsx`
- Create: `frontend/src/components/Deck.tsx`
- Create: `frontend/src/components/Mixer.tsx`
- Create: `frontend/src/components/SamplerBank.tsx`
- Create: `frontend/src/components/CrateLibrary.tsx`
- Create: `frontend/src/App.tsx`
- Create: `frontend/src/main.tsx`

**Interfaces:**
- Consumes: `AudioEngine`, `DeckAudio`, `SamplerEngine`, `api/client.ts`, `types/dj.ts`.
- Produces: Complete dark-club DJ console UI with keyboard shortcuts (`Q`/`W` Play A/B, `1-4` Hot Cues, `Space` Crossfader center, etc.) and real-time `requestAnimationFrame` playhead + meter updates.

- [ ] **Step 1: Create `frontend/src/index.css` and `TopBar.tsx`**

High-contrast dark-club theme (`#0b0d12` background, `#141821` panels, cyan Deck A `#00e5ff`, magenta/amber Deck B `#ff5e7e`), Master volume slider, live peak meter bar, Headphone Output Mode dropdown (`Single Output`, `Dual Device`, `Split Mono L/R`) with device picker when `Dual Device` is selected, and `?` Shortcuts popover.

- [ ] **Step 2: Create `WaveformCanvas.tsx` and `Deck.tsx`**

`WaveformCanvas`: 60fps Canvas rendering scrolling waveform peaks centered on the playhead, beat grid ticks, shaded loop region, and clickable Hot Cue flags, plus a full-track Overview scrub bar.
`Deck`: Track header (Title, BPM, Remaining Time), Transport (`PLAY/PAUSE`, `CUE`, `SYNC`), Pitch/Tempo slider (`±16%` + reset), 4 color-coded Hot Cue buttons (click to set/jump, shift/right-click to clear), Auto-Loop (`1`, `2`, `4`, `8` beats + `EXIT`), and **Stems Panel** (`Split Stems` / `Splitting...` / `Reload Stems` button, quick `VOCALS ONLY` / `BEAT ONLY` toggles, and 4 vertical/mini sliders + Mute buttons for `Vocals`, `Drums`, `Bass`, `Melody`).

- [ ] **Step 3: Create `Mixer.tsx`, `SamplerBank.tsx`, and `CrateLibrary.tsx`**

`Mixer`: Deck A & B Volume faders, 3-Band EQ (`HIGH`, `MID`, `LOW` + `KILL` buttons), `FILTER` knob, `ECHO` & `REVERB` FX knobs, per-deck `CUE` (PFL) toggle, `Cue / Master` blend knob, and horizontal `CROSSFADER`.
`SamplerBank`: 8-pad grid with visual flash on trigger, `Loop` & `BPM Sync` toggles, `Load File` button, and `Capture A` / `Capture B` (with `Vocals Only` option) buttons.
`CrateLibrary`: Folder path input + `Scan Folder` button, drag-and-drop zone for MP3/WAV/M4A/FLAC/OGG files, search filter, and track table showing `Title`, `BPM`, `Duration`, `Stems` badge, and `Load A` / `Load B` / `Split Stems` buttons.

- [ ] **Step 4: Wire everything in `App.tsx` and verify build**

Run: `cd frontend; npx tsc --noEmit; npm run build`
Expected: 0 TypeScript errors and `frontend/dist/` built cleanly.

---

### Task 9: Windows One-Click Setup & Party Launcher + End-to-End Verification

**Files:**
- Create: `setup.bat`
- Create: `start.bat`

**Interfaces:**
- `setup.bat`: Creates `backend\.venv` with `py -3.12`, installs `backend\requirements.txt`, runs `npm install` + `npm run build` in `frontend\`.
- `start.bat`: Starts `backend\.venv\Scripts\python.exe -m uvicorn dj_server.app:app --host 127.0.0.1 --port 8000` (with `PYTHONPATH=backend`), waits for `/api/health`, and opens `http://127.0.0.1:8000` in the default browser.

- [ ] **Step 1: Create `setup.bat` and `start.bat`**

- [ ] **Step 2: Run full backend + frontend test suites**

Run: `backend\.venv\Scripts\python.exe -m pytest backend\tests -v` and `cd frontend; npx vitest run`
Expected: All backend and frontend tests PASS.

- [ ] **Step 3: Smoke-test the live server serving `frontend/dist` and `/api/health`**

Start `uvicorn dj_server.app:app --port 8000` briefly, verify `GET http://127.0.0.1:8000/api/health` returns `200 OK` and `GET http://127.0.0.1:8000/` serves the HTML console, then stop the test server.
