import { describe, expect, it } from "vitest";
import { crossfaderGains, filterParams, syncPlaybackRate } from "../audio/math";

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
