import { useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { FolderSearch, ListPlus, Search, Sparkles, Upload } from "lucide-react";
import { scanFolders, uploadTrack } from "../api/client";
import type { DeckId, GuestRequest, TrackInfo } from "../types/dj";

interface CrateLibraryProps {
  tracks: TrackInfo[];
  queue: TrackInfo[];
  autoMix: boolean;
  guestRequests: GuestRequest[];
  onTracksMerged: (incoming: TrackInfo[]) => void;
  onTrackAdded: (track: TrackInfo) => void;
  onLoadToDeck: (deckId: DeckId, track: TrackInfo) => void;
  onTriggerStemSplit: (trackId: string) => void;
  onSplitAllStems: () => void;
  onToggleAutoMix: () => void;
  onAddToQueue: (track: TrackInfo) => void;
  onRemoveFromQueue: (index: number) => void;
  onClearQueue: () => void;
  onDismissGuestRequest: (reqId: string) => void;
  onError: (msg: string) => void;
}

const ALLOWED_EXTENSIONS = [".mp3", ".wav", ".m4a", ".flac", ".ogg"];

function isSupportedAudioFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function CrateLibrary({
  tracks,
  queue,
  autoMix,
  guestRequests,
  onTracksMerged,
  onTrackAdded,
  onLoadToDeck,
  onTriggerStemSplit,
  onSplitAllStems,
  onToggleAutoMix,
  onAddToQueue,
  onRemoveFromQueue,
  onClearQueue,
  onDismissGuestRequest,
  onError,
}: CrateLibraryProps) {
  const [folderPath, setFolderPath] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [autoSplitOnDrop, setAutoSplitOnDrop] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.file_path.toLowerCase().includes(q)
    );
  }, [tracks, searchQuery]);

  const hasUnsplitTracks = useMemo(
    () => tracks.some((t) => t.stems_status === "not_split" || t.stems_status === "error"),
    [tracks]
  );

  const handleScan = async () => {
    setIsScanning(true);
    try {
      const trimmed = folderPath.trim();
      const result = await scanFolders(trimmed ? [trimmed] : undefined);
      onTracksMerged(result);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to scan folder.");
    } finally {
      setIsScanning(false);
    }
  };

  const handleFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    const validFiles: File[] = [];
    for (const file of list) {
      if (!isSupportedAudioFile(file)) {
        onError(
          `Unsupported file "${file.name}". Supported formats: ${ALLOWED_EXTENSIONS.join(", ")}.`
        );
      } else {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    setIsUploading(true);
    setUploadProgress({ done: 0, total: validFiles.length });
    let nextIdx = 0;
    let completed = 0;
    const workerCount = Math.min(3, validFiles.length);

    const runWorker = async () => {
      while (nextIdx < validFiles.length) {
        const file = validFiles[nextIdx++];
        try {
          const track = await uploadTrack(file);
          onTrackAdded(track);
          if (autoSplitOnDrop && (track.stems_status === "not_split" || track.stems_status === "error")) {
            onTriggerStemSplit(track.id);
          }
        } catch (err) {
          onError(
            err instanceof Error
              ? `Upload failed for "${file.name}": ${err.message}`
              : `Upload failed for "${file.name}".`
          );
        } finally {
          completed += 1;
          setUploadProgress({ done: completed, total: validFiles.length });
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    } finally {
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      void handleFiles(e.dataTransfer.files);
    }
  };

  return (
    <section className="panel" aria-label="Crate Library">
      <div className="section-header">
        <h2 className="section-title">Crate Library ({filteredTracks.length})</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, maxWidth: 260 }}>
          <Search size={14} color="#94a3b8" />
          <input
            type="text"
            className="text-input"
            placeholder="Search tracks..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: "100%" }}
            aria-label="Search tracks"
          />
        </div>
      </div>

      <div className="crate-toolbar">
        <input
          type="text"
          className="text-input"
          placeholder="Local music folder path (optional, uses default if blank)"
          value={folderPath}
          onChange={(e) => setFolderPath(e.target.value)}
          style={{ flex: 1, minWidth: 220 }}
          aria-label="Local folder path"
        />
        <button
          type="button"
          className="btn"
          onClick={() => void handleScan()}
          disabled={isScanning}
        >
          <FolderSearch size={14} />
          <span>{isScanning ? "Scanning..." : "Scan Folder"}</span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={onSplitAllStems}
          disabled={!hasUnsplitTracks}
          title="Queue stem splitting for all unsplit tracks"
        >
          <Sparkles size={14} />
          <span>Split All</span>
        </button>
        <label
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", cursor: "pointer" }}
          title="Automatically queue stem separation when dropping songs"
        >
          <input
            type="checkbox"
            checked={autoSplitOnDrop}
            onChange={(e) => setAutoSplitOnDrop(e.target.checked)}
          />
          <span>Auto-split on drop</span>
        </label>
      </div>

      <div
        className={`dropzone ${isDragging ? "dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
          <Upload size={15} />
          <span>
            {isUploading && uploadProgress
              ? `Uploading & analyzing ${uploadProgress.done}/${uploadProgress.total}...`
              : "Drag & drop multiple audio files here, or click to browse (.mp3, .wav, .m4a, .flac, .ogg)"}
          </span>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,.m4a,.flac,.ogg,audio/*"
          multiple
          style={{ display: "none" }}
          onChange={(e) => {
            if (e.target.files) {
              void handleFiles(e.target.files);
            }
            e.target.value = "";
          }}
        />
      </div>

      <div className="track-table-wrap">
        <table className="track-table">
          <thead>
            <tr>
              <th>Title</th>
              <th>Key</th>
              <th>BPM</th>
              <th>Duration</th>
              <th>Stems</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredTracks.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ textAlign: "center", color: "var(--text-muted)", padding: 20 }}>
                  No tracks in crate yet. Scan a local folder or upload audio files above.
                </td>
              </tr>
            ) : (
              filteredTracks.map((track) => {
                const isSplitting =
                  track.stems_status === "queued" || track.stems_status === "splitting";
                return (
                  <tr key={track.id}>
                    <td style={{ fontWeight: 600, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {track.title}
                    </td>
                    <td>
                      <span className={track.key ? "key-badge" : "key-badge empty"}>
                        {track.key || "—"}
                      </span>
                    </td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>
                      {track.bpm > 0 ? track.bpm.toFixed(1) : "--"}
                    </td>
                    <td style={{ fontFamily: "var(--font-mono)" }}>
                      {formatDuration(track.duration)}
                    </td>
                    <td>
                      <span className={`status-badge status-${track.stems_status}`}>
                        {track.stems_status.replace("_", " ")}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-deck-a"
                          onClick={() => onLoadToDeck("A", track)}
                        >
                          Load A
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-deck-b"
                          onClick={() => onLoadToDeck("B", track)}
                        >
                          Load B
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onAddToQueue(track)}
                          title="Add to Up Next Queue"
                        >
                          <ListPlus size={12} />
                          <span>+ Queue</span>
                        </button>
                        {track.stems_status !== "ready" && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isSplitting}
                            onClick={() => onTriggerStemSplit(track.id)}
                            title="Split into Vocals, Drums, Bass & Melody"
                          >
                            <Sparkles size={12} />
                            <span>{isSplitting ? "Splitting..." : "Split Stems"}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Up Next Queue Strip */}
      <div className="subpanel">
        <div className="subpanel-header">
          <span>Up Next Queue ({queue.length})</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${autoMix ? "btn-primary" : ""}`}
              onClick={onToggleAutoMix}
              title="Automatically load next queued track and re-arm transitions"
            >
              Auto-Mix: {autoMix ? "ON" : "OFF"}
            </button>
            {queue.length > 0 && (
              <button type="button" className="btn btn-sm" onClick={onClearQueue}>
                Clear
              </button>
            )}
          </div>
        </div>
        {queue.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            Queue is empty. Click &ldquo;+ Queue&rdquo; on any track above.
          </div>
        ) : (
          <div className="queue-strip">
            {queue.map((item, idx) => (
              <div key={`${item.id}-${idx}`} className="queue-chip">
                <span className="queue-chip-index">{idx + 1}.</span>
                <span className="queue-chip-title" title={item.title}>
                  {item.title}
                </span>
                <button
                  type="button"
                  className="queue-chip-remove"
                  onClick={() => onRemoveFromQueue(idx)}
                  aria-label={`Remove ${item.title} from queue`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Guest Requests Panel */}
      <div className="subpanel">
        <div className="subpanel-header">
          <span>Guest Requests ({guestRequests.length})</span>
          <span style={{ fontSize: 10, color: "var(--text-muted)" }}>Live • 4s poll</span>
        </div>
        {guestRequests.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 12 }}>
            No guest requests yet. Share the Guest Link from the top bar.
          </div>
        ) : (
          <div className="guest-requests-list">
            {guestRequests.map((req) => {
              const matchedTrack = tracks.find((t) => t.id === req.track_id);
              return (
                <div key={req.id} className="guest-request-row">
                  <div className="guest-request-info">
                    <span className="guest-request-title">{req.title}</span>
                    <span className="guest-request-meta">
                      by {req.guest_name || "Guest"} • ▲ {req.votes}
                    </span>
                  </div>
                  <div className="guest-request-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-deck-a"
                      disabled={!matchedTrack}
                      onClick={() => matchedTrack && onLoadToDeck("A", matchedTrack)}
                    >
                      Load A
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-deck-b"
                      disabled={!matchedTrack}
                      onClick={() => matchedTrack && onLoadToDeck("B", matchedTrack)}
                    >
                      Load B
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!matchedTrack}
                      onClick={() => matchedTrack && onAddToQueue(matchedTrack)}
                    >
                      + Queue
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => onDismissGuestRequest(req.id)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
