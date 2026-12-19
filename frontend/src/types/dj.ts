export type StemName = "vocals" | "drums" | "bass" | "other";

export type StemStatus = "not_split" | "queued" | "splitting" | "ready" | "error";

export interface HotCue {
  slot: number;
  time: number;
  label: string;
  color: string;
}

export interface TrackInfo {
  id: string;
  title: string;
  file_path: string;
  duration: number;
  bpm: number;
  key?: string;
  beat_offset?: number;
  peaks: number[];
  hot_cues: HotCue[];
  stems_status: StemStatus;
}

export interface SavedPadInfo {
  pad_index: number;
  label: string;
  loop: boolean;
  bpm_sync: boolean;
  original_bpm: number | null;
  source_type: "sfx" | "file" | "capture";
}

export interface StemStatusResponse {
  track_id: string;
  status: StemStatus;
  error: string | null;
}

export type HeadphoneMode = "single" | "dual" | "split_mono";

export type DeckId = "A" | "B";
