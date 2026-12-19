# DJ Console Design Document

**Date:** 2026-12-19  
**Status:** Approved

---

## 1. Intent & Why

The user wants a **free, easy-to-use, club-style DJ console** to play and remix music at parties on their Windows laptop. Existing DJ apps are either paywalled, hard to download, or intimidatingly complex.

The core experience they want:
- **Club-style live sets:** Play songs, transition smoothly between tracks, and jump directly to specific moments (verses, hooks, drops).
- **Live vocal & beat mashups:** Layer the **lyrics/vocals** of one song over the **beat/music** of another (or blend 2–3 songs/hooks together) to build hype, then ride into the next track.
- **Zero-cost & offline-ready:** Runs completely locally on their laptop with local audio files (MP3, WAV, M4A, FLAC, OGG). *(Note: YouTube Premium cannot be connected directly due to DRM and lack of an open audio stream API.)*

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
1. **Instant Playback & Visual Waveforms:** Drop or load any local audio file onto a deck and play it immediately with a scrolling waveform, time remaining, and detected BPM.
2. **Two Main Decks (A & B) + Hype Sampler Bank (C / Pads):**
   - **Deck Controls:** Play/Pause, Cue, BPM Sync (match tempo to the other deck), Tempo/Pitch slider with reset, 4–8 color-coded **Hot Cues** (click to mark/jump to verses, hooks, or drops), and **Auto-Loop** (1, 2, 4, 8 beats + Loop In/Out).
   - **Live Stem Separation Controls:** On any track, click **"Split Stems"** to separate it into **Vocals, Drums, Bass, and Melody (Other)** (with quick **Vocals** and **Beat** mute/solo/volume controls right on the deck) so the user can cleanly play Song A's lyrics over Song B's beat. *(Builder call: if a track is actively playing when stems finish splitting, a "Stems Ready — Reload Stems" button lets the user switch cleanly without risking mid-song audio glitches.)*
   - **Center Mixer & Headphone Cueing (PFL):** Smooth crossfader, per-deck volume faders, 3-band EQ (Low, Mid, High) with kill switches, sweepable Filter (LPF/HPF), Master volume + peak meter, and simple **Performance FX** (Echo/Delay, Reverb). Includes an optional **Headphone Cue Bus** (per-deck `CUE` toggle + `Cue / Master` blend knob) supporting single-output by default, **Dual Device** routing (`setSinkId` in Chrome/Edge for a second USB/Bluetooth output), or **Split Mono (L=Cue, R=Master)** for a DJ splitter cable.
   - **Hype Sampler (8 Pads):** Quick-trigger pads that support **both** (a) **capturing a loop or vocal hook directly from Deck A or Deck B** (including just the isolated Vocals stem if split, with optional BPM sync) and (b) **loading standalone local audio clips** or bundled party SFX/risers.
3. **Party Crate / Library:** Scan a local music folder (or drag-and-drop files), view track BPM, duration, and stem status (`Not Split`, `Splitting...`, `Ready`), and queue stem separation in the background.
4. **Approachable UX:** Clean, high-contrast dark club interface with clear labels, tooltips, and intuitive keyboard shortcuts—no cluttered pro menus.
5. **One-Click Launch:** A simple Windows launcher (`start.bat`) that starts the local server and opens the console in the browser.

### Non-Goals (v1)
- Direct streaming from YouTube Premium, Spotify, or SoundCloud.
- Hardware MIDI DJ controller mapping.
- Full set recording/export to MP3/WAV.
- 4-deck pro layouts, DVS timecode vinyl, or manual beatgrid warping editors.

### Anti-Goals
- **Audio dropouts or UI lag** during live playback when stem separation runs in the background.
- **Requiring internet at a party** once dependencies and models are installed.
- **Forcing the user to run manual terminal commands** every time they want to DJ.

---

## 3. Environment & Constraints

- **Platform:** Windows laptop (`11th Gen Intel Core i7-1165G7`, 8 logical processors, `Intel Iris Xe Graphics` — CPU-only for stem separation, so background jobs will be throttled to ~2–3 threads to keep live audio glitch-free).
- **Detected Runtime:** `Python 3.14.0` and `Node.js v24.11.1` are installed.
- **Missing Tooling:** `ffmpeg` is not currently on `PATH`. Audio decoding/transcoding must either bundle `ffmpeg` (e.g., via `imageio-ffmpeg` / `static-ffmpeg`) or be installed cleanly during setup.
- **Python 3.14 Compatibility:** ML stem-separation libraries (`demucs`, `torch`, `onnxruntime`, `audio-separator`) must be verified for Python 3.14 wheel availability, or the setup script must handle a compatible Python environment/backend cleanly.
- **Audio Format:** Local audio files (MP3, WAV, M4A, FLAC, OGG).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **1. Browser DJ Console + Local Python Stem Engine** | Web UI (Web Audio API + Canvas) for zero-lag mixing, backed by a local Python FastAPI server for AI stem separation & BPM detection. | Requires one-time Python/audio setup on the laptop; gives best-in-class 60fps waveforms, responsive faders, and true offline vocal/beat separation. | **Selected** |
| **2. Pure Browser App (No Backend)** | 100% client-side HTML/JS/Web Audio app. | Zero setup, but loses true AI vocal/beat stem separation (relying only on 3-band EQ). | Rejected |
| **3. Native Python Desktop App** | PySide/PyQt GUI with Python audio engine. | Clunkier UI/waveforms and more brittle Windows audio driver routing. | Rejected |

---

## 5. Architecture Overview

### Frontend (Browser Console)
- **Tech:** Modern web app (e.g., React + TypeScript + Vite) served locally.
- **Web Audio Engine:**
  - Single `AudioContext` with a master limiter/compressor (`DynamicsCompressorNode`) to prevent party speaker clipping.
  - Per deck: synchronized `AudioBufferSourceNode`s (either single full-mix buffer, or 4 time-aligned stem buffers: `vocals`, `drums`, `bass`, `other` routed through individual stem `GainNode`s) → 3-Band EQ (`BiquadFilterNode`s: lowshelf, peaking, highshelf) → Filter (LPF/HPF) → FX Send (Delay/Reverb) → Channel Gain → Crossfader Gain → Master Out.
  - Playback rate (`playbackRate`) controls tempo/pitch for BPM matching and Sync.
- **Visuals:** HTML5 Canvas scrolling waveforms (with beat markers and hot cue flags) + overall track overview bar for instant seeking.

### Backend (Local Python FastAPI Server)
- **Library & Streaming:** Scans configured music folders (and accepts drag-and-drop uploads/paths), serves audio files and cached stem WAVs over HTTP.
- **Analysis & Caching:** Detects BPM (and caches waveform peaks + BPM + hot cues in a local `.djcache` / JSON metadata store so tracks load instantly next time).
- **Background Stem Separation:** Queues stem separation jobs in a background worker process/thread pool (CPU-throttled or low-priority so live browser audio never stutters), caching split stems on disk per track hash.

---

## 6. What Is Left to the Builder

- Exact frontend component hierarchy, state management, and keyboard shortcut map.
- Exact stem separation package/model choice (e.g., `demucs` vs. `audio-separator` / ONNX) and how `ffmpeg` is bundled for Python 3.14 on Windows.
- Exact BPM detection implementation and waveform peak caching format.
- Exact FX DSP graph parameters (echo feedback/time, reverb impulse response) and crossfader curve math (equal-power).
