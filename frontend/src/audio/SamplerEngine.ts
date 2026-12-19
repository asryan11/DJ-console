import type { AudioEngine } from "./AudioEngine";
import { audioBufferToWav, syncPlaybackRate } from "./math";
import {
  deleteSamplerPad,
  fetchSavedPads,
  samplerPadAudioUrl,
  saveSamplerPad,
} from "../api/client";
import type { DeckId } from "../types/dj";

export interface SamplerPad {
  id: number;
  label: string;
  sourceType: "sfx" | "file" | "capture" | "empty";
  loop: boolean;
  bpmSync: boolean;
  originalBpm: number | null;
  buffer: AudioBuffer | null;
  isPlaying: boolean;
}

const PAD_COUNT = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createEmptyPad(id: number): SamplerPad {
  return {
    id,
    label: `Pad ${id + 1}`,
    sourceType: "empty",
    loop: false,
    bpmSync: false,
    originalBpm: null,
    buffer: null,
    isPlaying: false,
  };
}

function createSynthBuffer(
  ctx: AudioContext,
  durationSec: number,
  fill: (data: Float32Array, sampleRate: number) => void
): AudioBuffer {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  fill(data, sampleRate);
  for (let i = 0; i < data.length; i++) {
    data[i] = clamp(data[i], -1, 1);
  }
  return buffer;
}

function sawSample(phase: number): number {
  const frac = phase - Math.floor(phase);
  return 2 * frac - 1;
}

function synthesizeAirhorn(ctx: AudioContext): AudioBuffer {
  return createSynthBuffer(ctx, 0.85, (data, sr) => {
    let p1 = 0;
    let p2 = 0;
    let p3 = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const progress = i / data.length;
      const pitchBend = progress > 0.7 ? 1 - 0.06 * ((progress - 0.7) / 0.3) : 1;
      const f1 = 440 * pitchBend;
      const f2 = 554.37 * pitchBend;
      const f3 = 659.25 * pitchBend;
      p1 += f1 / sr;
      p2 += f2 / sr;
      p3 += f3 / sr;
      const attack = Math.min(1, t / 0.012);
      const release = progress > 0.8 ? 1 - (progress - 0.8) / 0.2 : 1;
      const env = attack * Math.max(0, release);
      const brass = 0.45 * sawSample(p1) + 0.35 * sawSample(p2) + 0.25 * Math.sin(2 * Math.PI * p3);
      data[i] = brass * env * 0.75;
    }
  });
}

function synthesizeRiser(ctx: AudioContext): AudioBuffer {
  return createSynthBuffer(ctx, 1.5, (data, sr) => {
    let phase = 0;
    for (let i = 0; i < data.length; i++) {
      const progress = i / data.length;
      const freq = 120 * Math.pow(2400 / 120, progress);
      phase += freq / sr;
      const env = Math.pow(progress, 1.4) * (progress > 0.94 ? (1 - progress) / 0.06 : 1);
      const tone = 0.6 * sawSample(phase) + 0.4 * Math.sin(2 * Math.PI * phase * 0.5);
      const noise = (Math.random() * 2 - 1) * 0.35 * progress;
      data[i] = (tone + noise) * env * 0.7;
    }
  });
}

function synthesizeDrop(ctx: AudioContext): AudioBuffer {
  return createSynthBuffer(ctx, 0.9, (data, sr) => {
    let phase = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const progress = i / data.length;
      const freq = 38 + 132 * Math.exp(-t * 9);
      phase += freq / sr;
      const punch = t < 0.02 ? (Math.random() * 2 - 1) * (1 - t / 0.02) * 0.4 : 0;
      const env = Math.min(1, t / 0.005) * Math.pow(1 - progress, 1.6);
      data[i] = (Math.sin(2 * Math.PI * phase) * 0.85 + punch) * env;
    }
  });
}

function synthesizeClap(ctx: AudioContext): AudioBuffer {
  return createSynthBuffer(ctx, 0.24, (data, sr) => {
    const burstTimes = [0, 0.011, 0.022];
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      let burstEnv = 0;
      for (const bt of burstTimes) {
        if (t >= bt && t < bt + 0.009) {
          burstEnv = Math.max(burstEnv, 1 - (t - bt) / 0.009);
        }
      }
      const tailEnv = t >= 0.022 ? Math.exp(-(t - 0.022) * 22) * 0.75 : 0;
      const env = Math.max(burstEnv, tailEnv);
      data[i] = (Math.random() * 2 - 1) * env * 0.85;
    }
  });
}

const BUILT_IN_SFX: readonly {
  label: string;
  synth: (ctx: AudioContext) => AudioBuffer;
}[] = [
  { label: "Airhorn", synth: synthesizeAirhorn },
  { label: "Riser", synth: synthesizeRiser },
  { label: "Drop", synth: synthesizeDrop },
  { label: "Clap", synth: synthesizeClap },
];

/**
 * 8-pad hype sampler engine supporting synthesized SFX, local files,
 * and live deck audio captures with optional looping and BPM sync.
 */
export class SamplerEngine {
  private readonly engine: AudioEngine;
  private readonly pads: SamplerPad[];
  private readonly activeSources = new Map<number, AudioBufferSourceNode>();

  constructor(engine: AudioEngine) {
    this.engine = engine;
    this.pads = Array.from({ length: PAD_COUNT }, (_, id) => createEmptyPad(id));
  }

  public getPads(): SamplerPad[] {
    return this.pads.map((pad) => ({ ...pad }));
  }

  public initBuiltInSfx(): void {
    const ctx = this.engine.getContext();
    BUILT_IN_SFX.forEach((sfx, index) => {
      this.stopPad(index);
      const pad = this.getPadOrThrow(index);
      pad.label = sfx.label;
      pad.sourceType = "sfx";
      pad.loop = false;
      pad.bpmSync = false;
      pad.originalBpm = null;
      pad.buffer = sfx.synth(ctx);
      pad.isPlaying = false;
    });
  }

  public async loadFileToPad(padIndex: number, file: File): Promise<SamplerPad> {
    const initialPad = this.getPadOrThrow(padIndex);
    const arrayBuffer = await file.arrayBuffer();
    if (this.pads[padIndex] !== initialPad) {
      return { ...this.pads[padIndex] };
    }
    const ctx = this.engine.getContext();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const pad = this.pads[padIndex];
    if (!pad || pad !== initialPad) {
      return pad ? { ...pad } : { ...initialPad };
    }

    this.stopPad(padIndex);
    const stripped = file.name.replace(/\.[^/.]+$/, "").trim();
    pad.label = stripped || `Pad ${padIndex + 1}`;
    pad.sourceType = "file";
    pad.loop = false;
    pad.bpmSync = false;
    pad.originalBpm = null;
    pad.buffer = decoded;
    pad.isPlaying = false;
    this.persistPad(pad);
    return { ...pad };
  }

  public captureFromDeck(
    padIndex: number,
    deckId: DeckId,
    startSec: number,
    durationSec: number,
    vocalsOnly: boolean,
    deckBpm: number,
    label?: string
  ): SamplerPad | null {
    const pad = this.getPadOrThrow(padIndex);
    const deck = deckId === "A" ? this.engine.deckA : this.engine.deckB;
    const captured = deck.captureAudioSlice(startSec, durationSec, vocalsOnly);
    if (!captured) {
      return null;
    }

    this.stopPad(padIndex);
    pad.label = label ?? `Deck ${deckId} ${vocalsOnly ? "Vox" : "Slice"}`;
    pad.sourceType = "capture";
    pad.loop = false;
    pad.bpmSync = false;
    pad.originalBpm = Number.isFinite(deckBpm) && deckBpm > 0 ? deckBpm : null;
    pad.buffer = captured;
    pad.isPlaying = false;
    this.persistPad(pad);
    return { ...pad };
  }

  public setPadOptions(
    padIndex: number,
    opts: { loop?: boolean; bpmSync?: boolean; label?: string }
  ): SamplerPad {
    const pad = this.getPadOrThrow(padIndex);
    if (opts.loop !== undefined) {
      pad.loop = opts.loop;
      const active = this.activeSources.get(padIndex);
      if (active) {
        active.loop = opts.loop;
      }
    }
    if (opts.bpmSync !== undefined) {
      pad.bpmSync = opts.bpmSync;
    }
    if (opts.label !== undefined) {
      pad.label = opts.label;
    }
    this.persistPad(pad);
    return { ...pad };
  }

  public clearPad(padIndex: number): SamplerPad {
    this.stopPad(padIndex);
    const fresh = createEmptyPad(padIndex);
    this.pads[padIndex] = fresh;
    if (typeof fetch === "function") {
      void deleteSamplerPad(padIndex).catch(() => {});
    }
    return { ...fresh };
  }

  public async loadSavedPads(): Promise<SamplerPad[]> {
    if (typeof fetch !== "function") {
      return this.getPads();
    }
    try {
      const savedList = await fetchSavedPads();
      const ctx = this.engine.getContext();
      for (const info of savedList) {
        if (!Number.isInteger(info.pad_index) || info.pad_index < 0 || info.pad_index >= PAD_COUNT) {
          continue;
        }
        try {
          const response = await fetch(samplerPadAudioUrl(info.pad_index));
          if (!response.ok) {
            continue;
          }
          const arrayBuffer = await response.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arrayBuffer);
          this.stopPad(info.pad_index);
          const pad = this.pads[info.pad_index];
          pad.label = info.label;
          pad.sourceType = info.source_type;
          pad.loop = info.loop;
          pad.bpmSync = info.bpm_sync;
          pad.originalBpm = info.original_bpm;
          pad.buffer = decoded;
          pad.isPlaying = false;
        } catch {
          // Skip individual pad if audio fetch/decode fails
        }
      }
    } catch {
      // Backend offline or unavailable; keep existing pads
    }
    return this.getPads();
  }

  private persistPad(pad: SamplerPad): void {
    if (typeof fetch !== "function") {
      return;
    }
    if (!pad.buffer || pad.sourceType === "sfx" || pad.sourceType === "empty") {
      return;
    }
    try {
      const wavBlob = audioBufferToWav(pad.buffer);
      void saveSamplerPad(pad.id, wavBlob, {
        label: pad.label,
        loop: pad.loop,
        bpmSync: pad.bpmSync,
        originalBpm: pad.originalBpm,
        sourceType: pad.sourceType,
      }).catch(() => {});
    } catch {
      // Non-blocking persistence: never interrupt live audio
    }
  }

  public async triggerPad(padIndex: number, masterBpm?: number): Promise<boolean> {
    const initialPad = this.getPadOrThrow(padIndex);
    await this.engine.resume();
    const pad = this.pads[padIndex];
    if (!pad || pad !== initialPad || !pad.buffer) {
      return false;
    }

    this.stopPad(padIndex);

    const ctx = this.engine.getContext();
    const source = ctx.createBufferSource();
    source.buffer = pad.buffer;
    source.loop = pad.loop;

    const playbackRate =
      pad.bpmSync && pad.originalBpm && masterBpm
        ? syncPlaybackRate(pad.originalBpm, masterBpm)
        : 1;
    source.playbackRate.value = playbackRate;

    source.connect(this.engine.samplerInput);
    this.activeSources.set(padIndex, source);
    pad.isPlaying = true;

    source.onended = () => {
      if (this.activeSources.get(padIndex) === source) {
        this.activeSources.delete(padIndex);
        pad.isPlaying = false;
      }
    };

    source.start(0);
    return true;
  }

  public stopPad(padIndex: number): void {
    const pad = this.getPadOrThrow(padIndex);
    const active = this.activeSources.get(padIndex);
    if (active) {
      active.onended = null;
      try {
        active.stop();
      } catch {
        // Source may already be stopped
      }
      try {
        active.disconnect();
      } catch {
        // Source may already be disconnected
      }
      this.activeSources.delete(padIndex);
    }
    pad.isPlaying = false;
  }

  private getPadOrThrow(padIndex: number): SamplerPad {
    if (!Number.isInteger(padIndex) || padIndex < 0 || padIndex >= PAD_COUNT) {
      throw new RangeError(`Invalid sampler pad index: ${padIndex}`);
    }
    return this.pads[padIndex];
  }
}
