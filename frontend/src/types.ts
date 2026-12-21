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
  state: "running" | "completed" | "failed" | "cancelled";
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

export interface CalendarTask {
  id: string;
  text: string;
  done: boolean;
}

export interface CalendarDay {
  title: string;
  markdown: string;
  tasks: CalendarTask[];
}

export interface CalendarResponse {
  days: Record<string, CalendarDay>;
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
  raw_ocr_text?: string | null;
  ai_cleaned?: boolean;
  ocr_confidence_note: string | null;
  chapter_title: string | null;
}

export interface AiSettings {
  provider: string;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_masked: string;
  auto_clean_on_import: boolean;
  is_local: boolean;
  using_internal_ai?: boolean;
  pro_ai_daily_limit?: number | null;
  pro_ai_remaining?: number | null;
}

export interface CleanOcrStats {
  frames_processed: number;
  frames_cleaned: number;
  frames_failed: number;
  frames_skipped_unchanged?: number;
  batches_sent?: number;
  chars_before: number;
  chars_after: number;
  model_used?: string | null;
  notes_enhanced?: boolean;
  last_error?: string | null;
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

export interface NoteAttachmentResponse {
  filename: string;
  original_filename: string;
  content_type: string;
  extracted_markdown: string;
  extraction_warning: string | null;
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
  status?: string;
}

export type UploadPhase =
  | "idle"
  | "checking"
  | "uploading"
  | "paused"
  | "assembling"
  | "completed"
  | "error";

export interface SavedUploadSession {
  upload_id: string;
  fingerprint: string;
  file_name: string;
  file_size: number;
  last_modified: number;
  mime_type: string;
  chunk_size: number;
  total_chunks: number;
  uploaded_chunks: number[];
  updated_at: string;
}

export interface UploadInitPayload {
  fingerprint: string;
  file_name: string;
  file_size: number;
  mime_type: string;
  chunk_size: number;
  total_chunks: number;
}

export interface UploadInitResponse {
  upload_id: string;
  chunk_size?: number;
  uploaded_chunks?: number[];
}

export interface UploadStatusResponse {
  upload_id: string;
  uploaded_chunks: number[];
  total_chunks?: number;
  completed?: boolean;
  local_video_path?: string;
}

export interface UploadCompleteResponse {
  upload_id: string;
  local_video_path: string;
  file_name?: string;
  file_size?: number;
}

export type UserRole = "admin" | "user";

export interface AuthUser {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  is_pro: boolean;
  is_active: boolean;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
  expires_at: string;
}

export interface AdminUserRow {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  is_pro: boolean;
  is_active: boolean;
  pack_count: number;
  job_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminStats {
  total_users: number;
  active_users: number;
  total_packs: number;
  total_jobs: number;
  running_jobs: number;
  queued_jobs: number;
}
