import { filterParams } from "./math";
import type { DeckId, StemName } from "../types/dj";

const STEM_NAMES: readonly StemName[] = ["vocals", "drums", "bass", "other"];
const KILL_DB = -48;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createImpulseResponse(context: AudioContext, durationSec = 1.8, decay = 2.5): AudioBuffer {
  const length = Math.max(1, Math.floor(context.sampleRate * durationSec));
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

export class DeckAudio {
  public readonly id: DeckId;
  private readonly context: AudioContext;

  private readonly stemGains: Record<StemName, GainNode>;
  private readonly eqLow: BiquadFilterNode;
  private readonly eqMid: BiquadFilterNode;
  private readonly eqHigh: BiquadFilterNode;
  private readonly filterNode: BiquadFilterNode;
  private readonly postFilterNode: GainNode;

  private readonly echoSend: GainNode;
  private readonly delayNode: DelayNode;
  private readonly echoFeedback: GainNode;
  private readonly reverbSend: GainNode;
  private readonly convolverNode: ConvolverNode;

  private readonly channelFader: GainNode;
  public readonly crossfaderGain: GainNode;
  private readonly cueSendGain: GainNode;

  private mixBuffer: AudioBuffer | null = null;
  private stemBuffers: Record<StemName, AudioBuffer> | null = null;
  private activeSources: AudioBufferSourceNode[] = [];

  private playing = false;
  private playbackRate = 1;
  private anchorPosition = 0;
  private anchorCtxTime = 0;
  private cuePoint = 0;
  private loopStart: number | null = null;
  private loopEnd: number | null = null;
  private rollActive = false;
  private rollAnchorTime = 0;
  private rollStartCtxTime = 0;
  private savedLoopStart: number | null = null;
  private savedLoopEnd: number | null = null;

  private readonly eqDb: Record<"low" | "mid" | "high", number> = {
    low: 0,
    mid: 0,
    high: 0,
  };
  private readonly eqKilled: Record<"low" | "mid" | "high", boolean> = {
    low: false,
    mid: false,
    high: false,
  };

  constructor(id: DeckId, context: AudioContext, masterInput: AudioNode, cueBus: AudioNode) {
    this.id = id;
    this.context = context;

    this.eqLow = context.createBiquadFilter();
    this.eqLow.type = "lowshelf";
    this.eqLow.frequency.value = 320;

    this.eqMid = context.createBiquadFilter();
    this.eqMid.type = "peaking";
    this.eqMid.frequency.value = 1000;
    this.eqMid.Q.value = 0.7;

    this.eqHigh = context.createBiquadFilter();
    this.eqHigh.type = "highshelf";
    this.eqHigh.frequency.value = 3200;

    this.filterNode = context.createBiquadFilter();
    this.filterNode.type = "lowpass";
    this.filterNode.frequency.value = 20000;
    this.filterNode.Q.value = 1.0;

    this.postFilterNode = context.createGain();
    this.postFilterNode.gain.value = 1;

    this.stemGains = {
      vocals: context.createGain(),
      drums: context.createGain(),
      bass: context.createGain(),
      other: context.createGain(),
    };
    for (const stem of STEM_NAMES) {
      this.stemGains[stem].connect(this.eqLow);
    }

    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.filterNode);
    this.filterNode.connect(this.postFilterNode);

    this.channelFader = context.createGain();
    this.channelFader.gain.value = 1;

    this.crossfaderGain = context.createGain();
    this.crossfaderGain.gain.value = 1;

    this.cueSendGain = context.createGain();
    this.cueSendGain.gain.value = 0;

    // Dry path + pre-fader cue tap
    this.postFilterNode.connect(this.channelFader);
    this.postFilterNode.connect(this.cueSendGain);
    this.cueSendGain.connect(cueBus);

    // Echo send
    this.echoSend = context.createGain();
    this.echoSend.gain.value = 0;
    this.delayNode = context.createDelay(2.0);
    this.delayNode.delayTime.value = 0.375;
    this.echoFeedback = context.createGain();
    this.echoFeedback.gain.value = 0.45;

    this.postFilterNode.connect(this.echoSend);
    this.echoSend.connect(this.delayNode);
    this.delayNode.connect(this.echoFeedback);
    this.echoFeedback.connect(this.delayNode);
    this.delayNode.connect(this.channelFader);

    // Reverb send
    this.reverbSend = context.createGain();
    this.reverbSend.gain.value = 0;
    this.convolverNode = context.createConvolver();
    this.convolverNode.buffer = createImpulseResponse(context);

    this.postFilterNode.connect(this.reverbSend);
    this.reverbSend.connect(this.convolverNode);
    this.convolverNode.connect(this.channelFader);

    this.channelFader.connect(this.crossfaderGain);
    this.crossfaderGain.connect(masterInput);
  }

  public loadMix(buffer: AudioBuffer): void {
    this.stopSources();
    this.playing = false;
    this.mixBuffer = buffer;
    this.stemBuffers = null;
    this.anchorPosition = 0;
    this.cuePoint = 0;
    this.loopStart = null;
    this.loopEnd = null;
    this.rollActive = false;
    this.savedLoopStart = null;
    this.savedLoopEnd = null;
  }

  public loadStems(stems: Record<StemName, AudioBuffer>): void {
    const wasPlaying = this.playing;
    const currentPos = this.getCurrentTime();
    this.stemBuffers = stems;
    if (wasPlaying) {
      this.startSourcesAt(currentPos);
    }
  }

  public hasStems(): boolean {
    return this.stemBuffers !== null;
  }

  public getDuration(): number {
    if (this.mixBuffer) {
      return this.mixBuffer.duration;
    }
    if (this.stemBuffers) {
      return this.stemBuffers.vocals.duration;
    }
    return 0;
  }

  public async play(): Promise<void> {
    if (this.context.state === "suspended") {
      await this.context.resume();
    }
    if (this.playing) {
      return;
    }
    const duration = this.getDuration();
    if (duration <= 0) {
      return;
    }
    if (this.anchorPosition >= duration) {
      this.anchorPosition = 0;
    }
    this.startSourcesAt(this.anchorPosition);
  }

  public pause(): void {
    if (!this.playing) {
      return;
    }
    this.anchorPosition = this.getCurrentTime();
    this.playing = false;
    this.stopSources();
  }

  public cue(time?: number): void {
    const duration = this.getDuration();
    if (time !== undefined) {
      this.cuePoint = clamp(time, 0, duration);
    }
    if (this.playing) {
      this.playing = false;
      this.stopSources();
    }
    this.anchorPosition = this.cuePoint;
  }

  public seek(time: number): void {
    const duration = this.getDuration();
    const clamped = clamp(time, 0, duration);
    if (this.playing) {
      this.startSourcesAt(clamped);
    } else {
      this.anchorPosition = clamped;
    }
  }

  public setPlaybackRate(rate: number): void {
    const clamped = clamp(rate, 0.5, 2.0);
    if (this.playing) {
      this.anchorPosition = this.getCurrentTime();
      this.anchorCtxTime = this.context.currentTime;
      for (const source of this.activeSources) {
        source.playbackRate.setValueAtTime(clamped, this.context.currentTime);
      }
    }
    this.playbackRate = clamped;
  }

  public getPlaybackRate(): number {
    return this.playbackRate;
  }

  public setVolume(v: number): void {
    this.channelFader.gain.setTargetAtTime(clamp(v, 0, 1), this.context.currentTime, 0.01);
  }

  public setEQ(band: "low" | "mid" | "high", db: number): void {
    const clampedDb = clamp(db, -24, 12);
    this.eqDb[band] = clampedDb;
    this.applyEQBand(band);
  }

  public setEQKill(band: "low" | "mid" | "high", killed: boolean): void {
    this.eqKilled[band] = killed;
    this.applyEQBand(band);
  }

  public setFilter(knob: number): void {
    const params = filterParams(knob);
    const now = this.context.currentTime;
    this.filterNode.type = params.type;
    this.filterNode.frequency.setTargetAtTime(params.frequency, now, 0.015);
    this.filterNode.Q.setTargetAtTime(params.bypass ? 0.7 : 1.4, now, 0.015);
  }

  public setEcho(amount: number): void {
    const clamped = clamp(amount, 0, 1);
    this.echoSend.gain.setTargetAtTime(clamped * 0.7, this.context.currentTime, 0.02);
  }

  public setReverb(amount: number): void {
    const clamped = clamp(amount, 0, 1);
    this.reverbSend.gain.setTargetAtTime(clamped * 0.7, this.context.currentTime, 0.02);
  }

  public setCueEnabled(enabled: boolean): void {
    this.cueSendGain.gain.setTargetAtTime(enabled ? 1 : 0, this.context.currentTime, 0.01);
  }

  public setStemGain(stem: StemName, gain: number): void {
    this.stemGains[stem].gain.setTargetAtTime(clamp(gain, 0, 1), this.context.currentTime, 0.01);
  }

  public setLoop(start: number | null, end: number | null): void {
    this.loopStart = start;
    this.loopEnd = end;
    if (this.playing) {
      let pos = this.getCurrentTime();
      if (this.isLoopActive() && pos >= this.loopEnd!) {
        const len = this.loopEnd! - this.loopStart!;
        pos = this.loopStart! + (((pos - this.loopStart!) % len) + len) % len;
      }
      this.startSourcesAt(pos);
    }
  }

  public startBeatRoll(durationSec: number): void {
    if (!this.playing || durationSec <= 0) {
      return;
    }
    const duration = this.getDuration();
    if (duration <= 0) {
      return;
    }
    const now = this.getCurrentTime();
    if (!this.rollActive) {
      this.savedLoopStart = this.loopStart;
      this.savedLoopEnd = this.loopEnd;
      this.rollAnchorTime = now;
      this.rollStartCtxTime = this.context.currentTime;
      this.rollActive = true;
    }
    const rollStart = this.rollAnchorTime;
    const rollEnd = Math.min(duration, rollStart + durationSec);
    if (rollEnd > rollStart) {
      this.setLoop(rollStart, rollEnd);
    }
  }

  public stopBeatRoll(): void {
    if (!this.rollActive) {
      return;
    }
    this.rollActive = false;
    const duration = this.getDuration();
    const slipTime = clamp(
      this.rollAnchorTime + (this.context.currentTime - this.rollStartCtxTime) * this.playbackRate,
      0,
      duration
    );

    this.loopStart = this.savedLoopStart;
    this.loopEnd = this.savedLoopEnd;
    this.savedLoopStart = null;
    this.savedLoopEnd = null;

    let targetPos = slipTime;
    if (this.isLoopActive() && targetPos >= this.loopEnd!) {
      const len = this.loopEnd! - this.loopStart!;
      targetPos = this.loopStart! + (((targetPos - this.loopStart!) % len) + len) % len;
    }
    this.seek(targetPos);
  }

  public getCurrentTime(): number {
    const duration = this.getDuration();
    if (!this.playing) {
      return clamp(this.anchorPosition, 0, duration);
    }
    const elapsed = (this.context.currentTime - this.anchorCtxTime) * this.playbackRate;
    let pos = this.anchorPosition + elapsed;
    if (this.isLoopActive() && pos >= this.loopEnd!) {
      const len = this.loopEnd! - this.loopStart!;
      pos = this.loopStart! + (((pos - this.loopStart!) % len) + len) % len;
    }
    return clamp(pos, 0, duration);
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public captureAudioSlice(
    startSec: number,
    durationSec: number,
    vocalsOnly = false
  ): AudioBuffer | null {
    const buffers: AudioBuffer[] = [];
    if (vocalsOnly && this.stemBuffers) {
      buffers.push(this.stemBuffers.vocals);
    } else if (this.stemBuffers) {
      for (const stem of STEM_NAMES) {
        buffers.push(this.stemBuffers[stem]);
      }
    } else if (this.mixBuffer) {
      buffers.push(this.mixBuffer);
    }

    if (buffers.length === 0 || durationSec <= 0) {
      return null;
    }

    const ref = buffers[0];
    const sampleRate = ref.sampleRate;
    const channels = ref.numberOfChannels;
    const startSample = Math.max(0, Math.floor(startSec * sampleRate));
    const frameCount = Math.max(1, Math.floor(durationSec * sampleRate));
    const available = Math.max(0, Math.min(frameCount, ref.length - startSample));
    if (available <= 0) {
      return null;
    }

    const out = this.context.createBuffer(channels, available, sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const outData = out.getChannelData(ch);
      for (const src of buffers) {
        const srcCh = Math.min(ch, src.numberOfChannels - 1);
        const srcData = src.getChannelData(srcCh);
        const limit = Math.min(available, Math.max(0, src.length - startSample));
        for (let i = 0; i < limit; i++) {
          outData[i] += srcData[startSample + i];
        }
      }
      if (buffers.length > 1) {
        for (let i = 0; i < available; i++) {
          outData[i] = clamp(outData[i], -1, 1);
        }
      }
    }
    return out;
  }

  private applyEQBand(band: "low" | "mid" | "high"): void {
    const node = band === "low" ? this.eqLow : band === "mid" ? this.eqMid : this.eqHigh;
    const targetDb = this.eqKilled[band] ? KILL_DB : this.eqDb[band];
    node.gain.setTargetAtTime(targetDb, this.context.currentTime, 0.01);
  }

  private isLoopActive(): boolean {
    return this.loopStart !== null && this.loopEnd !== null && this.loopEnd > this.loopStart;
  }

  private stopSources(): void {
    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Source may already be stopped
      }
      source.disconnect();
    }
    this.activeSources = [];
  }

  private startSourcesAt(offset: number): void {
    this.stopSources();
    const duration = this.getDuration();
    if (duration <= 0) {
      return;
    }

    const clampedOffset = clamp(offset, 0, duration);
    const loopActive = this.isLoopActive();
    const created: AudioBufferSourceNode[] = [];

    if (this.stemBuffers) {
      for (const stem of STEM_NAMES) {
        const source = this.context.createBufferSource();
        source.buffer = this.stemBuffers[stem];
        source.connect(this.stemGains[stem]);
        created.push(source);
      }
    } else if (this.mixBuffer) {
      const source = this.context.createBufferSource();
      source.buffer = this.mixBuffer;
      source.connect(this.eqLow);
      created.push(source);
    } else {
      return;
    }

    const startAt = this.context.currentTime + 0.005;
    for (const source of created) {
      source.playbackRate.value = this.playbackRate;
      if (loopActive) {
        source.loop = true;
        source.loopStart = this.loopStart!;
        source.loopEnd = this.loopEnd!;
      }
      source.start(startAt, clampedOffset);
    }

    const primary = created[0];
    primary.onended = () => {
      if (!loopActive && this.playing && this.activeSources.includes(primary)) {
        this.playing = false;
        this.anchorPosition = duration;
        this.activeSources = [];
      }
    };

    this.activeSources = created;
    this.anchorPosition = clampedOffset;
    this.anchorCtxTime = startAt;
    this.playing = true;
  }
}
