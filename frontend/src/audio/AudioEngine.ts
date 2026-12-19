import { DeckAudio } from "./DeckAudio";
import { crossfaderGains } from "./math";
import type { HeadphoneMode } from "../types/dj";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class AudioEngine {
  private context: AudioContext | null = null;
  private initialized = false;

  private masterInput!: GainNode;
  private limiter!: DynamicsCompressorNode;
  private masterGain!: GainNode;
  private analyser!: AnalyserNode;
  private cueBus!: GainNode;

  private masterOutGain!: GainNode;
  private cueMixCueGain!: GainNode;
  private cueMixMasterGain!: GainNode;
  private headphoneOutGain!: GainNode;

  private splitMerger: ChannelMergerNode | null = null;
  private cueMonoGain: GainNode | null = null;
  private masterMonoGain: GainNode | null = null;

  private dualDest: MediaStreamAudioDestinationNode | null = null;
  private dualAudioEl: HTMLAudioElement | null = null;

  private timeDomainData: Uint8Array<ArrayBuffer> | null = null;

  public samplerInput!: GainNode;
  public deckA!: DeckAudio;
  public deckB!: DeckAudio;

  public async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    this.context = ctx;

    this.masterInput = ctx.createGain();
    this.masterInput.gain.value = 1;

    this.samplerInput = ctx.createGain();
    this.samplerInput.gain.value = 1;
    this.samplerInput.connect(this.masterInput);

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2;
    this.limiter.ratio.value = 12;
    this.limiter.knee.value = 3;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.1;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 1;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.timeDomainData = new Uint8Array(this.analyser.fftSize);

    this.cueBus = ctx.createGain();
    this.cueBus.gain.value = 1;

    this.masterOutGain = ctx.createGain();
    this.masterOutGain.gain.value = 1;

    this.cueMixCueGain = ctx.createGain();
    this.cueMixCueGain.gain.value = 1;

    this.cueMixMasterGain = ctx.createGain();
    this.cueMixMasterGain.gain.value = 0;

    this.headphoneOutGain = ctx.createGain();
    this.headphoneOutGain.gain.value = 1;

    this.masterInput.connect(this.limiter);
    this.limiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.masterOutGain);
    this.masterOutGain.connect(ctx.destination);

    this.cueBus.connect(this.cueMixCueGain);
    this.analyser.connect(this.cueMixMasterGain);
    this.cueMixCueGain.connect(this.headphoneOutGain);
    this.cueMixMasterGain.connect(this.headphoneOutGain);

    this.deckA = new DeckAudio("A", ctx, this.masterInput, this.cueBus);
    this.deckB = new DeckAudio("B", ctx, this.masterInput, this.cueBus);

    this.setCrossfader(0);
    this.initialized = true;
  }

  public async resume(): Promise<void> {
    if (!this.context) {
      return;
    }
    if (this.context.state === "suspended") {
      await this.context.resume();
    }
  }

  public getContext(): AudioContext {
    if (!this.context) {
      throw new Error("AudioEngine not initialized. Call init() first.");
    }
    return this.context;
  }

  public setMasterVolume(v: number): void {
    if (!this.context) return;
    this.masterGain.gain.setTargetAtTime(clamp(v, 0, 1), this.context.currentTime, 0.01);
  }

  public setCrossfader(pos: number): void {
    if (!this.context) return;
    const { gainA, gainB } = crossfaderGains(pos);
    const now = this.context.currentTime;
    this.deckA.crossfaderGain.gain.setTargetAtTime(gainA, now, 0.01);
    this.deckB.crossfaderGain.gain.setTargetAtTime(gainB, now, 0.01);
  }

  public setCueMix(mix: number): void {
    if (!this.context) return;
    const clamped = clamp(mix, 0, 1);
    const now = this.context.currentTime;
    this.cueMixCueGain.gain.setTargetAtTime(1 - clamped, now, 0.01);
    this.cueMixMasterGain.gain.setTargetAtTime(clamped, now, 0.01);
  }

  public async setHeadphoneMode(
    mode: HeadphoneMode,
    cueDeviceId?: string
  ): Promise<{ ok: boolean; warning?: string }> {
    if (!this.context) {
      return { ok: false, warning: "Audio engine is not initialized." };
    }

    this.teardownHeadphoneRouting();

    if (mode === "single") {
      this.masterOutGain.gain.setValueAtTime(1, this.context.currentTime);
      return { ok: true };
    }

    if (mode === "split_mono") {
      this.masterOutGain.gain.setValueAtTime(0, this.context.currentTime);

      this.cueMonoGain = this.context.createGain();
      this.cueMonoGain.channelCount = 1;
      this.cueMonoGain.channelCountMode = "explicit";

      this.masterMonoGain = this.context.createGain();
      this.masterMonoGain.channelCount = 1;
      this.masterMonoGain.channelCountMode = "explicit";

      this.splitMerger = this.context.createChannelMerger(2);

      this.headphoneOutGain.connect(this.cueMonoGain);
      this.analyser.connect(this.masterMonoGain);
      this.cueMonoGain.connect(this.splitMerger, 0, 0);
      this.masterMonoGain.connect(this.splitMerger, 0, 1);
      this.splitMerger.connect(this.context.destination);

      return { ok: true };
    }

    // Dual-device mode
    this.masterOutGain.gain.setValueAtTime(1, this.context.currentTime);

    try {
      const audioEl = new Audio();
      if (typeof (audioEl as { setSinkId?: unknown }).setSinkId !== "function") {
        throw new Error("setSinkId is not supported by this browser.");
      }
      if (!cueDeviceId) {
        throw new Error("No secondary headphone device selected.");
      }

      const dualDest = this.context.createMediaStreamDestination();
      this.headphoneOutGain.connect(dualDest);
      audioEl.srcObject = dualDest.stream;

      this.dualDest = dualDest;
      this.dualAudioEl = audioEl;

      await audioEl.setSinkId(cueDeviceId);
      await audioEl.play();

      return { ok: true };
    } catch (err) {
      this.teardownHeadphoneRouting();
      this.masterOutGain.gain.setValueAtTime(1, this.context.currentTime);
      const reason = err instanceof Error ? err.message : "Unknown audio device error";
      return {
        ok: false,
        warning: `Dual headphone output unavailable (${reason}). Fell back to Single mode.`,
      };
    }
  }

  public getMasterLevel(): number {
    if (!this.analyser || !this.timeDomainData) {
      return 0;
    }
    this.analyser.getByteTimeDomainData(this.timeDomainData);
    let sumSq = 0;
    for (let i = 0; i < this.timeDomainData.length; i++) {
      const normalized = (this.timeDomainData[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / this.timeDomainData.length);
    return clamp(rms * 2.2, 0, 1);
  }

  private teardownHeadphoneRouting(): void {
    if (this.splitMerger) {
      if (this.cueMonoGain) {
        this.headphoneOutGain.disconnect(this.cueMonoGain);
        this.cueMonoGain.disconnect();
        this.cueMonoGain = null;
      }
      if (this.masterMonoGain) {
        this.analyser.disconnect(this.masterMonoGain);
        this.masterMonoGain.disconnect();
        this.masterMonoGain = null;
      }
      this.splitMerger.disconnect();
      this.splitMerger = null;
    }

    if (this.dualAudioEl) {
      this.dualAudioEl.pause();
      this.dualAudioEl.srcObject = null;
      this.dualAudioEl = null;
    }

    if (this.dualDest) {
      try {
        this.headphoneOutGain.disconnect(this.dualDest);
      } catch {
        // Already disconnected
      }
      this.dualDest = null;
    }
  }
}

export const audioEngine = new AudioEngine();
