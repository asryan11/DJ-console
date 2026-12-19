# PulseDeck DJ Console — v2 Upgrades Design

**Date:** 2026-12-19  
**Status:** Approved  
**Base Branch:** `feat/dj-console` (`1ebc195`)

---

## 1. Intent & Scope

Upgrade PulseDeck with the three highest-impact party & vocal-mashup features while keeping the UI clean and approachable:
1. **Musical Key Detection** (Camelot + standard notation, e.g., `8A / Am`).
2. **Downbeat Phase Sync, Beat Jump & Pitch Nudge**.
3. **One-Click Record Set (`REC`), Batch "Split All Stems", and Persistent Sampler Hooks**.

*Non-goals for v2:* Real-time pitch-preserving Key Lock (time-stretching DSP), Auto-Mix cruise mode, and Web MIDI controller mapping.

---

## 2. Feature Design

### A. Musical Key & Downbeat Detection (`backend/dj_server/analysis.py`, `cache.py`)
- Extend `TrackMetadata` with optional cached fields `key: str | None` (Camelot code like `"8A"` or `"8A (Am)"`) and `beat_offset: float` (seconds of first detected beat, defaulting to `0.0`), backward-compatible with existing `.djcache/metadata.json` entries.
- Estimate key using `librosa.feature.chroma_cqt` correlated against Krumhansl-Schmuckler major/minor profiles, mapped to Camelot wheel notation (`1A..12A`, `1B..12B`).
- Estimate `beat_offset` from `librosa.beat.beat_track` beat frames (`beat_frames[0]` converted to seconds).
- Re-analyze legacy cached tracks missing `key` or `beat_offset` lazily or on scan.

### B. Phase Sync, Beat Jump & Pitch Nudge (`DeckAudio.ts`, `WaveformCanvas.tsx`, `Deck.tsx`, `App.tsx`)
- **Waveform Beat Grid:** `WaveformCanvas` anchors beat ticks to `track.beat_offset` instead of `0.0`, so ticks line up with actual beats.
- **Beat Jump (`-4`, `-1`, `+1`, `+4`):** Jumps playhead by `N * (60 / baseBpm)` seconds (clamped to `[0, duration]`), preserving playback state.
- **Pitch Nudge (`-` / `+`):** Momentary tempo bend (`±4%` while held, returning to the slider's rate on release) for quick manual ear-matching.
- **Phase Sync (`SYNC`):** Matches tempo via `syncPlaybackRate` AND aligns the deck's beat phase to the opposite playing deck's nearest beat relative to `beat_offset` (within ±half a beat).

### C. Record Set (`REC`), Batch Stem Prep & Persistent Sampler Hooks
- **Record Set (`REC` in `TopBar.tsx` + `AudioEngine.ts`):** Routes `masterOutput` into a `MediaStreamAudioDestinationNode` and records via browser `MediaRecorder` (`audio/webm;codecs=opus` or browser default). Shows a live `REC 00:00` timer; clicking Stop immediately triggers a browser download (`pulsedeck-set-YYYYMMDD-HHMM.webm`).
- **Batch "Split All Stems" (`CrateLibrary.tsx`):** One-click button that queues all unsplit tracks in the crate into the existing single-worker `StemService` background queue.
- **Persistent Sampler Hooks (`backend/dj_server/app.py`, `SamplerEngine.ts`):** Backend endpoints `GET /api/sampler/pads` and `PUT /api/sampler/pads/{pad_index}` (saving captured/loaded WAV/audio clips + metadata `{ label, loop, bpmSync, originalBpm }` in `.djcache/sampler/`). On startup/audio init, `SamplerEngine` loads saved custom pads alongside the built-in SFX defaults.
