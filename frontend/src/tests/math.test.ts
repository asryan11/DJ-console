import { describe, expect, it } from "vitest";
import {
  audioBufferToWav,
  computeTransitionPlan,
  crossfaderGains,
  crossfadeSweepValue,
  filterParams,
  phaseAlignedSeekTime,
  syncPlaybackRate,
} from "../audio/math";

describe("crossfaderGains", () => {
  it("gives full A and zero B at -1", () => {
    const { gainA, gainB } = crossfaderGains(-1);
    expect(gainA).toBeCloseTo(1, 5);
    expect(gainB).toBeCloseTo(0, 5);
  });

  it("gives zero A and full B at +1", () => {
    const { gainA, gainB } = crossfaderGains(1);
    expect(gainA).toBeCloseTo(0, 5);
    expect(gainB).toBeCloseTo(1, 5);
  });

  it("uses equal-power (~0.7071) at center 0", () => {
    const { gainA, gainB } = crossfaderGains(0);
    expect(gainA).toBeCloseTo(Math.SQRT1_2, 4);
    expect(gainB).toBeCloseTo(Math.SQRT1_2, 4);
  });

  it("clamps positions outside [-1, 1]", () => {
    expect(crossfaderGains(-2).gainA).toBeCloseTo(1, 5);
    expect(crossfaderGains(-2).gainB).toBeCloseTo(0, 5);
    expect(crossfaderGains(3).gainA).toBeCloseTo(0, 5);
    expect(crossfaderGains(3).gainB).toBeCloseTo(1, 5);
  });
});

describe("syncPlaybackRate", () => {
  it("computes ratio targetBpm / sourceBpm", () => {
    expect(syncPlaybackRate(100, 125)).toBeCloseTo(1.25, 6);
  });

  it("returns 1 when either BPM is <= 0", () => {
    expect(syncPlaybackRate(0, 120)).toBe(1);
    expect(syncPlaybackRate(120, 0)).toBe(1);
    expect(syncPlaybackRate(-90, 120)).toBe(1);
  });

  it("clamps playback rate to [0.5, 2.0]", () => {
    expect(syncPlaybackRate(100, 300)).toBe(2.0);
    expect(syncPlaybackRate(200, 50)).toBe(0.5);
  });
});

describe("filterParams", () => {
  it("bypasses near center (|knob| < 0.03)", () => {
    expect(filterParams(0).bypass).toBe(true);
    expect(filterParams(0.02).bypass).toBe(true);
    expect(filterParams(-0.02).bypass).toBe(true);
  });

  it("configures exponential lowpass for negative knob values", () => {
    const mid = filterParams(-0.5);
    expect(mid.bypass).toBe(false);
    expect(mid.type).toBe("lowpass");
    expect(mid.frequency).toBeGreaterThan(120);
    expect(mid.frequency).toBeLessThan(20000);

    const full = filterParams(-1);
    expect(full.bypass).toBe(false);
    expect(full.type).toBe("lowpass");
    expect(full.frequency).toBeCloseTo(120, 2);
  });

  it("configures exponential highpass for positive knob values", () => {
    const mid = filterParams(0.5);
    expect(mid.bypass).toBe(false);
    expect(mid.type).toBe("highpass");
    expect(mid.frequency).toBeGreaterThan(20);
    expect(mid.frequency).toBeLessThan(8000);

    const full = filterParams(1);
    expect(full.bypass).toBe(false);
    expect(full.type).toBe("highpass");
    expect(full.frequency).toBeCloseTo(8000, 1);
  });
});

describe("phaseAlignedSeekTime", () => {
  it("aligns target seek time to the source beat phase nearest targetCurrentTime", () => {
    // Source: 120 BPM (0.5s/beat), offset 0, currentTime 1.25s => phase = 0.5 (halfway through beat)
    // Target: 120 BPM (0.5s/beat), offset 0, currentTime 10.1s => nearest beat+0.5 is 10.25s
    const seek = phaseAlignedSeekTime(10.1, 120, 0, 1.25, 120, 0, 180);
    expect(seek).toBeCloseTo(10.25, 6);
  });

  it("accounts for different BPMs and beat offsets", () => {
    // Source: 120 BPM (0.5s/beat), offset 0.1s, currentTime 0.725s => (0.725 - 0.1) = 0.625s => 0.125s into beat => phase = 0.25
    // Target: 100 BPM (0.6s/beat), offset 0.2s, currentTime 6.3s
    // Candidates: 0.2 + (k + 0.25) * 0.6 => for k=10: 0.2 + 6.15 = 6.35s (diff 0.05)
    const seek = phaseAlignedSeekTime(6.3, 100, 0.2, 0.725, 120, 0.1, 180);
    expect(seek).toBeCloseTo(6.35, 6);
  });

  it("clamps result to [0, duration]", () => {
    expect(phaseAlignedSeekTime(0.05, 120, 0.5, 0.1, 120, 0, 10)).toBeGreaterThanOrEqual(0);
    expect(phaseAlignedSeekTime(9.95, 120, 0, 0.4, 120, 0, 10)).toBeLessThanOrEqual(10);
  });
});

describe("audioBufferToWav", () => {
  it("encodes a valid 16-bit PCM RIFF/WAVE Blob with interleaved samples", async () => {
    const ch0 = new Float32Array([0, 0.5, -0.5, 1]);
    const ch1 = new Float32Array([0, -0.5, 0.5, -1]);
    const mockBuffer = {
      numberOfChannels: 2,
      sampleRate: 44100,
      length: 4,
      duration: 4 / 44100,
      getChannelData: (ch: number) => (ch === 0 ? ch0 : ch1),
    } as unknown as AudioBuffer;

    const blob = audioBufferToWav(mockBuffer);
    expect(blob.type).toBe("audio/wav");
    // 44 byte header + 4 frames * 2 channels * 2 bytes = 60 bytes
    expect(blob.size).toBe(60);

    const buf = await blob.arrayBuffer();
    const view = new DataView(buf);
    const ascii = (offset: number, len: number) =>
      String.fromCharCode(...new Uint8Array(buf, offset, len));

    expect(ascii(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(52);
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // 2 channels
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(16);

    // Check interleaved samples: frame 0 = (0, 0), frame 3 = (32767, -32768)
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(0);
    expect(view.getInt16(56, true)).toBe(32767);
    expect(view.getInt16(58, true)).toBe(-32768);
  });
});

describe("computeTransitionPlan", () => {
  it("computes transition timing using sweetSpotOut, sweetSpotIn, and playback rate", () => {
    const plan = computeTransitionPlan({
      outgoingDuration: 200,
      outgoingBpm: 100,
      outgoingPlaybackRate: 1.2, // effective BPM = 120 (0.5s/beat)
      sweetSpotOut: 160,
      sweetSpotIn: 16,
      transitionBeats: 8, // 4s
    });
    expect(plan.transitionSeconds).toBeCloseTo(4, 6);
    expect(plan.mixOutTime).toBeCloseTo(160, 6);
    expect(plan.triggerAtTime).toBeCloseTo(156, 6);
    expect(plan.entryTime).toBeCloseTo(16, 6);
  });

  it("falls back to 120 BPM when outgoingBpm <= 0 and defaults mixOutTime to duration - 2", () => {
    const plan = computeTransitionPlan({
      outgoingDuration: 120,
      outgoingBpm: 0,
      outgoingPlaybackRate: 1.5,
      sweetSpotOut: null,
      sweetSpotIn: null,
      transitionBeats: 4, // 4 beats at 120 BPM = 2s
    });
    expect(plan.transitionSeconds).toBeCloseTo(2, 6);
    expect(plan.mixOutTime).toBeCloseTo(118, 6);
    expect(plan.triggerAtTime).toBeCloseTo(116, 6);
    expect(plan.entryTime).toBe(0);
  });

  it("clamps mixOutTime to [0, outgoingDuration], triggerAtTime >= 0, and entryTime >= 0", () => {
    const plan = computeTransitionPlan({
      outgoingDuration: 5,
      outgoingBpm: 120,
      outgoingPlaybackRate: 1,
      sweetSpotOut: 20,
      sweetSpotIn: -3,
      transitionBeats: 16, // 8s > 5s
    });
    expect(plan.transitionSeconds).toBeCloseTo(8, 6);
    expect(plan.mixOutTime).toBe(5);
    expect(plan.triggerAtTime).toBe(0);
    expect(plan.entryTime).toBe(0);
  });
});

describe("crossfadeSweepValue", () => {
  it("sweeps from -1 to +1 when transitioning from deck A", () => {
    expect(crossfadeSweepValue("A", 0)).toBeCloseTo(-1, 6);
    expect(crossfadeSweepValue("A", 0.5)).toBeCloseTo(0, 6);
    expect(crossfadeSweepValue("A", 1)).toBeCloseTo(1, 6);
    expect(crossfadeSweepValue("A", -0.5)).toBeCloseTo(-1, 6);
    expect(crossfadeSweepValue("A", 1.5)).toBeCloseTo(1, 6);
  });

  it("sweeps from +1 to -1 when transitioning from deck B", () => {
    expect(crossfadeSweepValue("B", 0)).toBeCloseTo(1, 6);
    expect(crossfadeSweepValue("B", 0.5)).toBeCloseTo(0, 6);
    expect(crossfadeSweepValue("B", 1)).toBeCloseTo(-1, 6);
    expect(crossfadeSweepValue("B", -0.5)).toBeCloseTo(1, 6);
    expect(crossfadeSweepValue("B", 1.5)).toBeCloseTo(-1, 6);
  });
});
