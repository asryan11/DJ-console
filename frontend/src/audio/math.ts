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
