import type { HotCue, StemName, StemStatusResponse, TrackInfo } from "../types/dj";

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detailMessage = `Request failed (${response.status})`;
    const rawText = await response.text().catch(() => "");
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText) as { detail?: unknown };
        if (typeof parsed.detail === "string" && parsed.detail.trim()) {
          detailMessage = parsed.detail;
        } else if (parsed.detail !== undefined) {
          detailMessage = JSON.stringify(parsed.detail);
        } else {
          detailMessage = rawText;
        }
      } catch {
        detailMessage = rawText;
      }
    }
    throw new Error(detailMessage);
  }
  return (await response.json()) as T;
}

export async function fetchTracks(): Promise<TrackInfo[]> {
  const response = await fetch("/api/tracks");
  return parseJsonResponse<TrackInfo[]>(response);
}

export async function scanFolders(folders?: string[]): Promise<TrackInfo[]> {
  const response = await fetch("/api/tracks/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(folders !== undefined ? { folders } : {}),
  });
  return parseJsonResponse<TrackInfo[]>(response);
}

export async function uploadTrack(file: File): Promise<TrackInfo> {
  const formData = new FormData();
  formData.append("file", file);
  const response = await fetch("/api/tracks/upload", {
    method: "POST",
    body: formData,
  });
  return parseJsonResponse<TrackInfo>(response);
}

export async function saveHotCues(trackId: string, cues: HotCue[]): Promise<TrackInfo> {
  const response = await fetch(`/api/tracks/${encodeURIComponent(trackId)}/cues`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hot_cues: cues }),
  });
  return parseJsonResponse<TrackInfo>(response);
}

export async function triggerStemSplit(trackId: string): Promise<StemStatusResponse> {
  const response = await fetch(`/api/tracks/${encodeURIComponent(trackId)}/stems`, {
    method: "POST",
  });
  return parseJsonResponse<StemStatusResponse>(response);
}

export async function getStemStatus(trackId: string): Promise<StemStatusResponse> {
  const response = await fetch(`/api/tracks/${encodeURIComponent(trackId)}/stems/status`);
  return parseJsonResponse<StemStatusResponse>(response);
}

export function trackAudioUrl(trackId: string): string {
  return `/api/tracks/${encodeURIComponent(trackId)}/audio`;
}

export function stemAudioUrl(trackId: string, stem: StemName): string {
  return `/api/tracks/${encodeURIComponent(trackId)}/stems/${encodeURIComponent(stem)}`;
}
