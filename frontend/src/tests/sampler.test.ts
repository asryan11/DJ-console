import { afterEach, describe, expect, it, vi } from "vitest";
import { SamplerEngine } from "../audio/SamplerEngine";
import type { AudioEngine } from "../audio/AudioEngine";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface MockSourceNode {
  buffer: AudioBuffer | null;
  loop: boolean;
  playbackRate: { value: number };
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function createMockAudioBuffer(length = 44100, sampleRate = 44100): AudioBuffer {
  const channels = [new Float32Array(length)];
  return {
    length,
    sampleRate,
    duration: length / sampleRate,
    numberOfChannels: 1,
    getChannelData: (ch: number) => channels[ch] ?? new Float32Array(length),
    copyFromChannel: vi.fn(),
    copyToChannel: vi.fn(),
  } as unknown as AudioBuffer;
}

function createMockEngine() {
  const createdSources: MockSourceNode[] = [];
  const samplerInput = { gain: { value: 1 }, connect: vi.fn() } as unknown as GainNode;
  const decodedBuffer = createMockAudioBuffer(22050, 44100);

  const mockContext = {
    sampleRate: 44100,
    state: "suspended" as AudioContextState,
    createBuffer: vi.fn((_channels: number, length: number, sampleRate: number) =>
      createMockAudioBuffer(length, sampleRate)
    ),
    createBufferSource: vi.fn(() => {
      const node: MockSourceNode = {
        buffer: null,
        loop: false,
        playbackRate: { value: 1 },
        onended: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      createdSources.push(node);
      return node;
    }),
    decodeAudioData: vi.fn(async () => decodedBuffer),
  } as unknown as AudioContext;

  const deckACaptureBuffer = createMockAudioBuffer(44100 * 4, 44100);
  const deckBCaptureBuffer = createMockAudioBuffer(44100 * 2, 44100);

  const engine = {
    samplerInput,
    deckA: {
      captureAudioSlice: vi.fn(() => deckACaptureBuffer),
    },
    deckB: {
      captureAudioSlice: vi.fn(() => deckBCaptureBuffer),
    },
    resume: vi.fn(async () => {
      (mockContext as { state: AudioContextState }).state = "running";
    }),
    getContext: vi.fn(() => mockContext),
  } as unknown as AudioEngine;

  return {
    engine,
    mockContext,
    samplerInput,
    createdSources,
    deckACaptureBuffer,
    deckBCaptureBuffer,
    decodedBuffer,
  };
}

describe("SamplerEngine", () => {
  it("initializes 8 empty pads and populates pads 0..3 with built-in SFX", () => {
    const { engine } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    const initial = sampler.getPads();
    expect(initial).toHaveLength(8);
    expect(initial.map((p) => p.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(initial.every((p) => p.sourceType === "empty" && p.buffer === null && !p.isPlaying)).toBe(true);

    sampler.initBuiltInSfx();
    const pads = sampler.getPads();

    expect(pads.slice(0, 4).map((p) => p.label)).toEqual(["Airhorn", "Riser", "Drop", "Clap"]);
    for (let i = 0; i < 4; i++) {
      expect(pads[i].sourceType).toBe("sfx");
      expect(pads[i].buffer).not.toBeNull();
      const samples = pads[i].buffer!.getChannelData(0);
      const peak = samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
      expect(peak).toBeGreaterThan(0.05);
    }
    for (let i = 4; i < 8; i++) {
      expect(pads[i].sourceType).toBe("empty");
      expect(pads[i].buffer).toBeNull();
    }
  });

  it("captures an audio slice from deckA or deckB into a pad", () => {
    const { engine, deckACaptureBuffer } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    const pad = sampler.captureFromDeck(4, "A", 10, 4, true, 120, "Hook");
    expect(engine.deckA.captureAudioSlice).toHaveBeenCalledWith(10, 4, true);
    expect(pad).not.toBeNull();
    expect(pad!.sourceType).toBe("capture");
    expect(pad!.originalBpm).toBe(120);
    expect(pad!.label).toBe("Hook");
    expect(pad!.buffer).toBe(deckACaptureBuffer);

    vi.mocked(engine.deckB.captureAudioSlice).mockReturnValueOnce(null);
    const failed = sampler.captureFromDeck(5, "B", 0, 2, false, 125);
    expect(engine.deckB.captureAudioSlice).toHaveBeenCalledWith(0, 2, false);
    expect(failed).toBeNull();
    expect(sampler.getPads()[5].sourceType).toBe("empty");
  });

  it("loads a local audio file onto a pad via decodeAudioData", async () => {
    const { engine, mockContext, decodedBuffer } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    const file = {
      name: "hype-horn.wav",
      arrayBuffer: vi.fn(async () => new ArrayBuffer(16)),
    } as unknown as File;

    const pad = await sampler.loadFileToPad(5, file);
    expect(mockContext.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(pad.sourceType).toBe("file");
    expect(pad.label).toBe("hype-horn");
    expect(pad.buffer).toBe(decodedBuffer);
    expect(pad.originalBpm).toBeNull();
  });

  it("triggers a pad with BPM sync, stops active voice on retrigger/stop, and clears pads", async () => {
    const { engine, samplerInput, createdSources } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    sampler.captureFromDeck(4, "A", 10, 4, true, 120, "Hook");
    sampler.setPadOptions(4, { bpmSync: true, loop: true });

    const emptyTriggered = await sampler.triggerPad(6, 128);
    expect(emptyTriggered).toBe(false);
    expect(engine.resume).toHaveBeenCalledTimes(1);

    const triggered = await sampler.triggerPad(4, 128);
    expect(triggered).toBe(true);
    expect(engine.resume).toHaveBeenCalledTimes(2);
    expect(createdSources).toHaveLength(1);

    const firstSource = createdSources[0];
    expect(firstSource.playbackRate.value).toBeCloseTo(128 / 120, 5);
    expect(firstSource.loop).toBe(true);
    expect(firstSource.connect).toHaveBeenCalledWith(samplerInput);
    expect(firstSource.start).toHaveBeenCalledWith(0);
    expect(sampler.getPads()[4].isPlaying).toBe(true);

    // Retriggering the same pad stops the previous voice first
    await sampler.triggerPad(4, 128);
    expect(firstSource.stop).toHaveBeenCalledTimes(1);
    expect(createdSources).toHaveLength(2);
    expect(sampler.getPads()[4].isPlaying).toBe(true);

    // stopPad stops the second voice and resets isPlaying
    const secondSource = createdSources[1];
    sampler.stopPad(4);
    expect(secondSource.stop).toHaveBeenCalledTimes(1);
    expect(secondSource.disconnect).toHaveBeenCalledTimes(1);
    expect(sampler.getPads()[4].isPlaying).toBe(false);

    // Natural onended resets isPlaying
    sampler.setPadOptions(4, { loop: false, bpmSync: false });
    await sampler.triggerPad(4, 128);
    const thirdSource = createdSources[2];
    expect(thirdSource.playbackRate.value).toBe(1);
    expect(sampler.getPads()[4].isPlaying).toBe(true);
    thirdSource.onended?.();
    expect(sampler.getPads()[4].isPlaying).toBe(false);

    // clearPad stops active playback and resets pad to empty
    await sampler.triggerPad(4, 128);
    const fourthSource = createdSources[3];
    const cleared = sampler.clearPad(4);
    expect(fourthSource.stop).toHaveBeenCalledTimes(1);
    expect(cleared.sourceType).toBe("empty");
    expect(cleared.buffer).toBeNull();
    expect(cleared.originalBpm).toBeNull();
    expect(cleared.loop).toBe(false);
    expect(cleared.bpmSync).toBe(false);
    expect(cleared.isPlaying).toBe(false);
  });

  it("loadSavedPads fetches saved pads and decodes audio, failing gracefully when offline", async () => {
    const { engine, mockContext, decodedBuffer } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    const savedMeta = [
      {
        pad_index: 6,
        label: "Saved Vocal",
        loop: true,
        bpm_sync: true,
        original_bpm: 126,
        source_type: "capture",
      },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(savedMeta), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const pads = await sampler.loadSavedPads();
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/sampler/pads");
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/sampler/pads/6/audio");
    expect(mockContext.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(pads[6].label).toBe("Saved Vocal");
    expect(pads[6].sourceType).toBe("capture");
    expect(pads[6].loop).toBe(true);
    expect(pads[6].bpmSync).toBe(true);
    expect(pads[6].originalBpm).toBe(126);
    expect(pads[6].buffer).toBe(decodedBuffer);

    // Offline failure should not throw
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network offline")));
    await expect(sampler.loadSavedPads()).resolves.toHaveLength(8);
  });

  it("persists captures, option updates, and deletions non-blockingly", async () => {
    const { engine } = createMockEngine();
    const sampler = new SamplerEngine(engine);

    const fetchMock = vi.fn().mockRejectedValue(new Error("Server busy"));
    vi.stubGlobal("fetch", fetchMock);

    // Should not throw even when fetch rejects
    const pad = sampler.captureFromDeck(4, "A", 0, 2, false, 120, "Slice");
    expect(pad).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/sampler/pads/4",
      expect.objectContaining({ method: "PUT" }),
    );

    sampler.setPadOptions(4, { loop: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    sampler.clearPad(4);
    expect(fetchMock).toHaveBeenCalledWith("/api/sampler/pads/4", { method: "DELETE" });

    // Wait a microtask to ensure no unhandled rejection occurs
    await Promise.resolve();
  });
});
