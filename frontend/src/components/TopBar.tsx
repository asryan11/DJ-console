import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Disc3, Headphones, HelpCircle, Link, RefreshCw, Volume2, X } from "lucide-react";
import { audioEngine } from "../audio/AudioEngine";
import type { HeadphoneMode } from "../types/dj";

interface TopBarProps {
  masterVolume: number;
  onMasterVolumeChange: (value: number) => void;
  onEnsureAudio: () => Promise<void>;
  isRecording: boolean;
  recordingSeconds: number;
  onToggleRecording: () => void;
}

function formatRecTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

const SHORTCUTS: readonly { key: string; action: string }[] = [
  { key: "Q", action: "Play / Pause Deck A" },
  { key: "W", action: "Play / Pause Deck B" },
  { key: "A", action: "Cue Deck A" },
  { key: "S", action: "Cue Deck B" },
  { key: "Space", action: "Center Crossfader" },
  { key: "1 – 4", action: "Trigger Sampler Pads 1–4" },
];

export function TopBar({
  masterVolume,
  onMasterVolumeChange,
  onEnsureAudio,
  isRecording,
  recordingSeconds,
  onToggleRecording,
}: TopBarProps) {
  const [headphoneMode, setHeadphoneMode] = useState<HeadphoneMode>("single");
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [warning, setWarning] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [copiedGuestLink, setCopiedGuestLink] = useState(false);

  const meterFillRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyGuestLink = async () => {
    const url = `${window.location.origin}/?guest=1`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = url;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedGuestLink(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedGuestLink(false), 2000);
    } catch {
      setWarning(`Copy failed — share this link: ${url}`);
    }
  };

  useEffect(() => {
    let frameId = 0;
    const updateMeter = () => {
      const level = audioEngine.getMasterLevel();
      if (meterFillRef.current) {
        meterFillRef.current.style.width = `${Math.round(level * 100)}%`;
      }
      frameId = requestAnimationFrame(updateMeter);
    };
    frameId = requestAnimationFrame(updateMeter);
    return () => cancelAnimationFrame(frameId);
  }, []);

  const refreshDevices = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter((d) => d.kind === "audiooutput");
      setAudioOutputs(outputs);
      if (!selectedDeviceId && outputs.length > 0) {
        setSelectedDeviceId(outputs[0].deviceId);
      }
      return outputs;
    } catch {
      return [];
    }
  }, [selectedDeviceId]);

  const applyHeadphoneMode = async (mode: HeadphoneMode, deviceId?: string) => {
    await onEnsureAudio();
    const result = await audioEngine.setHeadphoneMode(mode, deviceId);
    if (!result.ok) {
      setWarning(result.warning ?? "Could not switch headphone output mode.");
      setHeadphoneMode("single");
    } else {
      setWarning(null);
      setHeadphoneMode(mode);
    }
  };

  const handleModeChange = async (nextMode: HeadphoneMode) => {
    if (nextMode === "dual") {
      const outputs = await refreshDevices();
      const targetId = selectedDeviceId || outputs[0]?.deviceId || "";
      if (targetId) {
        setSelectedDeviceId(targetId);
      }
      await applyHeadphoneMode("dual", targetId || undefined);
      return;
    }
    await applyHeadphoneMode(nextMode);
  };

  const handleDeviceChange = async (deviceId: string) => {
    setSelectedDeviceId(deviceId);
    if (headphoneMode === "dual") {
      await applyHeadphoneMode("dual", deviceId);
    }
  };

  return (
    <>
      <header className="topbar">
        <div className="topbar-brand">
          <div className="brand-icon" aria-hidden="true">
            <Disc3 size={18} />
          </div>
          <div>
            <h1 className="brand-title">PulseDeck</h1>
            <span className="brand-subtitle">2-Deck Stem &amp; Sampler DJ Console</span>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="control-group" title="Master output volume">
            <Volume2 size={15} color="#94a3b8" />
            <span className="control-label">Master</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={masterVolume}
              onChange={(e) => onMasterVolumeChange(parseFloat(e.target.value))}
              style={{ width: 100 }}
              aria-label="Master Volume"
            />
            <span className="mono-readout">{Math.round(masterVolume * 100)}%</span>
          </div>

          <div className="control-group" title="Live master output level">
            <span className="control-label">Peak</span>
            <div className="meter-track" role="meter" aria-label="Master Peak Meter">
              <div ref={meterFillRef} className="meter-fill" />
            </div>
          </div>

          <div className="control-group">
            <Headphones size={15} color="#94a3b8" />
            <span className="control-label">Headphones</span>
            <select
              className="select-input"
              value={headphoneMode}
              onChange={(e) => void handleModeChange(e.target.value as HeadphoneMode)}
              aria-label="Headphone Output Mode"
            >
              <option value="single">Single Output</option>
              <option value="dual">Dual Device</option>
              <option value="split_mono">Split Mono L/R</option>
            </select>

            {headphoneMode === "dual" && (
              <>
                <select
                  className="select-input"
                  value={selectedDeviceId}
                  onChange={(e) => void handleDeviceChange(e.target.value)}
                  aria-label="Cue Audio Output Device"
                >
                  {audioOutputs.length === 0 ? (
                    <option value="">No output devices found</option>
                  ) : (
                    audioOutputs.map((dev, idx) => (
                      <option key={dev.deviceId || idx} value={dev.deviceId}>
                        {dev.label || `Audio Output ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  className="icon-btn btn-sm"
                  onClick={() => void refreshDevices()}
                  title="Refresh audio output devices"
                  aria-label="Refresh audio devices"
                >
                  <RefreshCw size={13} />
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            className={`btn btn-rec ${isRecording ? "recording" : ""}`}
            onClick={onToggleRecording}
            title={isRecording ? "Stop recording & download set" : "Record master mix"}
            aria-label={isRecording ? "Stop Recording" : "Start Recording"}
          >
            <span className="rec-dot" aria-hidden="true" />
            <span>{isRecording ? `REC ${formatRecTime(recordingSeconds)}` : "REC"}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleCopyGuestLink()}
            title="Copy mobile guest request link"
          >
            {copiedGuestLink ? <Check size={13} color="#22c55e" /> : <Link size={13} />}
            <span>{copiedGuestLink ? "Copied!" : "Copy Guest Link"}</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowShortcuts(true)}
            title="Keyboard shortcuts"
            aria-label="Keyboard Shortcuts"
          >
            <HelpCircle size={15} />
            <span>?</span>
          </button>
        </div>
      </header>

      {warning && (
        <div className="banner-warning" role="status">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={15} />
            <span>{warning}</span>
          </div>
          <button
            type="button"
            className="icon-btn btn-sm"
            onClick={() => setWarning(null)}
            aria-label="Dismiss warning"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {showShortcuts && (
        <div
          className="modal-backdrop"
          onClick={() => setShowShortcuts(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard Shortcuts"
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="section-header">
              <h2 className="section-title">Keyboard Shortcuts</h2>
              <button
                type="button"
                className="icon-btn btn-sm"
                onClick={() => setShowShortcuts(false)}
                aria-label="Close shortcuts"
              >
                <X size={14} />
              </button>
            </div>
            <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 12 }}>
              Shortcuts are disabled automatically while typing in text inputs.
            </p>
            <div className="shortcut-list">
              {SHORTCUTS.map((item) => (
                <div key={item.key} className="shortcut-row">
                  <span>{item.action}</span>
                  <kbd>{item.key}</kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
