# PulseDeck DJ Console v3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Sweet Spot Timed Transitions & Auto-Mix Queue, Wi-Fi Guest Request Mode (`?guest=1`), and Live Build-Up FX (Beat Roll + Noise Sweep) to PulseDeck.

**Architecture:** Extend `TrackMetadata` and FastAPI with `sweet_spot_in`/`sweet_spot_out` persistence and an in-memory `GuestRequestStore`, add Beat Roll & Noise Sweep DSP in `DeckAudio.ts` / `AudioEngine.ts`, build the armed transition scheduler + Auto-Mix queue + `GuestView.tsx` in the React frontend.

**Tech Stack:** Python 3.12 (FastAPI), React 18, TypeScript, Web Audio API, Vitest, Pytest.

**Spec:** [2026-12-19-dj-console-v3-design.md](file:///c:/Users/KIIT/OneDrive/img/Documents/DJ%20console/docs/superpowers/specs/2026-12-19-dj-console-v3-design.md)

## Global Constraints
- Backward-compatible with existing `.djcache/metadata.json`.
- Runs completely locally and offline on Windows + Wi-Fi LAN (`0.0.0.0:8000`).
- Strict TypeScript (`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`).

---

### Task 13: Backend Sweet Spot Persistence & Guest Request Queue API

**Files:**
- Modify: `backend/dj_server/cache.py` (add `sweet_spot_in: float | None = None`, `sweet_spot_out: float | None = None` to `TrackMetadata`, plus `update_sweet_spot(track_id, sweet_spot_in, sweet_spot_out)`)
- Create: `backend/dj_server/requests_store.py` (`GuestRequestStore` with `list_requests()`, `add_request(track_id, title, guest_name)`, `upvote(req_id)`, `dismiss(req_id)`)
- Modify: `backend/dj_server/app.py` (add `PATCH /api/tracks/{track_id}/sweet-spot`, `GET /api/requests`, `POST /api/requests`, `POST /api/requests/{req_id}/upvote`, `DELETE /api/requests/{req_id}`)
- Modify: `backend/tests/test_cache.py`, `backend/tests/test_library.py`
- Create: `backend/tests/test_requests.py`

- [ ] **Step 1: Write failing tests** for `update_sweet_spot`, `GuestRequestStore`, and all new FastAPI endpoints.
- [ ] **Step 2: Run `pytest` to confirm RED**.
- [ ] **Step 3: Implement `cache.py`, `requests_store.py`, and `app.py` routes, then verify GREEN and commit**.

---

### Task 14: Frontend Sweet Spot / Transition Math, API Client & Build-Up FX DSP

**Files:**
- Modify: `frontend/src/types/dj.ts` (`sweet_spot_in?: number | null; sweet_spot_out?: number | null;`, `GuestRequest`, `TransitionBeats = 4 | 8 | 16`)
- Modify: `frontend/src/audio/math.ts` (add `computeTransitionPlan(...)` and `crossfadeSweepProgress(...)`)
- Modify: `frontend/src/api/client.ts` (add `saveSweetSpot`, `fetchGuestRequests`, `submitGuestRequest`, `upvoteGuestRequest`, `dismissGuestRequest`)
- Modify: `frontend/src/audio/DeckAudio.ts` (add `startBeatRoll(durationSec)` / `stopBeatRoll()` preserving slip-style timeline position)
- Modify: `frontend/src/audio/AudioEngine.ts` (add `setSweepFx(knob: number)` — `-1..+1` bandpass-filtered white noise riser/sweep routed to `masterInput`)
- Modify: `frontend/src/tests/math.test.ts`, `frontend/src/tests/api.test.ts`

- [ ] **Step 1: Write failing tests** for `computeTransitionPlan`, `saveSweetSpot`, and guest request API helpers.
- [ ] **Step 2: Run `npx vitest run` to confirm RED**.
- [ ] **Step 3: Implement math, API client, `DeckAudio` Beat Roll, and `AudioEngine` Sweep FX, verify GREEN (`vitest` + `tsc --noEmit`), and commit**.

---

### Task 15: UI for Sweet Spots, Armed Transitions, Auto-Mix Queue, Beat Roll/Sweep & Guest View

**Files:**
- Modify: `frontend/src/components/WaveformCanvas.tsx` (render `IN` and `OUT` Sweet Spot markers)
- Modify: `frontend/src/components/Deck.tsx` (add `Set In` / `Set Out` + clear buttons, momentary `1/2`, `1/4`, `1/8` Beat Roll buttons)
- Modify: `frontend/src/components/Mixer.tsx` (add `Arm Mix` button + `4 / 8 / 16` beats selector + live countdown badge, plus `SWEEP` FX slider)
- Modify: `frontend/src/components/CrateLibrary.tsx` (add `+ Queue` button per track + Up Next Queue strip + `Auto-Mix` toggle + Guest Requests panel with `Load A` / `Load B` / `+ Queue` / `Dismiss`)
- Modify: `frontend/src/components/TopBar.tsx` (add `Copy Guest Link` button)
- Create: `frontend/src/components/GuestView.tsx` (mobile-friendly `?guest=1` Wi-Fi request & upvote UI)
- Modify: `frontend/src/App.tsx`, `frontend/src/index.css`

- [ ] **Step 1: Implement all v3 UI components and Armed Transition / Auto-Mix scheduler in `App.tsx`**.
- [ ] **Step 2: Run full verification** (`cd frontend; npx tsc --noEmit; npx vitest run; npm run build` and `backend\.venv\Scripts\python.exe -m pytest backend\tests -v`) and commit on `feat/dj-console`.
