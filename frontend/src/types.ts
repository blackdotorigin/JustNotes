export interface ToolAvailability {
  yt_dlp: boolean;
  ffmpeg: boolean;
  ffprobe: boolean;
  tesseract: boolean;
}

export interface PipelineProgress {
  stage: string;
  message: string;
  percent: number;
}

export interface JobRecord {
  id: string;
  input: string;
  state: "running" | "completed" | "failed";
  progress: PipelineProgress;
  video_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PackSummary {
  video_id: string;
  title: string;
  channel: string | null;
  duration_secs: number;
  transcript_source: string;
  transcript_language: string | null;
  frame_count: number;
  processed_at: string;
  is_custom_note: boolean;
  file_path: string | null;
}

export interface Chapter {
  title: string;
  start_secs: number;
  end_secs: number;
}

export interface VideoMetadata {
  video_id: string;
  title: string;
  channel: string | null;
  source_url: string;
  local_video_path: string | null;
  duration_secs: number;
  width: number | null;
  height: number | null;
  chapters: Chapter[];
  transcript_source: string;
  transcript_language: string | null;
  processed_at: string;
  status: string;
  warnings: string[];
}

export interface FrameInfo {
  id: string;
  filename: string;
  rel_path: string;
  timestamp_secs: number;
  source: string;
  kind: string;
  ocr_text: string;
  ocr_confidence_note: string | null;
  chapter_title: string | null;
}

export type DocSection = "notes" | "diagrams" | "code";
export type ThemeId = "light" | "paper" | "nord" | "dark";

export interface BacklinkItem {
  video_id: string;
  title: string;
  is_custom_note: boolean;
}

export interface PackDetail {
  metadata: VideoMetadata;
  frames: FrameInfo[];
  notes_md: string;
  diagrams_md: string;
  code_snippets_md: string;
  quality_report_md: string;
  is_custom_note: boolean;
  file_path: string | null;
  backlinks: BacklinkItem[];
}

export interface CreateJobPayload {
  input: string;
  local_video_path?: string;
  preferred_lang?: string;
  baseline_interval_secs?: number;
  max_frames?: number;
  overwrite?: boolean;
  allow_video_download?: boolean;
  strict_lang?: boolean;
  run_ocr?: boolean;
}

export interface CreateNotePayload {
  title: string;
  content?: string;
}

export interface UpdatePackPayload {
  section?: DocSection;
  content: string;
  title?: string;
}
