# PulseDeck DJ Console — v3 Design Document

**Date:** 2026-12-19  
**Status:** Approved  
**Base Branch:** `feat/dj-console` (`4260985`)

---

## 1. Intent & Scope

Build **PulseDeck v3** around the user's core workflow—nailing exact song-to-song transition timing ("Sweet Spots")—plus an Auto-Mix Queue, Wi-Fi Guest Requests, and Beat Roll / Sweep FX:

1. **Sweet Spot Transitions & Auto-Mix Queue**
2. **Wi-Fi Guest Request Mode (`/guest`)**
3. **Live Build-Up FX (Beat Roll / Stutter + Noise Sweep FX)**

*Explicitly deferred:* Pitch-preserving Key Lock (requires a custom AudioWorklet phase-vocoder DSP, which we'll keep out of v3 to preserve zero-glitch audio stability).

---

## 2. Feature Design

### A. Sweet Spot Transitions & Auto-Mix Queue
- **Backend Metadata (`cache.py`, `app.py`):**
  - Extend `TrackMetadata` with optional `sweet_spot_in: float | None = None` (entry timestamp where lyrics/drop start) and `sweet_spot_out: float | None = None` (exit timestamp where this track should mix out), backward-compatible with existing `.djcache/metadata.json`.
  - Add `PATCH /api/tracks/{track_id}/sweet-spot` (`{"sweet_spot_in": float | None, "sweet_spot_out": float | None}`) to persist sweet spots per track.
- **Deck UI (`Deck.tsx`, `WaveformCanvas.tsx`):**
  - Two quick buttons on each deck: **`Set In` (Sweet Spot Start)** and **`Set Out` (Mix Out)** at the current playhead (with clear `×` reset), rendered as distinct `IN` / `OUT` markers on `WaveformCanvas`.
- **Armed Transition Engine (`App.tsx` + `Mixer.tsx`):**
  - **"Arm Mix"** button in the center mixer with transition length selector (**4 / 8 / 16 beats**).
  - When armed while Deck A (or B) is playing and the other deck has a track loaded:
    1. Automatically syncs incoming deck BPM to playing deck (`syncPlaybackRate`).
    2. Computes target mix-out time: `track.sweet_spot_out` if set, otherwise `duration - transitionSeconds - 2` (clamped safely).
    3. Displays live countdown (*"Mix in 6.2s / 12 beats"*).
    4. At `mixOutTime - transitionSeconds` (or right at `mixOutTime`), seeks incoming deck to `sweet_spot_in ?? 0` (phase-aligned to playing deck's beat!), starts playback, and smoothly animates the crossfader from the active deck to the incoming deck over `transitionSeconds`, then pauses the outgoing deck when complete.
- **Auto-Mix Queue (`CrateLibrary.tsx`, `App.tsx`):**
  - **"Queue"** button on each crate track adds it to an **"Up Next"** ordered queue strip.
  - **"Auto-Mix"** toggle: automatically loads the next queued track into the idle deck and arms its Sweet Spot transition whenever the active deck is playing.

### B. Wi-Fi Guest Request Mode (`/guest`)
- **Backend (`app.py`):**
  - In-memory request queue (`GET /api/requests`, `POST /api/requests` with `{"track_id", "guest_name"}`, `POST /api/requests/{req_id}/upvote`, `DELETE /api/requests/{req_id}` for DJ dismiss/clear).
- **Frontend (`App.tsx`, `GuestView.tsx`):**
  - When opened at `http://<LAN_IP>:8000/?guest=1` (or via a **"Copy Guest Link"** button in `TopBar.tsx`), renders a clean mobile-friendly **Guest Request** page showing the searchable Party Crate (Title, BPM, Key) and live Upvote/Request list—with zero access to live DJ decks/mixer.
  - Main DJ console shows a badge/drawer for incoming **Guest Requests** with one-click **`Load A`**, **`Load B`**, **`+ Queue`**, or **`Dismiss`**.

### C. Live Build-Up FX (Beat Roll / Stutter + Noise Sweep)
- **Beat Roll (`DeckAudio.ts`, `Deck.tsx`):**
  - Momentary **`1/2`**, **`1/4`**, **`1/8`** beat roll buttons: while held, loops a tight beat-fraction (`(60 / baseBpm) * fraction`) from the current playhead, and on release resumes cleanly without losing the beat!
- **Noise / Sweep FX (`DeckAudio.ts`, `Mixer.tsx`):**
  - Dedicated **`SWEEP`** slider/knob per channel (or master) blending a filtered white-noise riser/downlifter (`BiquadFilterNode` bandpass sweep) for instant club-style buildup hype.
