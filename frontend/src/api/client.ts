import type {
  GuestRequest,
  HotCue,
  SavedPadInfo,
  StemName,
  StemStatusResponse,
  TrackInfo,
} from "../types/dj";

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

export async function fetchSavedPads(): Promise<SavedPadInfo[]> {
  const response = await fetch("/api/sampler/pads");
  return parseJsonResponse<SavedPadInfo[]>(response);
}

export async function saveSamplerPad(
  padIndex: number,
  wavBlob: Blob,
  meta: {
    label: string;
    loop: boolean;
    bpmSync: boolean;
    originalBpm: number | null;
    sourceType: "file" | "capture";
  }
): Promise<SavedPadInfo> {
  const formData = new FormData();
  formData.append("file", wavBlob, `pad-${padIndex}.wav`);
  formData.append("label", meta.label);
  formData.append("loop", String(meta.loop));
  formData.append("bpm_sync", String(meta.bpmSync));
  if (meta.originalBpm !== null) {
    formData.append("original_bpm", String(meta.originalBpm));
  }
  formData.append("source_type", meta.sourceType);

  const response = await fetch(`/api/sampler/pads/${padIndex}`, {
    method: "PUT",
    body: formData,
  });
  return parseJsonResponse<SavedPadInfo>(response);
}

export async function deleteSamplerPad(padIndex: number): Promise<void> {
  const response = await fetch(`/api/sampler/pads/${padIndex}`, {
    method: "DELETE",
  });
  await parseJsonResponse<unknown>(response);
}

export function samplerPadAudioUrl(padIndex: number): string {
  return `/api/sampler/pads/${padIndex}/audio`;
}

export async function saveSweetSpot(
  trackId: string,
  sweetSpotIn: number | null,
  sweetSpotOut: number | null
): Promise<TrackInfo> {
  const response = await fetch(`/api/tracks/${encodeURIComponent(trackId)}/sweet-spot`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sweet_spot_in: sweetSpotIn,
      sweet_spot_out: sweetSpotOut,
    }),
  });
  return parseJsonResponse<TrackInfo>(response);
}

export async function fetchGuestRequests(): Promise<GuestRequest[]> {
  const response = await fetch("/api/requests");
  return parseJsonResponse<GuestRequest[]>(response);
}

export async function submitGuestRequest(
  trackId: string,
  guestName?: string
): Promise<GuestRequest> {
  const payload =
    guestName !== undefined
      ? { track_id: trackId, guest_name: guestName }
      : { track_id: trackId };
  const response = await fetch("/api/requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<GuestRequest>(response);
}

export async function upvoteGuestRequest(reqId: string): Promise<GuestRequest> {
  const response = await fetch(`/api/requests/${encodeURIComponent(reqId)}/upvote`, {
    method: "POST",
  });
  return parseJsonResponse<GuestRequest>(response);
}

export async function dismissGuestRequest(reqId: string): Promise<void> {
  const response = await fetch(`/api/requests/${encodeURIComponent(reqId)}`, {
    method: "DELETE",
  });
  await parseJsonResponse<unknown>(response);
}
