import { useEffect, useRef } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { DeckAudio } from "../audio/DeckAudio";
import type { DeckId, HotCue, TrackInfo } from "../types/dj";

interface WaveformCanvasProps {
  deckId: DeckId;
  track: TrackInfo | null;
  deckAudio: DeckAudio;
  loopStart: number | null;
  loopEnd: number | null;
  hotCues: HotCue[];
  onSeek: (time: number) => void;
  onHotCueClick: (cue: HotCue) => void;
}

const WINDOW_SEC = 12; // 6s behind, 6s ahead

interface FlagHitbox {
  cue: HotCue;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function WaveformCanvas({
  deckId,
  track,
  deckAudio,
  loopStart,
  loopEnd,
  hotCues,
  onSeek,
  onHotCueClick,
}: WaveformCanvasProps) {
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const flagHitboxesRef = useRef<FlagHitbox[]>([]);
  const isScrubbingOverviewRef = useRef(false);

  const accentColor = deckId === "A" ? "#00e5ff" : "#ff5e7e";
  const accentDim = deckId === "A" ? "rgba(0, 229, 255, 0.2)" : "rgba(255, 94, 126, 0.2)";

  useEffect(() => {
    let frameId = 0;

    const renderFrame = () => {
      const mainCanvas = mainCanvasRef.current;
      const overviewCanvas = overviewCanvasRef.current;

      if (mainCanvas) {
        drawMainWaveform(mainCanvas);
      }
      if (overviewCanvas) {
        drawOverview(overviewCanvas);
      }
      frameId = requestAnimationFrame(renderFrame);
    };

    const syncCanvasSize = (canvas: HTMLCanvasElement) => {
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      return { width, height, dpr };
    };

    const drawMainWaveform = (canvas: HTMLCanvasElement) => {
      const { width, height, dpr } = syncCanvasSize(canvas);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#0f131b";
      ctx.fillRect(0, 0, width, height);

      if (!track || track.duration <= 0) {
        flagHitboxesRef.current = [];
        ctx.fillStyle = "#64748b";
        ctx.font = `${12 * dpr}px Inter, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Load a track from the Crate below", width / 2, height / 2);
        return;
      }

      const currentTime = deckAudio.getCurrentTime();
      const halfWindow = WINDOW_SEC / 2;
      const startSec = currentTime - halfWindow;
      const endSec = currentTime + halfWindow;
      const pxPerSec = width / WINDOW_SEC;
      const midY = height / 2;

      // Center zero-line
      ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      // Beat grid ticks anchored to beat_offset
      if (track.bpm > 0) {
        const beatSec = 60 / track.bpm;
        const beatOffset = track.beat_offset ?? 0;
        const minTime = Math.max(0, startSec);
        const maxTime = Math.min(track.duration, endSec);
        const firstBeatIdx = Math.floor((minTime - beatOffset) / beatSec);
        const lastBeatIdx = Math.ceil((maxTime - beatOffset) / beatSec);
        for (let idx = firstBeatIdx; idx <= lastBeatIdx; idx++) {
          const beatTime = beatOffset + idx * beatSec;
          if (beatTime < 0 || beatTime > track.duration) continue;
          const x = (beatTime - startSec) * pxPerSec;
          const isBar = ((idx % 4) + 4) % 4 === 0;
          ctx.strokeStyle = isBar ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.08)";
          ctx.lineWidth = isBar ? 1.5 * dpr : dpr;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, height);
          ctx.stroke();
        }
      }

      // Shaded loop region
      if (loopStart !== null && loopEnd !== null && loopEnd > loopStart) {
        const lx1 = Math.max(0, (loopStart - startSec) * pxPerSec);
        const lx2 = Math.min(width, (loopEnd - startSec) * pxPerSec);
        if (lx2 > lx1) {
          ctx.fillStyle = "rgba(245, 158, 11, 0.18)";
          ctx.fillRect(lx1, 0, lx2 - lx1, height);
          ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
          ctx.lineWidth = 1.5 * dpr;
          ctx.beginPath();
          ctx.moveTo(lx1, 0);
          ctx.lineTo(lx1, height);
          ctx.moveTo(lx2, 0);
          ctx.lineTo(lx2, height);
          ctx.stroke();
        }
      }

      // Waveform bars from track.peaks
      const peaks = track.peaks;
      if (peaks.length > 0) {
        const barStep = Math.max(2 * dpr, 3 * dpr);
        const barWidth = Math.max(1.5 * dpr, barStep - dpr);
        const maxBarHalfH = height * 0.42;

        for (let px = 0; px < width; px += barStep) {
          const t = startSec + px / pxPerSec;
          if (t < 0 || t > track.duration) continue;
          const peakIdx = Math.min(
            peaks.length - 1,
            Math.max(0, Math.floor((t / track.duration) * peaks.length))
          );
          const amp = Math.max(0.04, Math.min(1, peaks[peakIdx] ?? 0));
          const barH = amp * maxBarHalfH;
          ctx.fillStyle = t < currentTime ? accentDim : accentColor;
          ctx.fillRect(px, midY - barH, barWidth, barH * 2);
        }
      }

      // Hot cue flags
      const nextHitboxes: FlagHitbox[] = [];
      for (const cue of hotCues) {
        const x = (cue.time - startSec) * pxPerSec;
        if (x < -16 * dpr || x > width + 16 * dpr) continue;

        ctx.strokeStyle = cue.color;
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();

        const flagW = 24 * dpr;
        const flagH = 16 * dpr;
        const flagX = x;
        const flagY = 4 * dpr;
        ctx.fillStyle = cue.color;
        ctx.fillRect(flagX, flagY, flagW, flagH);

        ctx.fillStyle = "#090b10";
        ctx.font = `bold ${10 * dpr}px JetBrains Mono, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(cue.label || `${cue.slot + 1}`, flagX + flagW / 2, flagY + flagH / 2 + 0.5 * dpr);

        nextHitboxes.push({
          cue,
          x: flagX / dpr,
          y: flagY / dpr,
          w: flagW / dpr,
          h: flagH / dpr,
        });
      }
      flagHitboxesRef.current = nextHitboxes;

      // Sweet Spot IN / OUT markers
      const drawSweetSpotMarker = (time: number | null | undefined, label: string, color: string, flagW: number) => {
        if (time == null || !Number.isFinite(time)) return;
        const x = (time - startSec) * pxPerSec;
        if (x < -32 * dpr || x > width + 32 * dpr) return;

        ctx.strokeStyle = color;
        ctx.lineWidth = 1.75 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();

        const flagH = 15 * dpr;
        const flagY = height - flagH - 4 * dpr;
        ctx.fillStyle = color;
        ctx.fillRect(x, flagY, flagW, flagH);

        ctx.fillStyle = "#090b10";
        ctx.font = `bold ${9.5 * dpr}px JetBrains Mono, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + flagW / 2, flagY + flagH / 2 + 0.5 * dpr);
      };

      drawSweetSpotMarker(track.sweet_spot_in, "IN", "#10b981", 22 * dpr);
      drawSweetSpotMarker(track.sweet_spot_out, "OUT", "#f59e0b", 28 * dpr);

      // Center playhead
      const centerX = width / 2;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(centerX, 0);
      ctx.lineTo(centerX, height);
      ctx.stroke();
    };

    const drawOverview = (canvas: HTMLCanvasElement) => {
      const { width, height, dpr } = syncCanvasSize(canvas);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#0b0e14";
      ctx.fillRect(0, 0, width, height);

      if (!track || track.duration <= 0) return;

      const peaks = track.peaks;
      const midY = height / 2;
      if (peaks.length > 0) {
        const count = Math.min(width, peaks.length);
        const step = width / count;
        for (let i = 0; i < count; i++) {
          const peakIdx = Math.floor((i / count) * peaks.length);
          const amp = Math.max(0.06, Math.min(1, peaks[peakIdx] ?? 0));
          const barH = amp * (height * 0.44);
          ctx.fillStyle = accentColor;
          ctx.fillRect(i * step, midY - barH, Math.max(1, step * 0.8), barH * 2);
        }
      }

      if (loopStart !== null && loopEnd !== null && loopEnd > loopStart) {
        const lx1 = (loopStart / track.duration) * width;
        const lx2 = (loopEnd / track.duration) * width;
        ctx.fillStyle = "rgba(245, 158, 11, 0.28)";
        ctx.fillRect(lx1, 0, Math.max(2, lx2 - lx1), height);
      }

      for (const cue of hotCues) {
        const cx = (cue.time / track.duration) * width;
        ctx.fillStyle = cue.color;
        ctx.fillRect(cx - dpr, 0, 2 * dpr, height * 0.35);
      }

      if (track.sweet_spot_in != null && Number.isFinite(track.sweet_spot_in)) {
        const ix = (track.sweet_spot_in / track.duration) * width;
        ctx.fillStyle = "#10b981";
        ctx.fillRect(ix - dpr, height * 0.55, 2 * dpr, height * 0.45);
      }

      if (track.sweet_spot_out != null && Number.isFinite(track.sweet_spot_out)) {
        const ox = (track.sweet_spot_out / track.duration) * width;
        ctx.fillStyle = "#f59e0b";
        ctx.fillRect(ox - dpr, height * 0.55, 2 * dpr, height * 0.45);
      }

      const currentTime = deckAudio.getCurrentTime();
      const px = (currentTime / track.duration) * width;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(px - dpr, 0, 2 * dpr, height);
    };

    frameId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(frameId);
  }, [track, deckAudio, loopStart, loopEnd, hotCues, accentColor, accentDim]);

  const handleMainClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!track || track.duration <= 0) return;
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    for (const box of flagHitboxesRef.current) {
      if (clickX >= box.x && clickX <= box.x + box.w && clickY >= box.y && clickY <= box.y + box.h) {
        onHotCueClick(box.cue);
        return;
      }
    }

    const centerX = rect.width / 2;
    const deltaSec = ((clickX - centerX) / rect.width) * WINDOW_SEC;
    const target = Math.max(0, Math.min(track.duration, deckAudio.getCurrentTime() + deltaSec));
    onSeek(target);
  };

  const seekOverviewFromEvent = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!track || track.duration <= 0) return;
    const canvas = overviewCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * track.duration);
  };

  return (
    <div className="waveform-wrap">
      <canvas
        ref={mainCanvasRef}
        className="waveform-canvas"
        onClick={handleMainClick}
        title="Click waveform to seek, or click a Hot Cue flag to jump"
      />
      <canvas
        ref={overviewCanvasRef}
        className="overview-canvas"
        onMouseDown={(e) => {
          isScrubbingOverviewRef.current = true;
          seekOverviewFromEvent(e);
        }}
        onMouseMove={(e) => {
          if (isScrubbingOverviewRef.current) {
            seekOverviewFromEvent(e);
          }
        }}
        onMouseUp={() => {
          isScrubbingOverviewRef.current = false;
        }}
        onMouseLeave={() => {
          isScrubbingOverviewRef.current = false;
        }}
        title="Full-track overview — click or drag to scrub"
      />
    </div>
  );
}
