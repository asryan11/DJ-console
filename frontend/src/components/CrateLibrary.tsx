import { useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { FolderSearch, Search, Sparkles, Upload } from "lucide-react";
import { scanFolders, uploadTrack } from "../api/client";
import type { DeckId, TrackInfo } from "../types/dj";

interface CrateLibraryProps {
  tracks: TrackInfo[];
  onTracksMerged: (incoming: TrackInfo[]) => void;
  onTrackAdded: (track: TrackInfo) => void;
  onLoadToDeck: (deckId: DeckId, track: TrackInfo) => void;
  onTriggerStemSplit: (trackId: string) => void;
  onSplitAllStems: () => void;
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
  onTracksMerged,
  onTrackAdded,
  onLoadToDeck,
  onTriggerStemSplit,
  onSplitAllStems,
  onError,
}: CrateLibraryProps) {
  const [folderPath, setFolderPath] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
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

    setIsUploading(true);
    try {
      for (const file of list) {
        if (!isSupportedAudioFile(file)) {
          onError(
            `Unsupported file "${file.name}". Supported formats: ${ALLOWED_EXTENSIONS.join(", ")}.`
          );
          continue;
        }
        try {
          const track = await uploadTrack(file);
          onTrackAdded(track);
        } catch (err) {
          onError(
            err instanceof Error
              ? `Upload failed for "${file.name}": ${err.message}`
              : `Upload failed for "${file.name}".`
          );
        }
      }
    } finally {
      setIsUploading(false);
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
            {isUploading
              ? "Uploading & analyzing track..."
              : "Drag & drop audio files here, or click to browse (.mp3, .wav, .m4a, .flac, .ogg)"}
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
    </section>
  );
}
