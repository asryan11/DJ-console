import { useState } from "react";
import { Headphones } from "lucide-react";
import { audioEngine } from "../audio/AudioEngine";
import type { DeckAudio } from "../audio/DeckAudio";
import type { DeckId, TransitionBeats } from "../types/dj";

interface MixerProps {
  crossfader: number;
  onCrossfaderChange: (pos: number) => void;
  onEnsureAudio: () => Promise<void>;
  armedMix: boolean;
  transitionBeats: TransitionBeats;
  transitionStatus: string | null;
  canArmMix: boolean;
  onToggleArmMix: () => void;
  onTransitionBeatsChange: (beats: TransitionBeats) => void;
}

interface ChannelState {
  volume: number;
  high: number;
  mid: number;
  low: number;
  killHigh: boolean;
  killMid: boolean;
  killLow: boolean;
  filter: number;
  echo: number;
  reverb: number;
  cue: boolean;
}

const DEFAULT_CHANNEL_STATE: ChannelState = {
  volume: 1,
  high: 0,
  mid: 0,
  low: 0,
  killHigh: false,
  killMid: false,
  killLow: false,
  filter: 0,
  echo: 0,
  reverb: 0,
  cue: false,
};

type EqBand = "high" | "mid" | "low";

const EQ_BANDS: readonly { key: EqBand; killKey: "killHigh" | "killMid" | "killLow"; label: string }[] = [
  { key: "high", killKey: "killHigh", label: "HIGH" },
  { key: "mid", killKey: "killMid", label: "MID" },
  { key: "low", killKey: "killLow", label: "LOW" },
];

export function Mixer({
  crossfader,
  onCrossfaderChange,
  onEnsureAudio,
  armedMix,
  transitionBeats,
  transitionStatus,
  canArmMix,
  onToggleArmMix,
  onTransitionBeatsChange,
}: MixerProps) {
  const [channelA, setChannelA] = useState<ChannelState>(DEFAULT_CHANNEL_STATE);
  const [channelB, setChannelB] = useState<ChannelState>(DEFAULT_CHANNEL_STATE);
  const [cueMix, setCueMix] = useState<number>(0);
  const [sweepFx, setSweepFx] = useState<number>(0);

  const getDeckAudio = (deckId: DeckId): DeckAudio | undefined =>
    deckId === "A" ? audioEngine.deckA : audioEngine.deckB;

  const updateChannel = (
    deckId: DeckId,
    updater: (prev: ChannelState) => ChannelState,
    applyAudio: (deck: DeckAudio) => void
  ) => {
    const setState = deckId === "A" ? setChannelA : setChannelB;
    setState((prev) => updater(prev));
    void onEnsureAudio().then(() => {
      const deck = getDeckAudio(deckId);
      if (deck) applyAudio(deck);
    });
  };

  const renderChannel = (deckId: DeckId, state: ChannelState) => {
    const rangeClass = deckId === "A" ? "range-a" : "range-b";
    const accentColor = deckId === "A" ? "var(--deck-a)" : "var(--deck-b)";

    return (
      <div className="mixer-channel" key={deckId}>
        <div className="mixer-ch-title" style={{ color: accentColor }}>
          CH {deckId}
        </div>

        {/* 3-Band EQ */}
        {EQ_BANDS.map(({ key, killKey, label }) => {
          const val = state[key];
          const killed = state[killKey];
          return (
            <div className="eq-row" key={key}>
              <div className="eq-row-head">
                <span>
                  {label} ({val > 0 ? `+${val.toFixed(0)}` : val.toFixed(0)} dB)
                </span>
                <button
                  type="button"
                  className={`kill-btn ${killed ? "killed" : ""}`}
                  onClick={() =>
                    updateChannel(
                      deckId,
                      (prev) => ({ ...prev, [killKey]: !prev[killKey] }),
                      (deck) => deck.setEQKill(key, !killed)
                    )
                  }
                  title={`Kill ${label} frequencies on Deck ${deckId}`}
                >
                  KILL
                </button>
              </div>
              <input
                type="range"
                className={rangeClass}
                min={-18}
                max={6}
                step={0.5}
                value={val}
                onDoubleClick={() =>
                  updateChannel(
                    deckId,
                    (prev) => ({ ...prev, [key]: 0 }),
                    (deck) => deck.setEQ(key, 0)
                  )
                }
                onChange={(e) => {
                  const next = parseFloat(e.target.value);
                  updateChannel(
                    deckId,
                    (prev) => ({ ...prev, [key]: next }),
                    (deck) => deck.setEQ(key, next)
                  );
                }}
                aria-label={`Deck ${deckId} ${label} EQ`}
              />
            </div>
          );
        })}

        {/* Filter */}
        <div className="eq-row">
          <div className="eq-row-head">
            <span>
              FILTER{" "}
              {Math.abs(state.filter) < 0.03
                ? "(OFF)"
                : state.filter < 0
                ? "(LPF)"
                : "(HPF)"}
            </span>
            {Math.abs(state.filter) >= 0.03 && (
              <button
                type="button"
                className="kill-btn"
                onClick={() =>
                  updateChannel(
                    deckId,
                    (prev) => ({ ...prev, filter: 0 }),
                    (deck) => deck.setFilter(0)
                  )
                }
              >
                0
              </button>
            )}
          </div>
          <input
            type="range"
            className={rangeClass}
            min={-1}
            max={1}
            step={0.01}
            value={state.filter}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              updateChannel(
                deckId,
                (prev) => ({ ...prev, filter: next }),
                (deck) => deck.setFilter(next)
              );
            }}
            aria-label={`Deck ${deckId} Filter`}
            title="Left: Low-Pass Filter | Center: Off | Right: High-Pass Filter"
          />
        </div>

        {/* FX: Echo & Reverb */}
        <div className="eq-row">
          <div className="eq-row-head">
            <span>ECHO</span>
            <span>{Math.round(state.echo * 100)}%</span>
          </div>
          <input
            type="range"
            className={rangeClass}
            min={0}
            max={1}
            step={0.01}
            value={state.echo}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              updateChannel(
                deckId,
                (prev) => ({ ...prev, echo: next }),
                (deck) => deck.setEcho(next)
              );
            }}
            aria-label={`Deck ${deckId} Echo`}
          />
        </div>

        <div className="eq-row">
          <div className="eq-row-head">
            <span>REVERB</span>
            <span>{Math.round(state.reverb * 100)}%</span>
          </div>
          <input
            type="range"
            className={rangeClass}
            min={0}
            max={1}
            step={0.01}
            value={state.reverb}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              updateChannel(
                deckId,
                (prev) => ({ ...prev, reverb: next }),
                (deck) => deck.setReverb(next)
              );
            }}
            aria-label={`Deck ${deckId} Reverb`}
          />
        </div>

        {/* Channel Volume */}
        <div className="eq-row">
          <div className="eq-row-head">
            <span>VOL</span>
            <span>{Math.round(state.volume * 100)}%</span>
          </div>
          <input
            type="range"
            className={rangeClass}
            min={0}
            max={1}
            step={0.01}
            value={state.volume}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              updateChannel(
                deckId,
                (prev) => ({ ...prev, volume: next }),
                (deck) => deck.setVolume(next)
              );
            }}
            aria-label={`Deck ${deckId} Volume`}
          />
        </div>

        {/* PFL Cue Toggle */}
        <button
          type="button"
          className={`btn btn-sm ${
            deckId === "A" ? "btn-deck-a" : "btn-deck-b"
          } ${state.cue ? "active" : ""}`}
          onClick={() =>
            updateChannel(
              deckId,
              (prev) => ({ ...prev, cue: !prev.cue }),
              (deck) => deck.setCueEnabled(!state.cue)
            )
          }
          title={`Send Deck ${deckId} pre-fader audio to headphones`}
        >
          <Headphones size={13} />
          <span>CUE {deckId}</span>
        </button>
      </div>
    );
  };

  return (
    <section className="panel mixer-panel" aria-label="Mixer">
      <div className="section-header">
        <h2 className="section-title">Mixer</h2>
        <span style={{ fontSize: 11, color: "var(--text-muted)" }}>EQ • FX • Crossfader</span>
      </div>

      <div className="mixer-channels">
        {renderChannel("A", channelA)}
        {renderChannel("B", channelB)}
      </div>

      <div className="mixer-master-box">
        <div className="eq-row">
          <div className="eq-row-head">
            <span>CUE / MASTER BLEND</span>
            <span>{Math.round(cueMix * 100)}% Master</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={cueMix}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              setCueMix(next);
              void onEnsureAudio().then(() => audioEngine.setCueMix(next));
            }}
            aria-label="Cue Master Blend"
          />
        </div>

        <div className="eq-row">
          <div className="eq-row-head">
            <span>WASH OUT</span>
            <span>
              {sweepFx < 0.03 ? "OFF" : `${Math.round(sweepFx * 100)}%`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={sweepFx}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              setSweepFx(next);
              void onEnsureAudio().then(() => audioEngine.setSweepFx(next));
            }}
            onDoubleClick={() => {
              setSweepFx(0);
              void onEnsureAudio().then(() => audioEngine.setSweepFx(0));
            }}
            aria-label="Wash Out FX"
            title="Wash Out FX: High-Pass Filter + Echo Tail (0% to 100%, double-click to reset)"
          />
        </div>

        <div className="sweet-mix-box">
          <div className="sweet-mix-head">
            <span className="control-label">Sweet Spot Transition</span>
            {armedMix && transitionStatus && (
              <span className="sweet-mix-status">{transitionStatus}</span>
            )}
          </div>
          <div className="sweet-mix-controls">
            <button
              type="button"
              className={`btn btn-sm ${armedMix ? "btn-danger" : "btn-primary"}`}
              disabled={!armedMix && !canArmMix}
              onClick={onToggleArmMix}
              title={
                armedMix
                  ? "Cancel armed transition"
                  : canArmMix
                  ? "Arm automatic sweet-spot crossfade transition"
                  : "Load tracks on both decks to arm transition"
              }
            >
              {armedMix ? "Cancel Mix" : "Arm Mix"}
            </button>
            <div className="sweet-mix-beats" role="group" aria-label="Transition Beats">
              {([4, 8, 16] as const).map((beats) => (
                <button
                  key={beats}
                  type="button"
                  className={`btn btn-sm ${transitionBeats === beats ? "btn-deck-a active" : ""}`}
                  onClick={() => onTransitionBeatsChange(beats)}
                >
                  {beats}b
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="eq-row">
          <div className="crossfader-labels">
            <span style={{ color: "var(--deck-a)" }}>A</span>
            <span style={{ color: "var(--text-secondary)", fontWeight: 600 }}>CROSSFADER</span>
            <span style={{ color: "var(--deck-b)" }}>B</span>
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={crossfader}
            onChange={(e) => onCrossfaderChange(parseFloat(e.target.value))}
            onDoubleClick={() => onCrossfaderChange(0)}
            aria-label="Crossfader"
            title="Double-click or press Space to center"
          />
        </div>
      </div>
    </section>
  );
}
