import { useEffect, useState } from "react";
import { Pause, Play, RotateCcw, Sparkles } from "lucide-react";
import { saveHotCues, saveSweetSpot } from "../api/client";
import type { DeckAudio } from "../audio/DeckAudio";
import type { DeckId, HotCue, StemName, TrackInfo } from "../types/dj";
import { WaveformCanvas } from "./WaveformCanvas";

interface DeckProps {
  deckId: DeckId;
  deckAudio: DeckAudio;
  track: TrackInfo | null;
  isPlaying: boolean;
  playbackRate: number;
  loopStart: number | null;
  loopEnd: number | null;
  activeLoopBeats: number | null;
  stemsLoaded: boolean;
  stemsReloadAvailable: boolean;
  isLoadingTrack: boolean;
  onPlayPause: () => void;
  onCue: () => void;
  onSync: () => void;
  onSeek: (time: number) => void;
  onBeatJump: (beats: number) => void;
  onNudgeStart: (dir: -1 | 1) => void;
  onNudgeEnd: () => void;
  onPlaybackRateChange: (rate: number) => void;
  onLoopSelect: (beats: number | null) => void;
  onHotCuesUpdated: (trackId: string, cues: HotCue[]) => void;
  onSweetSpotUpdated: (
    trackId: string,
    sweetSpotIn: number | null,
    sweetSpotOut: number | null
  ) => void;
  onBeatRollStart: (fraction: number) => void;
  onBeatRollEnd: () => void;
  onTriggerStemSplit: (trackId: string) => void;
  onReloadStems: () => void;
  onError: (message: string) => void;
}

const HOT_CUE_COLORS = ["#22d3ee", "#a855f7", "#f59e0b", "#22c55e"] as const;
const LOOP_BEATS = [1, 2, 4, 8] as const;
const BEAT_JUMPS = [-4, -1, 1, 4] as const;
const BEAT_ROLLS: readonly { label: string; fraction: number }[] = [
  { label: "1/2", fraction: 0.5 },
  { label: "1/4", fraction: 0.25 },
  { label: "1/8", fraction: 0.125 },
];

function formatSweetSpotTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

const STEM_META: readonly { key: StemName; label: string }[] = [
  { key: "vocals", label: "Vocals" },
  { key: "drums", label: "Drums" },
  { key: "bass", label: "Bass" },
  { key: "other", label: "Melody" },
];

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function Deck({
  deckId,
  deckAudio,
  track,
  isPlaying,
  playbackRate,
  loopStart,
  loopEnd,
  activeLoopBeats,
  stemsLoaded,
  stemsReloadAvailable,
  isLoadingTrack,
  onPlayPause,
  onCue,
  onSync,
  onSeek,
  onBeatJump,
  onNudgeStart,
  onNudgeEnd,
  onPlaybackRateChange,
  onLoopSelect,
  onHotCuesUpdated,
  onSweetSpotUpdated,
  onBeatRollStart,
  onBeatRollEnd,
  onTriggerStemSplit,
  onReloadStems,
  onError,
}: DeckProps) {
  const [elapsed, setElapsed] = useState(0);
  const [activeRoll, setActiveRoll] = useState<number | null>(null);
  const [stemLevels, setStemLevels] = useState<Record<StemName, number>>({
    vocals: 1,
    drums: 1,
    bass: 1,
    other: 1,
  });
  const [stemMuted, setStemMuted] = useState<Record<StemName, boolean>>({
    vocals: false,
    drums: false,
    bass: false,
    other: false,
  });

  // Reset stem strip UI and Web Audio stem gains when a new track loads or stems reload
  useEffect(() => {
    setStemLevels({ vocals: 1, drums: 1, bass: 1, other: 1 });
    setStemMuted({ vocals: false, drums: false, bass: false, other: false });
    for (const { key } of STEM_META) {
      deckAudio.setStemGain(key, 1);
    }
  }, [deckAudio, track?.id, stemsLoaded]);

  // Update elapsed / remaining clock smoothly
  useEffect(() => {
    let frameId = 0;
    const tick = () => {
      setElapsed(deckAudio.getCurrentTime());
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [deckAudio]);

  const effectiveBpm = track && track.bpm > 0 ? track.bpm * playbackRate : 0;
  const duration = track?.duration ?? 0;
  const remaining = Math.max(0, duration - elapsed);
  const hotCues = track?.hot_cues ?? [];

  const handleHotCueSlotClick = async (slot: number) => {
    if (!track) return;
    const existing = hotCues.find((c) => c.slot === slot);
    if (existing) {
      onSeek(existing.time);
      return;
    }

    const nextCue: HotCue = {
      slot,
      time: deckAudio.getCurrentTime(),
      label: `${slot + 1}`,
      color: HOT_CUE_COLORS[slot % HOT_CUE_COLORS.length],
    };
    const nextCues = [...hotCues.filter((c) => c.slot !== slot), nextCue].sort((a, b) => a.slot - b.slot);
    onHotCuesUpdated(track.id, nextCues);
    try {
      const updated = await saveHotCues(track.id, nextCues);
      onHotCuesUpdated(track.id, updated.hot_cues);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save hot cue.");
    }
  };

  const handleHotCueClear = async (slot: number) => {
    if (!track) return;
    const nextCues = hotCues.filter((c) => c.slot !== slot);
    onHotCuesUpdated(track.id, nextCues);
    try {
      const updated = await saveHotCues(track.id, nextCues);
      onHotCuesUpdated(track.id, updated.hot_cues);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to clear hot cue.");
    }
  };

  const updateSweetSpot = async (
    nextIn: number | null,
    nextOut: number | null,
    fallbackError: string
  ) => {
    if (!track) return;
    const prevIn = track.sweet_spot_in ?? null;
    const prevOut = track.sweet_spot_out ?? null;
    onSweetSpotUpdated(track.id, nextIn, nextOut);
    try {
      const updated = await saveSweetSpot(track.id, nextIn, nextOut);
      onSweetSpotUpdated(
        track.id,
        updated.sweet_spot_in ?? null,
        updated.sweet_spot_out ?? null
      );
    } catch (err) {
      onSweetSpotUpdated(track.id, prevIn, prevOut);
      onError(err instanceof Error ? err.message : fallbackError);
    }
  };

  const handleSetSweetSpot = (kind: "in" | "out") => {
    if (!track) return;
    const now = deckAudio.getCurrentTime();
    const nextIn = kind === "in" ? now : (track.sweet_spot_in ?? null);
    const nextOut = kind === "out" ? now : (track.sweet_spot_out ?? null);
    return updateSweetSpot(nextIn, nextOut, "Failed to save sweet spot.");
  };

  const handleClearSweetSpot = (kind: "in" | "out") => {
    if (!track) return;
    const nextIn = kind === "in" ? null : (track.sweet_spot_in ?? null);
    const nextOut = kind === "out" ? null : (track.sweet_spot_out ?? null);
    return updateSweetSpot(nextIn, nextOut, "Failed to clear sweet spot.");
  };

  const applyStemState = (levels: Record<StemName, number>, muted: Record<StemName, boolean>) => {
    setStemLevels(levels);
    setStemMuted(muted);
    for (const { key } of STEM_META) {
      deckAudio.setStemGain(key, muted[key] ? 0 : levels[key]);
    }
  };

  const handleStemLevelChange = (stem: StemName, value: number) => {
    const nextLevels = { ...stemLevels, [stem]: value };
    const nextMuted = { ...stemMuted, [stem]: value === 0 ? stemMuted[stem] : false };
    applyStemState(nextLevels, nextMuted);
  };

  const handleStemMuteToggle = (stem: StemName) => {
    const nextMuted = { ...stemMuted, [stem]: !stemMuted[stem] };
    applyStemState(stemLevels, nextMuted);
  };

  const isVocalsOnly =
    stemsLoaded && !stemMuted.vocals && stemMuted.drums && stemMuted.bass && stemMuted.other;
  const isBeatOnly =
    stemsLoaded && stemMuted.vocals && !stemMuted.drums && !stemMuted.bass && !stemMuted.other;

  const handleVocalsOnlyToggle = () => {
    if (isVocalsOnly) {
      applyStemState(stemLevels, { vocals: false, drums: false, bass: false, other: false });
    } else {
      applyStemState(stemLevels, { vocals: false, drums: true, bass: true, other: true });
    }
  };

  const handleBeatOnlyToggle = () => {
    if (isBeatOnly) {
      applyStemState(stemLevels, { vocals: false, drums: false, bass: false, other: false });
    } else {
      applyStemState(stemLevels, { vocals: true, drums: false, bass: false, other: false });
    }
  };

  const deckClass = deckId === "A" ? "deck-panel-a" : "deck-panel-b";
  const badgeClass = deckId === "A" ? "deck-badge-a" : "deck-badge-b";
  const btnDeckClass = deckId === "A" ? "btn-deck-a" : "btn-deck-b";
  const playBtnClass = deckId === "A" ? "btn-play-a" : "btn-play-b";
  const rangeClass = deckId === "A" ? "range-a" : "range-b";

  return (
    <section
      className={`panel ${deckClass}${isPlaying ? " deck-live" : ""}`}
      aria-label={`Deck ${deckId}`}
    >
      <div className="deck-header">
        <div style={{ minWidth: 0 }}>
          <span className={`deck-badge ${badgeClass}`}>DECK {deckId}</span>
          <h2 className="deck-title" title={track?.title ?? "No track loaded"}>
            {isLoadingTrack ? "Loading audio..." : track ? track.title : "No Track Loaded"}
          </h2>
        </div>

        <div className="deck-stats">
          {track?.key && (
            <div className="stat-box" title="Musical Key (Camelot)">
              <span className="stat-label">Key</span>
              <span className="stat-value key-badge">{track.key}</span>
            </div>
          )}
          <div className="stat-box" title="Effective BPM (Base BPM × Tempo)">
            <span className="stat-label">BPM</span>
            <span className="stat-value">
              {effectiveBpm > 0 ? effectiveBpm.toFixed(1) : "--"}
            </span>
          </div>
          <div className="stat-box" title="Elapsed time">
            <span className="stat-label">Elapsed</span>
            <span className="stat-value">{formatTime(elapsed)}</span>
          </div>
          <div className="stat-box" title="Remaining time">
            <span className="stat-label">Remain</span>
            <span className="stat-value">-{formatTime(remaining)}</span>
          </div>
        </div>
      </div>

      <WaveformCanvas
        deckId={deckId}
        track={track}
        deckAudio={deckAudio}
        loopStart={loopStart}
        loopEnd={loopEnd}
        hotCues={hotCues}
        onSeek={onSeek}
        onHotCueClick={(cue) => onSeek(cue.time)}
      />

      <div className="deck-transport-row">
        <div className="transport-buttons">
          <button
            type="button"
            className={`btn ${btnDeckClass} ${playBtnClass} ${isPlaying ? "playing" : ""}`}
            onClick={onPlayPause}
            disabled={!track || isLoadingTrack}
            title={`Play or Pause Deck ${deckId} (Shortcut: ${deckId === "A" ? "Q" : "W"})`}
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            <span>{isPlaying ? "PAUSE" : "PLAY"}</span>
          </button>

          <button
            type="button"
            className={`btn ${btnDeckClass}`}
            onClick={onCue}
            disabled={!track || isLoadingTrack}
            title={`Return to Cue point (Shortcut: ${deckId === "A" ? "A" : "S"})`}
          >
            CUE
          </button>

          <button
            type="button"
            className="btn"
            onClick={onSync}
            disabled={!track || isLoadingTrack}
            title="Match this deck's BPM to the opposite deck"
          >
            SYNC
          </button>
        </div>

        <div className="pitch-control" title="Adjust tempo (±16%)">
          <span className="control-label">Tempo</span>
          <input
            type="range"
            className={rangeClass}
            min={0.84}
            max={1.16}
            step={0.001}
            value={playbackRate}
            onChange={(e) => onPlaybackRateChange(parseFloat(e.target.value))}
            style={{ maxWidth: 130 }}
            aria-label={`Deck ${deckId} Tempo`}
          />
          <span className="mono-readout">
            {playbackRate >= 1 ? "+" : ""}
            {((playbackRate - 1) * 100).toFixed(1)}%
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onPlaybackRateChange(1)}
            title="Reset tempo to 0.0%"
            aria-label={`Reset Deck ${deckId} Tempo`}
          >
            <RotateCcw size={12} />
          </button>
          <div className="nudge-group" role="group" aria-label={`Deck ${deckId} Pitch Nudge`}>
            <button
              type="button"
              className="btn btn-sm nudge-btn"
              disabled={!track || isLoadingTrack}
              onMouseDown={() => onNudgeStart(-1)}
              onMouseUp={onNudgeEnd}
              onMouseLeave={onNudgeEnd}
              onTouchStart={() => onNudgeStart(-1)}
              onTouchEnd={onNudgeEnd}
              onTouchCancel={onNudgeEnd}
              title="Pitch bend down (-4% while held)"
              aria-label={`Deck ${deckId} Pitch Nudge Down`}
            >
              -
            </button>
            <button
              type="button"
              className="btn btn-sm nudge-btn"
              disabled={!track || isLoadingTrack}
              onMouseDown={() => onNudgeStart(1)}
              onMouseUp={onNudgeEnd}
              onMouseLeave={onNudgeEnd}
              onTouchStart={() => onNudgeStart(1)}
              onTouchEnd={onNudgeEnd}
              onTouchCancel={onNudgeEnd}
              title="Pitch bend up (+4% while held)"
              aria-label={`Deck ${deckId} Pitch Nudge Up`}
            >
              +
            </button>
          </div>
        </div>
      </div>

      <div className="beat-jump-row">
        <span className="control-label">Beat Jump</span>
        <div className="beat-jump-buttons">
          {BEAT_JUMPS.map((beats) => (
            <button
              key={beats}
              type="button"
              className="btn btn-sm"
              disabled={!track || isLoadingTrack}
              onClick={() => onBeatJump(beats)}
              title={`Jump ${beats > 0 ? `+${beats}` : beats} beat${Math.abs(beats) > 1 ? "s" : ""}`}
            >
              {beats > 0 ? `+${beats}` : beats}
            </button>
          ))}
        </div>
        <span className="control-label" style={{ marginLeft: 8 }}>Beat Roll</span>
        <div className="beat-jump-buttons">
          {BEAT_ROLLS.map(({ label, fraction }) => (
            <button
              key={label}
              type="button"
              className={`btn btn-sm ${activeRoll === fraction ? btnDeckClass + " active" : ""}`}
              disabled={!track || isLoadingTrack}
              onMouseDown={() => {
                setActiveRoll(fraction);
                onBeatRollStart(fraction);
              }}
              onMouseUp={() => {
                setActiveRoll(null);
                onBeatRollEnd();
              }}
              onMouseLeave={() => {
                if (activeRoll !== null) {
                  setActiveRoll(null);
                  onBeatRollEnd();
                }
              }}
              onTouchStart={(e) => {
                e.preventDefault();
                setActiveRoll(fraction);
                onBeatRollStart(fraction);
              }}
              onTouchEnd={() => {
                setActiveRoll(null);
                onBeatRollEnd();
              }}
              onTouchCancel={() => {
                setActiveRoll(null);
                onBeatRollEnd();
              }}
              title={`Hold for ${label} beat roll (slip mode)`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="sweet-spot-row">
        <span className="control-label">Sweet Spot</span>
        <div className="sweet-spot-controls">
          <div className="sweet-spot-group">
            <button
              type="button"
              className={`btn btn-sm ${track?.sweet_spot_in != null ? "sweet-in-set" : ""}`}
              disabled={!track || isLoadingTrack}
              onClick={() => void handleSetSweetSpot("in")}
              title="Set Mix-In Sweet Spot at current playhead"
            >
              Set In{track?.sweet_spot_in != null ? ` (${formatSweetSpotTime(track.sweet_spot_in)})` : ""}
            </button>
            {track?.sweet_spot_in != null && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleClearSweetSpot("in")}
                title="Clear Mix-In Sweet Spot"
                aria-label="Clear Mix-In Sweet Spot"
              >
                ×
              </button>
            )}
          </div>
          <div className="sweet-spot-group">
            <button
              type="button"
              className={`btn btn-sm ${track?.sweet_spot_out != null ? "sweet-out-set" : ""}`}
              disabled={!track || isLoadingTrack}
              onClick={() => void handleSetSweetSpot("out")}
              title="Set Mix-Out Sweet Spot at current playhead"
            >
              Set Out{track?.sweet_spot_out != null ? ` (${formatSweetSpotTime(track.sweet_spot_out)})` : ""}
            </button>
            {track?.sweet_spot_out != null && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleClearSweetSpot("out")}
                title="Clear Mix-Out Sweet Spot"
                aria-label="Clear Mix-Out Sweet Spot"
              >
                ×
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="deck-subgrid">
        <div className="subpanel">
          <div className="subpanel-header">
            <span>Hot Cues</span>
            <span style={{ fontSize: 10, color: "var(--text-muted)" }}>Click set • Right-click clear</span>
          </div>
          <div className="hotcue-grid">
            {[0, 1, 2, 3].map((slot) => {
              const cue = hotCues.find((c) => c.slot === slot);
              return (
                <button
                  key={slot}
                  type="button"
                  className={`hotcue-btn ${cue ? "set" : ""}`}
                  style={
                    cue
                      ? {
                          borderColor: cue.color,
                          backgroundColor: `${cue.color}22`,
                          color: "#f8fafc",
                        }
                      : undefined
                  }
                  disabled={!track}
                  onClick={() => void handleHotCueSlotClick(slot)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (cue) void handleHotCueClear(slot);
                  }}
                  title={
                    cue
                      ? `Jump to Cue ${slot + 1} (${formatTime(cue.time)})`
                      : `Set Hot Cue ${slot + 1} at current playhead`
                  }
                >
                  <span>{cue ? `C${slot + 1}` : `+${slot + 1}`}</span>
                  {cue && (
                    <>
                      <span style={{ fontSize: 10, fontFamily: "var(--font-mono)", opacity: 0.85 }}>
                        {formatTime(cue.time)}
                      </span>
                      <span
                        className="hotcue-clear"
                        role="button"
                        aria-label={`Clear Hot Cue ${slot + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleHotCueClear(slot);
                        }}
                      >
                        ×
                      </span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="subpanel">
          <div className="subpanel-header">
            <span>Auto-Loop</span>
            <span style={{ fontSize: 10, color: "var(--text-muted)" }}>Beats</span>
          </div>
          <div className="loop-grid">
            {LOOP_BEATS.map((beats) => (
              <button
                key={beats}
                type="button"
                className={`btn btn-sm loop-btn ${activeLoopBeats === beats ? "active" : ""}`}
                disabled={!track}
                onClick={() => onLoopSelect(beats)}
                title={`Loop ${beats} beat${beats > 1 ? "s" : ""} from playhead`}
              >
                {beats}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-sm"
              disabled={!track || loopStart === null}
              onClick={() => onLoopSelect(null)}
              title="Exit active loop"
            >
              EXIT
            </button>
          </div>
        </div>
      </div>

      <div className="stems-panel">
        <div className="subpanel-header">
          <span>4-Stem Isolation</span>
          {track && (
            <span className={`status-badge status-${track.stems_status}`}>
              {track.stems_status.replace("_", " ")}
            </span>
          )}
        </div>

        {!track ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            Load a track to isolate Vocals, Drums, Bass, and Melody.
          </div>
        ) : stemsLoaded ? (
          <>
            <div className="stems-actions">
              <button
                type="button"
                className={`btn btn-sm ${isVocalsOnly ? btnDeckClass + " active" : ""}`}
                onClick={handleVocalsOnlyToggle}
              >
                VOCALS ONLY
              </button>
              <button
                type="button"
                className={`btn btn-sm ${isBeatOnly ? btnDeckClass + " active" : ""}`}
                onClick={handleBeatOnlyToggle}
              >
                BEAT ONLY
              </button>
            </div>
            <div className="stems-grid">
              {STEM_META.map(({ key, label }) => (
                <div key={key} className="stem-strip">
                  <div className="stem-strip-top">
                    <span>{label}</span>
                    <button
                      type="button"
                      className={`kill-btn ${stemMuted[key] ? "killed" : ""}`}
                      onClick={() => handleStemMuteToggle(key)}
                    >
                      {stemMuted[key] ? "MUTED" : "M"}
                    </button>
                  </div>
                  <input
                    type="range"
                    className={rangeClass}
                    min={0}
                    max={1}
                    step={0.01}
                    value={stemLevels[key]}
                    onChange={(e) => handleStemLevelChange(key, parseFloat(e.target.value))}
                    aria-label={`Deck ${deckId} ${label} level`}
                  />
                </div>
              ))}
            </div>
          </>
        ) : stemsReloadAvailable ? (
          <div className="stems-actions">
            <button type="button" className="btn btn-primary" onClick={onReloadStems}>
              <Sparkles size={14} />
              <span>Stems Ready — Reload Stems</span>
            </button>
          </div>
        ) : track.stems_status === "queued" || track.stems_status === "splitting" ? (
          <div style={{ color: "#fde68a", fontSize: 12 }}>
            Splitting stems in background… You can keep mixing while it finishes.
          </div>
        ) : (
          <div className="stems-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onTriggerStemSplit(track.id)}
            >
              <Sparkles size={13} />
              <span>Split Stems</span>
            </button>
            <span style={{ color: "var(--text-muted)", fontSize: 11 }}>
              Separates Vocals, Drums, Bass &amp; Melody
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
