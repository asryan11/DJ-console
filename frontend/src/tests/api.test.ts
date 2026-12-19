import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchTracks,
  getStemStatus,
  saveHotCues,
  scanFolders,
  stemAudioUrl,
  trackAudioUrl,
  triggerStemSplit,
  uploadTrack,
} from "../api/client";
import type { HotCue, StemStatusResponse, TrackInfo } from "../types/dj";

const sampleTrack: TrackInfo = {
  id: "id_1",
  title: "Test Track",
  file_path: "C:/Music/test.mp3",
  duration: 180,
  bpm: 124,
  peaks: [0.2, 0.8],
  hot_cues: [],
  stems_status: "not_split",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("URL helpers", () => {
  it("builds track audio URL with URI encoding", () => {
    expect(trackAudioUrl("id_1")).toBe("/api/tracks/id_1/audio");
    expect(trackAudioUrl("a/b c")).toBe("/api/tracks/a%2Fb%20c/audio");
  });

  it("builds stem audio URL with URI encoding", () => {
    expect(stemAudioUrl("id_1", "vocals")).toBe("/api/tracks/id_1/stems/vocals");
    expect(stemAudioUrl("a/b c", "drums")).toBe("/api/tracks/a%2Fb%20c/stems/drums");
  });
});

describe("API client requests", () => {
  it("fetchTracks returns track list on 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([sampleTrack]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tracks = await fetchTracks();
    expect(tracks).toEqual([sampleTrack]);
    expect(fetchMock).toHaveBeenCalledWith("/api/tracks");
  });

  it("scanFolders posts optional folder list", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([sampleTrack]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const tracks = await scanFolders(["C:\\Music"]);
    expect(tracks).toEqual([sampleTrack]);
    expect(fetchMock).toHaveBeenCalledWith("/api/tracks/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: ["C:\\Music"] }),
    });
  });

  it("uploadTrack throws descriptive Error from JSON detail on 400", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Corrupt audio" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File([new Uint8Array([1, 2, 3])], "broken.mp3", { type: "audio/mpeg" });
    await expect(uploadTrack(file)).rejects.toThrow("Corrupt audio");
  });

  it("uploadTrack posts FormData and returns TrackInfo on 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleTrack), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File([new Uint8Array([1, 2, 3])], "track.mp3", { type: "audio/mpeg" });
    const result = await uploadTrack(file);
    expect(result).toEqual(sampleTrack);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/tracks/upload");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it("saveHotCues patches hot cues for a track", async () => {
    const cues: HotCue[] = [{ slot: 0, time: 12.5, label: "Drop", color: "#ff0055" }];
    const updated = { ...sampleTrack, hot_cues: cues };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(updated), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await saveHotCues("id_1", cues);
    expect(res).toEqual(updated);
    expect(fetchMock).toHaveBeenCalledWith("/api/tracks/id_1/cues", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hot_cues: cues }),
    });
  });

  it("triggerStemSplit and getStemStatus call stem endpoints", async () => {
    const statusPayload: StemStatusResponse = {
      track_id: "id_1",
      status: "queued",
      error: null,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(statusPayload), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...statusPayload, status: "ready" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const queued = await triggerStemSplit("id_1");
    expect(queued).toEqual(statusPayload);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/tracks/id_1/stems", { method: "POST" });

    const ready = await getStemStatus("id_1");
    expect(ready.status).toBe("ready");
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/tracks/id_1/stems/status");
  });
});
