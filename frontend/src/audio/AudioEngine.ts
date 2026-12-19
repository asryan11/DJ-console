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

  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];

  private timeDomainData: Uint8Array<ArrayBuffer> | null = null;

  private sweepSource: AudioBufferSourceNode | null = null;
  private sweepFilter: BiquadFilterNode | null = null;
  private sweepGain: GainNode | null = null;
  private sweepNoiseBuffer: AudioBuffer | null = null;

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

    this.sweepFilter = ctx.createBiquadFilter();
    this.sweepFilter.type = "bandpass";
    this.sweepFilter.frequency.value = 200;
    this.sweepFilter.Q.value = 2.5;

    this.sweepGain = ctx.createGain();
    this.sweepGain.gain.value = 0;

    this.sweepFilter.connect(this.sweepGain);
    this.sweepGain.connect(this.masterInput);

    const noiseLen = Math.max(1, Math.floor(ctx.sampleRate * 2));
    const noiseBuf = ctx.createBuffer(2, noiseLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = noiseBuf.getChannelData(ch);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    this.sweepNoiseBuffer = noiseBuf;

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

  public setSweepFx(knob: number): void {
    if (!this.context || !this.sweepFilter || !this.sweepGain) {
      return;
    }
    const clamped = clamp(knob, -1, 1);
    const abs = Math.abs(clamped);
    const now = this.context.currentTime;

    if (abs < 0.04) {
      this.sweepGain.gain.setTargetAtTime(0, now, 0.02);
      return;
    }

    if (!this.sweepSource && this.sweepNoiseBuffer) {
      const source = this.context.createBufferSource();
      source.buffer = this.sweepNoiseBuffer;
      source.loop = true;
      source.connect(this.sweepFilter);
      source.start(now);
      this.sweepSource = source;
    }

    const freq = 200 * Math.pow(6000 / 200, abs);
    this.sweepFilter.frequency.setTargetAtTime(freq, now, 0.02);
    this.sweepGain.gain.setTargetAtTime(abs * 0.25, now, 0.02);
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

  public isRecording(): boolean {
    return this.mediaRecorder !== null && this.mediaRecorder.state === "recording";
  }

  public startRecording(): boolean {
    if (!this.context || typeof MediaRecorder === "undefined" || this.isRecording()) {
      return false;
    }

    try {
      const dest = this.context.createMediaStreamDestination();
      this.masterGain.connect(dest);

      const mimeType =
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : "";
      const recorder = mimeType
        ? new MediaRecorder(dest.stream, { mimeType })
        : new MediaRecorder(dest.stream);

      this.recordedChunks = [];
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          this.recordedChunks.push(event.data);
        }
      };

      this.recordDest = dest;
      this.mediaRecorder = recorder;
      recorder.start();
      return true;
    } catch {
      this.cleanupRecording();
      return false;
    }
  }

  public stopRecording(): Promise<Blob | null> {
    const recorder = this.mediaRecorder;
    if (!recorder || recorder.state === "inactive") {
      this.cleanupRecording();
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      const mimeType = recorder.mimeType || "audio/webm";
      recorder.onstop = () => {
        const blob = new Blob(this.recordedChunks, { type: mimeType });
        this.cleanupRecording();
        resolve(blob);
      };
      recorder.onerror = () => {
        this.cleanupRecording();
        resolve(null);
      };
      recorder.stop();
    });
  }

  private cleanupRecording(): void {
    if (this.recordDest) {
      try {
        this.masterGain.disconnect(this.recordDest);
      } catch {
        // Already disconnected
      }
      this.recordDest = null;
    }
    this.mediaRecorder = null;
    this.recordedChunks = [];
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
