import { useEffect, useMemo, useRef, useState } from "react";
import { Disc3, Search, ThumbsUp, Upload } from "lucide-react";
import {
  fetchGuestRequests,
  fetchTracks,
  submitGuestRequest,
  uploadTrack,
  upvoteGuestRequest,
} from "../api/client";
import type { GuestRequest, TrackInfo } from "../types/dj";

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function GuestView() {
  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const [requests, setRequests] = useState<GuestRequest[]>([]);
  const [guestName, setGuestName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingTrackId, setPendingTrackId] = useState<string | null>(null);
  const [justRequestedId, setJustRequestedId] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    fetchTracks()
      .then((list) => {
        if (active) setTracks(list);
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : "Failed to load tracks.");
      });

    const loadRequests = () => {
      fetchGuestRequests()
        .then((list) => {
          if (active) setRequests(list);
        })
        .catch(() => {
          // Ignore transient polling errors
        });
    };

    loadRequests();
    const timer = window.setInterval(loadRequests, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter((t) => t.title.toLowerCase().includes(q));
  }, [tracks, searchQuery]);

  const handleRequest = async (trackId: string) => {
    setPendingTrackId(trackId);
    setErrorMsg(null);
    try {
      const created = await submitGuestRequest(trackId, guestName.trim() || undefined);
      setRequests((prev) => {
        const idx = prev.findIndex((r) => r.id === created.id);
        const next = idx >= 0 ? prev.map((r) => (r.id === created.id ? created : r)) : [...prev, created];
        return next.sort((a, b) => b.votes - a.votes || a.created_at - b.created_at);
      });
      setJustRequestedId(trackId);
      window.setTimeout(() => {
        setJustRequestedId((curr) => (curr === trackId ? null : curr));
      }, 1500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit request.");
    } finally {
      setPendingTrackId(null);
    }
  };

  const handleUpvote = async (reqId: string) => {
    setErrorMsg(null);
    try {
      const updated = await upvoteGuestRequest(reqId);
      setRequests((prev) =>
        prev
          .map((r) => (r.id === updated.id ? updated : r))
          .sort((a, b) => b.votes - a.votes || a.created_at - b.created_at)
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to upvote request.");
    }
  };

  const handleUploadFiles = async (files: FileList) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setErrorMsg(null);
    let done = 0;
    setUploadStatus(`Uploading 0/${list.length}...`);
    let nextIdx = 0;
    const workers = Math.min(3, list.length);
    const runWorker = async () => {
      while (nextIdx < list.length) {
        const file = list[nextIdx++];
        try {
          const added = await uploadTrack(file);
          setTracks((prev) => (prev.some((t) => t.id === added.id) ? prev : [added, ...prev]));
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : `Upload failed for ${file.name}`);
        } finally {
          done += 1;
          setUploadStatus(`Uploading ${done}/${list.length}...`);
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, () => runWorker()));
    setUploadStatus(null);
  };

  return (
    <div className="guest-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <div className="brand-icon" aria-hidden="true">
            <Disc3 size={18} />
          </div>
          <div>
            <h1 className="brand-title">PulseDeck</h1>
            <span className="brand-subtitle">Guest Song Requests</span>
          </div>
        </div>
      </header>

      {errorMsg && (
        <div className="banner-warning" role="alert">
          <span>{errorMsg}</span>
        </div>
      )}

      <section className="panel">
        <div className="guest-form-row" style={{ flexWrap: "wrap" }}>
          <label className="control-label" htmlFor="guest-name-input">
            Your Name
          </label>
          <input
            id="guest-name-input"
            type="text"
            className="text-input"
            placeholder="Your name (optional)"
            value={guestName}
            onChange={(e) => setGuestName(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadStatus !== null}
          >
            <Upload size={14} />
            <span>{uploadStatus ?? "Send Songs from Phone"}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp3,.wav,.m4a,.flac,.ogg,audio/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              if (e.target.files) {
                void handleUploadFiles(e.target.files);
              }
              e.target.value = "";
            }}
          />
        </div>
      </section>

      <section className="panel" aria-label="Up Next Requests">
        <div className="section-header">
          <h2 className="section-title">Up Next Requests ({requests.length})</h2>
          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Live • 4s</span>
        </div>
        {requests.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
            No requests yet. Pick a song below to request it!
          </div>
        ) : (
          <div className="guest-requests-list">
            {requests.map((req) => (
              <div key={req.id} className="guest-request-row">
                <div className="guest-request-info">
                  <span className="guest-request-title">{req.title}</span>
                  <span className="guest-request-meta">
                    Requested by {req.guest_name || "Guest"} • {req.votes} vote
                    {req.votes === 1 ? "" : "s"}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-deck-a"
                  onClick={() => void handleUpvote(req.id)}
                >
                  <ThumbsUp size={12} />
                  <span>▲ Upvote ({req.votes})</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel" aria-label="Available Tracks">
        <div className="section-header">
          <h2 className="section-title">Crate ({filteredTracks.length})</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, maxWidth: 260 }}>
            <Search size={14} color="#94a3b8" />
            <input
              type="text"
              className="text-input"
              placeholder="Search songs..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ width: "100%" }}
              aria-label="Search songs"
            />
          </div>
        </div>

        <div className="guest-track-list">
          {filteredTracks.length === 0 ? (
            <div style={{ color: "var(--text-muted)", fontSize: 13, padding: 12 }}>
              No matching songs found.
            </div>
          ) : (
            filteredTracks.map((track) => {
              const isRequested = justRequestedId === track.id;
              return (
                <div key={track.id} className="guest-track-card">
                  <div className="guest-track-meta">
                    <div className="guest-request-title">{track.title}</div>
                    <div className="guest-track-sub">
                      <span>{track.bpm > 0 ? `${track.bpm.toFixed(1)} BPM` : "-- BPM"}</span>
                      <span>•</span>
                      <span>{track.key || "—"}</span>
                      <span>•</span>
                      <span>{formatDuration(track.duration)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm ${isRequested ? "btn-primary" : "btn-deck-a"}`}
                    disabled={pendingTrackId === track.id}
                    onClick={() => void handleRequest(track.id)}
                  >
                    {isRequested ? "Requested!" : "Request"}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
