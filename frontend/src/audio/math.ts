import type { DeckId, TransitionBeats } from "../types/dj";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Equal-power crossfader gains for a position in [-1, 1].
 */
export function crossfaderGains(position: number): { gainA: number; gainB: number } {
  const clamped = clamp(position, -1, 1);
  const angle = ((clamped + 1) * Math.PI) / 4;
  return {
    gainA: Math.cos(angle),
    gainB: Math.sin(angle),
  };
}

/**
 * Compute playbackRate needed to match `sourceBpm` to `targetBpm`, clamped to [0.5, 2.0].
 */
export function syncPlaybackRate(sourceBpm: number, targetBpm: number): number {
  if (!Number.isFinite(sourceBpm) || !Number.isFinite(targetBpm) || sourceBpm <= 0 || targetBpm <= 0) {
    return 1;
  }
  return clamp(targetBpm / sourceBpm, 0.5, 2.0);
}

/**
 * Map a bipolar filter knob in [-1, 1] to Web Audio BiquadFilter parameters.
 */
export function filterParams(knob: number): {
  type: "lowpass" | "highpass";
  frequency: number;
  bypass: boolean;
} {
  const clamped = clamp(knob, -1, 1);
  if (Math.abs(clamped) < 0.03) {
    return {
      type: "lowpass",
      frequency: 20000,
      bypass: true,
    };
  }
  if (clamped < 0) {
    return {
      type: "lowpass",
      frequency: 20000 * Math.pow(120 / 20000, -clamped),
      bypass: false,
    };
  }
  return {
    type: "highpass",
    frequency: 20 * Math.pow(8000 / 20, clamped),
    bypass: false,
  };
}

/**
 * Compute a seek time on the target deck that aligns its beat phase with the source deck,
 * choosing the beat nearest `targetCurrentTime` and clamping to `[0, duration]`.
 */
export function phaseAlignedSeekTime(
  targetCurrentTime: number,
  targetBpm: number,
  targetBeatOffset: number,
  sourceCurrentTime: number,
  sourceBpm: number,
  sourceBeatOffset: number,
  duration: number
): number {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (
    !Number.isFinite(targetBpm) ||
    !Number.isFinite(sourceBpm) ||
    targetBpm <= 0 ||
    sourceBpm <= 0
  ) {
    return clamp(targetCurrentTime, 0, safeDuration);
  }

  const sourceBeatSec = 60 / sourceBpm;
  const sourcePhase =
    (((sourceCurrentTime - sourceBeatOffset) % sourceBeatSec) + sourceBeatSec) %
    sourceBeatSec /
    sourceBeatSec;

  const targetBeatSec = 60 / targetBpm;
  const k = Math.round((targetCurrentTime - targetBeatOffset) / targetBeatSec - sourcePhase);
  const candidate = targetBeatOffset + (k + sourcePhase) * targetBeatSec;
  return clamp(candidate, 0, safeDuration);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Encode an AudioBuffer as a 16-bit PCM RIFF/WAVE Blob.
 */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = Math.max(1, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = length * blockAlign;

  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = clamp(channels[ch][i] ?? 0, -1, 1);
      const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }

  return new Blob([view], { type: "audio/wav" });
}

/**
 * Compute transition timing plan for an outgoing deck and incoming sweet spot.
 */
export function computeTransitionPlan(params: {
  outgoingDuration: number;
  outgoingBpm: number;
  outgoingPlaybackRate: number;
  sweetSpotOut?: number | null;
  sweetSpotIn?: number | null;
  transitionBeats: TransitionBeats;
}): {
  transitionSeconds: number;
  triggerAtTime: number;
  mixOutTime: number;
  entryTime: number;
} {
  const safeDuration =
    Number.isFinite(params.outgoingDuration) && params.outgoingDuration > 0
      ? params.outgoingDuration
      : 0;
  const effectiveBpm =
    Number.isFinite(params.outgoingBpm) && params.outgoingBpm > 0
      ? params.outgoingBpm * params.outgoingPlaybackRate
      : 120;
  const transitionSeconds = (params.transitionBeats * 60) / effectiveBpm;
  const mixOutTime =
    params.sweetSpotOut != null && params.sweetSpotOut > 0
      ? clamp(params.sweetSpotOut, 0, safeDuration)
      : Math.max(0, safeDuration - 2);
  const triggerAtTime = Math.max(0, mixOutTime - transitionSeconds);
  const entryTime = Math.max(0, params.sweetSpotIn ?? 0);

  return {
    transitionSeconds,
    triggerAtTime,
    mixOutTime,
    entryTime,
  };
}

/**
 * Compute crossfader position in [-1, 1] for a transition sweep from `fromDeck` at `progress` in [0, 1].
 */
export function crossfadeSweepValue(fromDeck: DeckId, progress: number): number {
  const p = clamp(progress, 0, 1);
  return fromDeck === "A" ? -1 + 2 * p : 1 - 2 * p;
}
