import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import {
  dismissGuestRequest,
  fetchGuestRequests,
  fetchTracks,
  getStemStatus,
  stemAudioUrl,
  trackAudioUrl,
  triggerStemSplit,
} from "./api/client";
import { audioEngine } from "./audio/AudioEngine";
import type { DeckAudio } from "./audio/DeckAudio";
import {
  computeTransitionPlan,
  crossfadeSweepValue,
  phaseAlignedSeekTime,
  syncPlaybackRate,
} from "./audio/math";
import { SamplerEngine } from "./audio/SamplerEngine";
import type { SamplerPad } from "./audio/SamplerEngine";
import { CrateLibrary } from "./components/CrateLibrary";
import { Deck } from "./components/Deck";
import { GuestView } from "./components/GuestView";
import { Mixer } from "./components/Mixer";
import { SamplerBank } from "./components/SamplerBank";
import { TopBar } from "./components/TopBar";
import type {
  DeckId,
  GuestRequest,
  HotCue,
  StemName,
  TrackInfo,
  TransitionBeats,
} from "./types/dj";

interface DeckUiState {
  track: TrackInfo | null;
  isPlaying: boolean;
  playbackRate: number;
  loopStart: number | null;
  loopEnd: number | null;
  activeLoopBeats: number | null;
  stemsLoaded: boolean;
  stemsReloadAvailable: boolean;
  isLoadingTrack: boolean;
}

const INITIAL_DECK_STATE: DeckUiState = {
  track: null,
  isPlaying: false,
  playbackRate: 1,
  loopStart: null,
  loopEnd: null,
  activeLoopBeats: null,
  stemsLoaded: false,
  stemsReloadAvailable: false,
  isLoadingTrack: false,
};

const STEM_NAMES: readonly StemName[] = ["vocals", "drums", "bass", "other"];

async function fetchAndDecodeStems(
  trackId: string,
  ctx: AudioContext
): Promise<Record<StemName, AudioBuffer>> {
  const entries = await Promise.all(
    STEM_NAMES.map(async (stem) => {
      const res = await fetch(stemAudioUrl(trackId, stem));
      if (!res.ok) {
        throw new Error(`Failed to load ${stem} stem (${res.status})`);
      }
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      return [stem, decoded] as const;
    })
  );
  return Object.fromEntries(entries) as Record<StemName, AudioBuffer>;
}

function DjConsole() {
  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const [deckA, setDeckA] = useState<DeckUiState>(INITIAL_DECK_STATE);
  const [deckB, setDeckB] = useState<DeckUiState>(INITIAL_DECK_STATE);
  const [masterVolume, setMasterVolume] = useState(0.9);
  const [crossfader, setCrossfader] = useState(0);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [errorToast, setErrorToast] = useState<string | null>(null);

  const [queue, setQueue] = useState<TrackInfo[]>([]);
  const [autoMix, setAutoMix] = useState(false);
  const [armedMix, setArmedMix] = useState(false);
  const [transitionBeats, setTransitionBeats] = useState<TransitionBeats>(8);
  const [transitionStatus, setTransitionStatus] = useState<string | null>(null);
  const [guestRequests, setGuestRequests] = useState<GuestRequest[]>([]);

  const samplerRef = useRef<SamplerEngine>(new SamplerEngine(audioEngine));
  const [pads, setPads] = useState<SamplerPad[]>(() => samplerRef.current.getPads());
  const audioReadyRef = useRef(false);
  const initPromiseRef = useRef<Promise<void> | null>(null);
  const loadSeqRef = useRef<Record<DeckId, number>>({ A: 0, B: 0 });
  const nudgeActiveRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });

  const deckARef = useRef(deckA);
  deckARef.current = deckA;
  const deckBRef = useRef(deckB);
  deckBRef.current = deckB;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const autoMixRef = useRef(autoMix);
  autoMixRef.current = autoMix;
  const transitionBeatsRef = useRef(transitionBeats);
  transitionBeatsRef.current = transitionBeats;
  const crossfaderRef = useRef(crossfader);
  crossfaderRef.current = crossfader;
  const sweepStateRef = useRef<{
    fromDeck: DeckId;
    toDeck: DeckId;
    startedAtMs: number;
    durationMs: number;
  } | null>(null);

  const showError = useCallback((msg: string) => {
    setErrorToast(msg);
  }, []);

  useEffect(() => {
    if (!errorToast) return;
    const timer = window.setTimeout(() => setErrorToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [errorToast]);

  const ensureAudio = useCallback(async () => {
    if (audioReadyRef.current) {
      await audioEngine.resume();
      return;
    }
    if (!initPromiseRef.current) {
      initPromiseRef.current = (async () => {
        await audioEngine.init();
        audioEngine.setMasterVolume(masterVolume);
        audioEngine.setCrossfader(crossfader);
        samplerRef.current.initBuiltInSfx();
        setPads(samplerRef.current.getPads());
        await samplerRef.current.loadSavedPads();
        setPads(samplerRef.current.getPads());
        audioReadyRef.current = true;
      })().finally(() => {
        initPromiseRef.current = null;
      });
    }
    await initPromiseRef.current;
  }, [masterVolume, crossfader]);

  // Initial track fetch
  useEffect(() => {
    let active = true;
    fetchTracks()
      .then((list) => {
        if (active) setTracks(list);
      })
      .catch((err) => {
        if (active) showError(err instanceof Error ? err.message : "Failed to load crate.");
      });
    return () => {
      active = false;
    };
  }, [showError]);

  // Poll guest requests every 4s
  useEffect(() => {
    let active = true;
    const loadRequests = () => {
      fetchGuestRequests()
        .then((list) => {
          if (active) setGuestRequests(list);
        })
        .catch(() => {
          // Ignore transient polling errors
        });
    };
    loadRequests();
    const timer = window.setInterval(loadRequests, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Track live recording timer
  useEffect(() => {
    if (!isRecording) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setRecordingSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  // Keep UI isPlaying in sync if a track ends naturally
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!audioReadyRef.current) return;
      const aPlaying = audioEngine.deckA.isPlaying();
      const bPlaying = audioEngine.deckB.isPlaying();
      setDeckA((prev) => (prev.isPlaying !== aPlaying ? { ...prev, isPlaying: aPlaying } : prev));
      setDeckB((prev) => (prev.isPlaying !== bPlaying ? { ...prev, isPlaying: bPlaying } : prev));
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  // Poll stem splitting status every 1.5s for queued/splitting tracks
  const pendingIdsKey = tracks
    .filter((t) => t.stems_status === "queued" || t.stems_status === "splitting")
    .map((t) => t.id)
    .join(",");

  useEffect(() => {
    if (!pendingIdsKey) return;
    const pendingIds = pendingIdsKey.split(",");

    const timer = window.setInterval(() => {
      void Promise.all(
        pendingIds.map(async (id) => {
          try {
            const status = await getStemStatus(id);
            setTracks((prev) => {
              let changed = false;
              const next = prev.map((t) => {
                if (t.id !== id || t.stems_status === status.status) return t;
                changed = true;
                return { ...t, stems_status: status.status };
              });
              return changed ? next : prev;
            });

            const updateDeckForStemStatus = (prev: DeckUiState): DeckUiState => {
              if (prev.track?.id !== id) return prev;
              const reloadAvailable =
                status.status === "ready" && !prev.stemsLoaded ? true : prev.stemsReloadAvailable;
              if (
                prev.track.stems_status === status.status &&
                prev.stemsReloadAvailable === reloadAvailable
              ) {
                return prev;
              }
              return {
                ...prev,
                track: { ...prev.track, stems_status: status.status },
                stemsReloadAvailable: reloadAvailable,
              };
            };

            setDeckA(updateDeckForStemStatus);
            setDeckB(updateDeckForStemStatus);

            if (status.status === "error" && status.error) {
              showError(`Stem split failed: ${status.error}`);
            }
          } catch {
            // Ignore transient polling errors
          }
        })
      );
    }, 1500);

    return () => window.clearInterval(timer);
  }, [pendingIdsKey, showError]);

  const getDeckStateAndSetter = (deckId: DeckId) =>
    deckId === "A"
      ? { state: deckA, setState: setDeckA }
      : { state: deckB, setState: setDeckB };

  const getDeckAudioSafe = (deckId: DeckId): DeckAudio | undefined => {
    if (!audioReadyRef.current) return undefined;
    return deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
  };

  const handleLoadToDeck = useCallback(
    async (deckId: DeckId, track: TrackInfo) => {
      const seq = ++loadSeqRef.current[deckId];
      const setState = deckId === "A" ? setDeckA : setDeckB;
      setState((prev) => ({
        ...prev,
        isLoadingTrack: true,
      }));

      try {
        await ensureAudio();
        if (seq !== loadSeqRef.current[deckId]) return;

        const ctx = audioEngine.getContext();
        const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;

        const res = await fetch(trackAudioUrl(track.id));
        if (seq !== loadSeqRef.current[deckId]) return;
        if (!res.ok) {
          throw new Error(`Failed to fetch audio (${res.status})`);
        }
        const arr = await res.arrayBuffer();
        if (seq !== loadSeqRef.current[deckId]) return;
        const decoded = await ctx.decodeAudioData(arr);
        if (seq !== loadSeqRef.current[deckId]) return;

        deckAudio.loadMix(decoded);
        deckAudio.setPlaybackRate(1);

        let stemsLoaded = false;
        if (track.stems_status === "ready") {
          try {
            const stems = await fetchAndDecodeStems(track.id, ctx);
            if (seq !== loadSeqRef.current[deckId]) return;
            deckAudio.loadStems(stems);
            stemsLoaded = true;
          } catch {
            if (seq !== loadSeqRef.current[deckId]) return;
            // Keep mix loaded; user can reload stems if needed
          }
        }

        setState((prev) => ({
          ...prev,
          track,
          isPlaying: false,
          playbackRate: 1,
          loopStart: null,
          loopEnd: null,
          activeLoopBeats: null,
          stemsLoaded,
          stemsReloadAvailable: track.stems_status === "ready" && !stemsLoaded,
          isLoadingTrack: false,
        }));
      } catch (err) {
        if (seq !== loadSeqRef.current[deckId]) return;
        setState((prev) => ({ ...prev, isLoadingTrack: false }));
        showError(err instanceof Error ? err.message : "Failed to load track audio.");
      }
    },
    [ensureAudio, showError]
  );

  const handlePlayPause = useCallback(
    async (deckId: DeckId) => {
      const { state, setState } = getDeckStateAndSetter(deckId);
      if (!state.track || state.isLoadingTrack) return;
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      if (deckAudio.isPlaying()) {
        deckAudio.pause();
        setState((prev) => ({ ...prev, isPlaying: false }));
      } else {
        await deckAudio.play();
        setState((prev) => ({ ...prev, isPlaying: deckAudio.isPlaying() }));
      }
    },
    [deckA, deckB, ensureAudio]
  );

  const handleCue = useCallback(
    async (deckId: DeckId) => {
      const { state, setState } = getDeckStateAndSetter(deckId);
      if (!state.track || state.isLoadingTrack) return;
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      deckAudio.cue();
      setState((prev) => ({ ...prev, isPlaying: false }));
    },
    [deckA, deckB, ensureAudio]
  );

  const handleSeek = useCallback(
    async (deckId: DeckId, time: number) => {
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      deckAudio.seek(time);
    },
    [ensureAudio]
  );

  const handleBeatJump = useCallback(
    async (deckId: DeckId, beats: number) => {
      const state = deckId === "A" ? deckA : deckB;
      if (!state.track || state.isLoadingTrack) return;
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      const baseBpm = state.track.bpm > 0 ? state.track.bpm : 120;
      const deltaSec = beats * (60 / baseBpm);
      const target = Math.max(0, Math.min(state.track.duration, deckAudio.getCurrentTime() + deltaSec));
      deckAudio.seek(target);
    },
    [deckA, deckB, ensureAudio]
  );

  const handleNudgeStart = useCallback(
    (deckId: DeckId, dir: -1 | 1) => {
      const state = deckId === "A" ? deckA : deckB;
      if (!state.track || state.isLoadingTrack || !audioReadyRef.current) return;
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      nudgeActiveRef.current[deckId] = true;
      deckAudio.setPlaybackRate(state.playbackRate * (dir > 0 ? 1.04 : 0.96));
    },
    [deckA, deckB]
  );

  const handleNudgeEnd = useCallback(
    (deckId: DeckId) => {
      if (!nudgeActiveRef.current[deckId]) return;
      nudgeActiveRef.current[deckId] = false;
      if (!audioReadyRef.current) return;
      const state = deckId === "A" ? deckA : deckB;
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      deckAudio.setPlaybackRate(state.playbackRate);
    },
    [deckA, deckB]
  );

  const handlePlaybackRateChange = useCallback(
    async (deckId: DeckId, rate: number) => {
      const setState = deckId === "A" ? setDeckA : setDeckB;
      setState((prev) => ({ ...prev, playbackRate: rate }));
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      deckAudio.setPlaybackRate(rate);
    },
    [ensureAudio]
  );

  const handleSync = useCallback(
    async (deckId: DeckId) => {
      const thisState = deckId === "A" ? deckA : deckB;
      const otherState = deckId === "A" ? deckB : deckA;
      if (!thisState.track || !otherState.track) return;
      if (thisState.track.bpm <= 0 || otherState.track.bpm <= 0) return;

      const targetEffectiveBpm = otherState.track.bpm * otherState.playbackRate;
      const nextRate = syncPlaybackRate(thisState.track.bpm, targetEffectiveBpm);
      await handlePlaybackRateChange(deckId, nextRate);

      const thisAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      const otherAudio = deckId === "A" ? audioEngine.deckB : audioEngine.deckA;
      const alignedTime = phaseAlignedSeekTime(
        thisAudio.getCurrentTime(),
        thisState.track.bpm,
        thisState.track.beat_offset ?? 0,
        otherAudio.getCurrentTime(),
        otherState.track.bpm,
        otherState.track.beat_offset ?? 0,
        thisState.track.duration
      );
      thisAudio.seek(alignedTime);
    },
    [deckA, deckB, handlePlaybackRateChange]
  );

  const handleLoopSelect = useCallback(
    async (deckId: DeckId, beats: number | null) => {
      const { state, setState } = getDeckStateAndSetter(deckId);
      if (!state.track) return;
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;

      if (beats === null) {
        deckAudio.setLoop(null, null);
        setState((prev) => ({
          ...prev,
          loopStart: null,
          loopEnd: null,
          activeLoopBeats: null,
        }));
        return;
      }

      const baseBpm = state.track.bpm > 0 ? state.track.bpm : 120;
      const beatSec = 60 / baseBpm;
      const start = deckAudio.getCurrentTime();
      const end = Math.min(state.track.duration, start + beats * beatSec);
      if (end <= start) return;

      deckAudio.setLoop(start, end);
      setState((prev) => ({
        ...prev,
        loopStart: start,
        loopEnd: end,
        activeLoopBeats: beats,
      }));
    },
    [deckA, deckB, ensureAudio]
  );

  const handleHotCuesUpdated = useCallback((trackId: string, cues: HotCue[]) => {
    setTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, hot_cues: cues } : t)));
    setDeckA((prev) =>
      prev.track?.id === trackId ? { ...prev, track: { ...prev.track, hot_cues: cues } } : prev
    );
    setDeckB((prev) =>
      prev.track?.id === trackId ? { ...prev, track: { ...prev.track, hot_cues: cues } } : prev
    );
  }, []);

  const handleSweetSpotUpdated = useCallback(
    (trackId: string, sweetSpotIn: number | null, sweetSpotOut: number | null) => {
      setTracks((prev) =>
        prev.map((t) =>
          t.id === trackId
            ? { ...t, sweet_spot_in: sweetSpotIn, sweet_spot_out: sweetSpotOut }
            : t
        )
      );
      setDeckA((prev) =>
        prev.track?.id === trackId
          ? {
              ...prev,
              track: {
                ...prev.track,
                sweet_spot_in: sweetSpotIn,
                sweet_spot_out: sweetSpotOut,
              },
            }
          : prev
      );
      setDeckB((prev) =>
        prev.track?.id === trackId
          ? {
              ...prev,
              track: {
                ...prev.track,
                sweet_spot_in: sweetSpotIn,
                sweet_spot_out: sweetSpotOut,
              },
            }
          : prev
      );
    },
    []
  );

  const handleBeatRollStart = useCallback(
    (deckId: DeckId, fraction: number) => {
      const state = deckId === "A" ? deckA : deckB;
      if (!state.track || state.isLoadingTrack || !audioReadyRef.current) return;
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      const baseBpm = state.track.bpm > 0 ? state.track.bpm : 120;
      const durationSec = (60 / baseBpm) * fraction;
      deckAudio.startBeatRoll(durationSec);
    },
    [deckA, deckB]
  );

  const handleBeatRollEnd = useCallback((deckId: DeckId) => {
    if (!audioReadyRef.current) return;
    const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
    deckAudio.stopBeatRoll();
  }, []);

  const handleDismissGuestRequest = useCallback(
    async (reqId: string) => {
      try {
        await dismissGuestRequest(reqId);
        setGuestRequests((prev) => prev.filter((r) => r.id !== reqId));
      } catch (err) {
        showError(err instanceof Error ? err.message : "Failed to dismiss request.");
      }
    },
    [showError]
  );

  // Armed Transition & Auto-Mix Scheduler
  useEffect(() => {
    if (!armedMix) {
      sweepStateRef.current = null;
      setTransitionStatus(null);
      return;
    }

    const timer = window.setInterval(() => {
      if (!audioReadyRef.current) {
        setTransitionStatus("Play a deck to start");
        return;
      }

      const activeSweep = sweepStateRef.current;
      if (activeSweep) {
        const { fromDeck, startedAtMs, durationMs } = activeSweep;
        const progress = Math.min(1, (performance.now() - startedAtMs) / Math.max(100, durationMs));
        const pos = crossfadeSweepValue(fromDeck, progress);
        audioEngine.setCrossfader(pos);
        setCrossfader(pos);
        setTransitionStatus("Sweeping...");

        if (progress >= 1) {
          const fromAudio = fromDeck === "A" ? audioEngine.deckA : audioEngine.deckB;
          const setFromState = fromDeck === "A" ? setDeckA : setDeckB;
          fromAudio.pause();
          setFromState((prev) => ({ ...prev, isPlaying: false }));
          sweepStateRef.current = null;

          if (autoMixRef.current && queueRef.current.length > 0) {
            const nextTrack = queueRef.current[0];
            setQueue((prev) => prev.slice(1));
            setTransitionStatus("Loading next track...");
            void handleLoadToDeck(fromDeck, nextTrack);
          } else {
            setArmedMix(false);
            setTransitionStatus(null);
          }
        }
        return;
      }

      const aState = deckARef.current;
      const bState = deckBRef.current;
      let fromDeck: DeckId;
      let toDeck: DeckId;

      if (aState.isPlaying && !bState.isPlaying) {
        fromDeck = "A";
        toDeck = "B";
      } else if (bState.isPlaying && !aState.isPlaying) {
        fromDeck = "B";
        toDeck = "A";
      } else if (aState.isPlaying && bState.isPlaying) {
        fromDeck = crossfaderRef.current <= 0 ? "A" : "B";
        toDeck = fromDeck === "A" ? "B" : "A";
      } else {
        setTransitionStatus("Play a deck to start");
        return;
      }

      const fromState = fromDeck === "A" ? aState : bState;
      const toState = toDeck === "A" ? aState : bState;
      if (!fromState.track) {
        setTransitionStatus("No playing track");
        return;
      }
      if (!toState.track || toState.isLoadingTrack) {
        setTransitionStatus(`Waiting for Deck ${toDeck}`);
        return;
      }

      const fromAudio = fromDeck === "A" ? audioEngine.deckA : audioEngine.deckB;
      const toAudio = toDeck === "A" ? audioEngine.deckA : audioEngine.deckB;
      const setToState = toDeck === "A" ? setDeckA : setDeckB;

      const plan = computeTransitionPlan({
        outgoingDuration: fromState.track.duration,
        outgoingBpm: fromState.track.bpm,
        outgoingPlaybackRate: fromState.playbackRate,
        sweetSpotOut: fromState.track.sweet_spot_out,
        sweetSpotIn: toState.track.sweet_spot_in,
        transitionBeats: transitionBeatsRef.current,
      });

      const nowTime = fromAudio.getCurrentTime();
      const remaining = plan.triggerAtTime - nowTime;
      if (remaining > 0) {
        setTransitionStatus(`Mix in ${remaining.toFixed(1)}s`);
        return;
      }

      // Start sweep phase
      if (fromState.track.bpm > 0 && toState.track.bpm > 0) {
        const targetEffectiveBpm = fromState.track.bpm * fromState.playbackRate;
        const nextRate = syncPlaybackRate(toState.track.bpm, targetEffectiveBpm);
        toAudio.setPlaybackRate(nextRate);
        setToState((prev) => ({ ...prev, playbackRate: nextRate }));
      }

      const entrySeek =
        fromState.track.bpm > 0 && toState.track.bpm > 0
          ? phaseAlignedSeekTime(
              plan.entryTime,
              toState.track.bpm,
              toState.track.beat_offset ?? 0,
              nowTime,
              fromState.track.bpm,
              fromState.track.beat_offset ?? 0,
              toState.track.duration
            )
          : Math.max(0, Math.min(toState.track.duration, plan.entryTime));

      toAudio.seek(entrySeek);
      const startPos = crossfadeSweepValue(fromDeck, 0);
      audioEngine.setCrossfader(startPos);
      setCrossfader(startPos);
      void toAudio.play();
      setToState((prev) => ({ ...prev, isPlaying: true }));

      sweepStateRef.current = {
        fromDeck,
        toDeck,
        startedAtMs: performance.now(),
        durationMs: Math.max(200, plan.transitionSeconds * 1000),
      };
      setTransitionStatus("Sweeping...");
    }, 50);

    return () => window.clearInterval(timer);
  }, [armedMix, handleLoadToDeck]);

  const handleTriggerStemSplit = useCallback(
    async (trackId: string) => {
      try {
        const res = await triggerStemSplit(trackId);
        setTracks((prev) =>
          prev.map((t) => (t.id === trackId ? { ...t, stems_status: res.status } : t))
        );
        setDeckA((prev) =>
          prev.track?.id === trackId
            ? { ...prev, track: { ...prev.track, stems_status: res.status } }
            : prev
        );
        setDeckB((prev) =>
          prev.track?.id === trackId
            ? { ...prev, track: { ...prev.track, stems_status: res.status } }
            : prev
        );
      } catch (err) {
        showError(err instanceof Error ? err.message : "Failed to start stem splitting.");
      }
    },
    [showError]
  );

  const handleReloadStems = useCallback(
    async (deckId: DeckId) => {
      const { state, setState } = getDeckStateAndSetter(deckId);
      if (!state.track) return;
      const trackId = state.track.id;
      const seq = ++loadSeqRef.current[deckId];
      try {
        await ensureAudio();
        if (seq !== loadSeqRef.current[deckId]) return;
        const ctx = audioEngine.getContext();
        const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
        const stems = await fetchAndDecodeStems(trackId, ctx);
        if (seq !== loadSeqRef.current[deckId]) return;
        deckAudio.loadStems(stems);
        setState((prev) => ({
          ...prev,
          stemsLoaded: true,
          stemsReloadAvailable: false,
        }));
      } catch (err) {
        if (seq !== loadSeqRef.current[deckId]) return;
        showError(err instanceof Error ? err.message : "Failed to load stems.");
      }
    },
    [deckA, deckB, ensureAudio, showError]
  );

  const handleSplitAllStems = useCallback(async () => {
    const targets = tracks.filter(
      (t) => t.stems_status === "not_split" || t.stems_status === "error"
    );
    await Promise.all(targets.map((t) => handleTriggerStemSplit(t.id)));
  }, [tracks, handleTriggerStemSplit]);

  const handleToggleRecording = useCallback(async () => {
    if (!isRecording) {
      await ensureAudio();
      const started = audioEngine.startRecording();
      if (!started) {
        showError("Master recording is not supported in this browser.");
        return;
      }
      setRecordingSeconds(0);
      setIsRecording(true);
      return;
    }

    setIsRecording(false);
    const blob = await audioEngine.stopRecording();
    setRecordingSeconds(0);
    if (!blob || blob.size === 0) return;

    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, "0");
    const filename = `pulsedeck-set-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
      now.getDate()
    )}-${pad(now.getHours())}${pad(now.getMinutes())}.webm`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [isRecording, ensureAudio, showError]);

  const handleMasterVolumeChange = useCallback(
    (value: number) => {
      setMasterVolume(value);
      void ensureAudio().then(() => audioEngine.setMasterVolume(value));
    },
    [ensureAudio]
  );

  const handleCrossfaderChange = useCallback(
    (pos: number) => {
      setCrossfader(pos);
      void ensureAudio().then(() => audioEngine.setCrossfader(pos));
    },
    [ensureAudio]
  );

  const handleCaptureDeck = useCallback(
    async (deckId: DeckId, padIndex: number, vocalsOnly: boolean) => {
      const state = deckId === "A" ? deckA : deckB;
      if (!state.track) {
        showError(`Load a track onto Deck ${deckId} before capturing.`);
        return;
      }
      await ensureAudio();
      const deckAudio = deckId === "A" ? audioEngine.deckA : audioEngine.deckB;
      const baseBpm = state.track.bpm > 0 ? state.track.bpm : 120;

      const hasLoop =
        state.loopStart !== null && state.loopEnd !== null && state.loopEnd > state.loopStart;
      const startSec = hasLoop ? state.loopStart! : deckAudio.getCurrentTime();
      const durationSec = hasLoop ? state.loopEnd! - state.loopStart! : (4 * 60) / baseBpm;

      const captured = samplerRef.current.captureFromDeck(
        padIndex,
        deckId,
        startSec,
        durationSec,
        vocalsOnly,
        baseBpm
      );
      if (!captured) {
        showError(`Could not capture audio slice from Deck ${deckId}.`);
        return;
      }
      setPads(samplerRef.current.getPads());
    },
    [deckA, deckB, ensureAudio, showError]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "q") {
        e.preventDefault();
        void handlePlayPause("A");
      } else if (key === "w") {
        e.preventDefault();
        void handlePlayPause("B");
      } else if (key === "a") {
        e.preventDefault();
        void handleCue("A");
      } else if (key === "s") {
        e.preventDefault();
        void handleCue("B");
      } else if (e.code === "Space") {
        e.preventDefault();
        handleCrossfaderChange(0);
      } else if (key === "1" || key === "2" || key === "3" || key === "4") {
        e.preventDefault();
        const padIdx = parseInt(key, 10) - 1;
        void ensureAudio().then(async () => {
          const masterBpm =
            deckA.track && deckA.isPlaying && deckA.track.bpm > 0
              ? deckA.track.bpm * deckA.playbackRate
              : deckB.track && deckB.isPlaying && deckB.track.bpm > 0
              ? deckB.track.bpm * deckB.playbackRate
              : deckA.track?.bpm || deckB.track?.bpm || undefined;
          await samplerRef.current.triggerPad(padIdx, masterBpm);
          setPads(samplerRef.current.getPads());
        });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlePlayPause, handleCue, handleCrossfaderChange, ensureAudio, deckA, deckB]);

  const masterBpm =
    deckA.track && deckA.isPlaying && deckA.track.bpm > 0
      ? deckA.track.bpm * deckA.playbackRate
      : deckB.track && deckB.isPlaying && deckB.track.bpm > 0
      ? deckB.track.bpm * deckB.playbackRate
      : deckA.track?.bpm || deckB.track?.bpm || undefined;

  // Placeholder DeckAudio fallback before first gesture is avoided by passing a dummy-safe proxy?
  // Note: WaveformCanvas and Deck only call deckAudio.getCurrentTime() in rAF/handlers.
  // Before audioEngine.init() runs, deckA/deckB are undefined, so we guard or provide a safe stub.
  const safeDeckA =
    getDeckAudioSafe("A") ??
    ({
      getCurrentTime: () => 0,
      setStemGain: () => {},
    } as unknown as DeckAudio);
  const safeDeckB =
    getDeckAudioSafe("B") ??
    ({
      getCurrentTime: () => 0,
      setStemGain: () => {},
    } as unknown as DeckAudio);

  return (
    <div className="app-shell">
      <TopBar
        masterVolume={masterVolume}
        onMasterVolumeChange={handleMasterVolumeChange}
        onEnsureAudio={ensureAudio}
        isRecording={isRecording}
        recordingSeconds={recordingSeconds}
        onToggleRecording={() => void handleToggleRecording()}
      />

      <main className="console-grid">
        <Deck
          deckId="A"
          deckAudio={safeDeckA}
          track={deckA.track}
          isPlaying={deckA.isPlaying}
          playbackRate={deckA.playbackRate}
          loopStart={deckA.loopStart}
          loopEnd={deckA.loopEnd}
          activeLoopBeats={deckA.activeLoopBeats}
          stemsLoaded={deckA.stemsLoaded}
          stemsReloadAvailable={deckA.stemsReloadAvailable}
          isLoadingTrack={deckA.isLoadingTrack}
          onPlayPause={() => void handlePlayPause("A")}
          onCue={() => void handleCue("A")}
          onSync={() => void handleSync("A")}
          onSeek={(t) => void handleSeek("A", t)}
          onBeatJump={(beats) => void handleBeatJump("A", beats)}
          onNudgeStart={(dir) => handleNudgeStart("A", dir)}
          onNudgeEnd={() => handleNudgeEnd("A")}
          onPlaybackRateChange={(r) => void handlePlaybackRateChange("A", r)}
          onLoopSelect={(beats) => void handleLoopSelect("A", beats)}
          onHotCuesUpdated={handleHotCuesUpdated}
          onSweetSpotUpdated={handleSweetSpotUpdated}
          onBeatRollStart={(fraction) => handleBeatRollStart("A", fraction)}
          onBeatRollEnd={() => handleBeatRollEnd("A")}
          onTriggerStemSplit={(id) => void handleTriggerStemSplit(id)}
          onReloadStems={() => void handleReloadStems("A")}
          onError={showError}
        />

        <Mixer
          crossfader={crossfader}
          onCrossfaderChange={handleCrossfaderChange}
          onEnsureAudio={ensureAudio}
          armedMix={armedMix}
          transitionBeats={transitionBeats}
          transitionStatus={transitionStatus}
          canArmMix={Boolean(deckA.track && deckB.track)}
          onToggleArmMix={() => setArmedMix((prev) => !prev)}
          onTransitionBeatsChange={setTransitionBeats}
        />

        <Deck
          deckId="B"
          deckAudio={safeDeckB}
          track={deckB.track}
          isPlaying={deckB.isPlaying}
          playbackRate={deckB.playbackRate}
          loopStart={deckB.loopStart}
          loopEnd={deckB.loopEnd}
          activeLoopBeats={deckB.activeLoopBeats}
          stemsLoaded={deckB.stemsLoaded}
          stemsReloadAvailable={deckB.stemsReloadAvailable}
          isLoadingTrack={deckB.isLoadingTrack}
          onPlayPause={() => void handlePlayPause("B")}
          onCue={() => void handleCue("B")}
          onSync={() => void handleSync("B")}
          onSeek={(t) => void handleSeek("B", t)}
          onBeatJump={(beats) => void handleBeatJump("B", beats)}
          onNudgeStart={(dir) => handleNudgeStart("B", dir)}
          onNudgeEnd={() => handleNudgeEnd("B")}
          onPlaybackRateChange={(r) => void handlePlaybackRateChange("B", r)}
          onLoopSelect={(beats) => void handleLoopSelect("B", beats)}
          onHotCuesUpdated={handleHotCuesUpdated}
          onSweetSpotUpdated={handleSweetSpotUpdated}
          onBeatRollStart={(fraction) => handleBeatRollStart("B", fraction)}
          onBeatRollEnd={() => handleBeatRollEnd("B")}
          onTriggerStemSplit={(id) => void handleTriggerStemSplit(id)}
          onReloadStems={() => void handleReloadStems("B")}
          onError={showError}
        />
      </main>

      <div className="bottom-grid">
        <SamplerBank
          sampler={samplerRef.current}
          pads={pads}
          masterBpm={masterBpm}
          onPadsChange={setPads}
          onEnsureAudio={ensureAudio}
          onCaptureDeck={(deckId, padIdx, vocalsOnly) =>
            void handleCaptureDeck(deckId, padIdx, vocalsOnly)
          }
          onError={showError}
        />

        <CrateLibrary
          tracks={tracks}
          queue={queue}
          autoMix={autoMix}
          guestRequests={guestRequests}
          onTracksMerged={(incoming) =>
            setTracks((prev) => {
              const map = new Map(prev.map((t) => [t.id, t]));
              for (const t of incoming) map.set(t.id, t);
              return Array.from(map.values());
            })
          }
          onTrackAdded={(track) =>
            setTracks((prev) => {
              const idx = prev.findIndex((t) => t.id === track.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = track;
                return next;
              }
              return [track, ...prev];
            })
          }
          onLoadToDeck={(deckId, track) => void handleLoadToDeck(deckId, track)}
          onTriggerStemSplit={(id) => void handleTriggerStemSplit(id)}
          onSplitAllStems={() => void handleSplitAllStems()}
          onToggleAutoMix={() => setAutoMix((prev) => !prev)}
          onAddToQueue={(track) => setQueue((prev) => [...prev, track])}
          onRemoveFromQueue={(index) =>
            setQueue((prev) => prev.filter((_, i) => i !== index))
          }
          onClearQueue={() => setQueue([])}
          onDismissGuestRequest={(reqId) => void handleDismissGuestRequest(reqId)}
          onError={showError}
        />
      </div>

      {errorToast && (
        <div className="toast-error" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span style={{ flex: 1 }}>{errorToast}</span>
          <button
            type="button"
            className="icon-btn btn-sm"
            onClick={() => setErrorToast(null)}
            aria-label="Close error"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

export function App() {
  const isGuest = new URLSearchParams(window.location.search).get("guest") === "1";
  return isGuest ? <GuestView /> : <DjConsole />;
}

export default App;
