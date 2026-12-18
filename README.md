# JustNotes

YouTube-to-Visual-Textbook pipeline built in **Rust** (`justnotes-core`, `justnotes-cli`, `justnotes-server`) with a **React + TypeScript** studio UI.

## Features

- **Input & Video Caching**: Accepts YouTube URLs, video IDs, or local video files (`ffprobe` + `yt-dlp`), automatically downloading and caching YouTube videos up to 720p when no local video is supplied.
- **English-First Transcript Ingestion**: Prefers creator English captions over auto-generated English captions, preserves timestamps and provenance, strips rolling WebVTT overlaps, and detects visual cue phrases.
- **Visual Frame Pipeline**: Fast-seek FFmpeg extraction around chapters, visual cues, and baseline intervals, 64-bit perceptual-hash (`dHash`) deduplication, `tesseract` OCR, and heuristic frame classification (`diagram`, `code`, `table`, `slide`, `whiteboard`).
- **3 Core Study Artifacts**: Generates `notes.md`, `diagrams.md`, and `code-snippets.md` (alongside `quality-report.md` and `metadata.json`) in an Obsidian-compatible `YouTube-Learning/<VIDEO_ID>/` folder.
- **Quality Assurance**: Verifies asset resolution, timestamp bounds, transcript provenance, and OCR uncertainties.
- **Web UI**: Axum HTTP API + React frontend for running jobs, checking tool availability, and browsing study packs with embedded screenshots.

## Quickstart

### Prerequisites

- Rust toolchain (`rustc` / `cargo`) + C linker (`build-essential`)
- Node.js 20+ (`npm`)
- `yt-dlp`, `ffmpeg`, `ffprobe`, and `tesseract-ocr`

### CLI

```bash
cargo run -p justnotes-cli -- check
cargo run -p justnotes-cli -- run "https://www.youtube.com/watch?v=VIDEO_ID" --video /path/to/video.webm
```

### API Server + React UI

```bash
# Terminal 1: Rust Axum API
cargo run -p justnotes-server -- --addr 127.0.0.1:8080

# Terminal 2: React Vite dev server
cd frontend && npm install && npm run dev
```
