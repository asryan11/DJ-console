import { useEffect, useRef, useState } from "react";
import { FolderOpen, Square, Trash2 } from "lucide-react";
import type { SamplerEngine, SamplerPad } from "../audio/SamplerEngine";
import type { DeckId } from "../types/dj";

interface SamplerBankProps {
  sampler: SamplerEngine;
  pads: SamplerPad[];
  masterBpm: number | undefined;
  onPadsChange: (pads: SamplerPad[]) => void;
  onEnsureAudio: () => Promise<void>;
  onCaptureDeck: (deckId: DeckId, padIndex: number, vocalsOnly: boolean) => void;
  onError: (msg: string) => void;
}

export function SamplerBank({
  sampler,
  pads,
  masterBpm,
  onPadsChange,
  onEnsureAudio,
  onCaptureDeck,
  onError,
}: SamplerBankProps) {
  const [vocalsOnly, setVocalsOnly] = useState(false);
  const [flashPads, setFlashPads] = useState<Record<number, boolean>>({});
  const fileInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Poll playing state briefly when any pad is playing so UI reflects one-shot end
  useEffect(() => {
    const anyPlaying = pads.some((p) => p.isPlaying);
    if (!anyPlaying) return;
    const timer = window.setInterval(() => {
      onPadsChange(sampler.getPads());
    }, 120);
    return () => window.clearInterval(timer);
  }, [pads, sampler, onPadsChange]);

  const triggerFlash = (padIndex: number) => {
    setFlashPads((prev) => ({ ...prev, [padIndex]: true }));
    window.setTimeout(() => {
      setFlashPads((prev) => ({ ...prev, [padIndex]: false }));
    }, 180);
  };

  const handlePadClick = async (pad: SamplerPad) => {
    await onEnsureAudio();
    const freshPad = sampler.getPads()[pad.id];
    if (!freshPad?.buffer) return;
    if (freshPad.isPlaying && freshPad.loop) {
      sampler.stopPad(freshPad.id);
      onPadsChange(sampler.getPads());
      return;
    }
    const ok = await sampler.triggerPad(freshPad.id, masterBpm);
    if (ok) {
      triggerFlash(freshPad.id);
    }
    onPadsChange(sampler.getPads());
  };

  const handleFileSelect = async (padIndex: number, file: File | undefined) => {
    if (!file) return;
    try {
      await onEnsureAudio();
      await sampler.loadFileToPad(padIndex, file);
      onPadsChange(sampler.getPads());
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not decode sampler audio file.");
    }
  };

  const pickCaptureTargetPad = (): number => {
    const empty = pads.find((p) => p.sourceType === "empty");
    if (empty) return empty.id;
    // Fallback to pad 5..8 (index 4..7) before overwriting built-in SFX 0..3
    const nonSfx = pads.find((p) => p.sourceType !== "sfx");
    return nonSfx ? nonSfx.id : 4;
  };

  return (
    <section className="panel" aria-label="Sampler Bank">
      <div className="section-header">
        <div>
          <h2 className="section-title">Sampler Bank (8 Pads)</h2>
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
            Pads 1–4 preloaded with Hype SFX (Keys 1–4) • Capture live loops or load samples
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`pill-toggle ${vocalsOnly ? "active" : ""}`}
            onClick={() => setVocalsOnly((v) => !v)}
            title="Capture only the vocal stem when stems are loaded on the target deck"
            style={{ padding: "5px 9px", fontSize: 11 }}
          >
            Vocals Only: {vocalsOnly ? "ON" : "OFF"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-deck-a"
            onClick={() => onCaptureDeck("A", pickCaptureTargetPad(), vocalsOnly)}
            title="Capture active loop or 4-beat slice from Deck A into an empty pad"
          >
            Capture A
          </button>
          <button
            type="button"
            className="btn btn-sm btn-deck-b"
            onClick={() => onCaptureDeck("B", pickCaptureTargetPad(), vocalsOnly)}
            title="Capture active loop or 4-beat slice from Deck B into an empty pad"
          >
            Capture B
          </button>
        </div>
      </div>

      <div className="sampler-grid">
        {pads.map((pad) => {
          const isLit = pad.isPlaying || Boolean(flashPads[pad.id]);
          return (
            <div key={pad.id} className={`sampler-pad ${isLit ? "playing" : ""}`}>
              <button
                type="button"
                className="pad-trigger"
                onClick={() => void handlePadClick(pad)}
                title={
                  pad.buffer
                    ? `Trigger ${pad.label}${pad.loop ? " (Click again while looping to stop)" : ""}`
                    : "Empty pad — Load a file or Capture from a deck"
                }
              >
                <div className="pad-top-row">
                  <span>PAD {pad.id + 1}</span>
                  <span>{pad.sourceType.toUpperCase()}</span>
                </div>
                <div className="pad-label">{pad.label}</div>
              </button>

              <div className="pad-controls">
                <button
                  type="button"
                  className={`pill-toggle ${pad.loop ? "active" : ""}`}
                  onClick={() => {
                    sampler.setPadOptions(pad.id, { loop: !pad.loop });
                    onPadsChange(sampler.getPads());
                  }}
                >
                  Loop
                </button>
                <button
                  type="button"
                  className={`pill-toggle ${pad.bpmSync ? "active" : ""}`}
                  onClick={() => {
                    sampler.setPadOptions(pad.id, { bpmSync: !pad.bpmSync });
                    onPadsChange(sampler.getPads());
                  }}
                  title="Match pad playback speed to active deck BPM"
                >
                  BPM Sync
                </button>

                {pad.isPlaying && (
                  <button
                    type="button"
                    className="pill-toggle"
                    onClick={() => {
                      sampler.stopPad(pad.id);
                      onPadsChange(sampler.getPads());
                    }}
                    title="Stop pad"
                    aria-label={`Stop Pad ${pad.id + 1}`}
                  >
                    <Square size={10} />
                  </button>
                )}

                <button
                  type="button"
                  className="pill-toggle"
                  onClick={() => fileInputRefs.current[pad.id]?.click()}
                  title="Load audio file to pad"
                  aria-label={`Load file to Pad ${pad.id + 1}`}
                >
                  <FolderOpen size={11} />
                </button>

                <button
                  type="button"
                  className="pill-toggle"
                  onClick={() => {
                    sampler.clearPad(pad.id);
                    onPadsChange(sampler.getPads());
                  }}
                  title="Clear pad"
                  aria-label={`Clear Pad ${pad.id + 1}`}
                >
                  <Trash2 size={11} />
                </button>

                <input
                  ref={(el) => {
                    fileInputRefs.current[pad.id] = el;
                  }}
                  type="file"
                  accept=".mp3,.wav,.m4a,.flac,.ogg,audio/*"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    void handleFileSelect(pad.id, file);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
