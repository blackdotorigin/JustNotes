# JustNotes

A modern, local-first study workspace built with **Rust** (`justnotes-core`, `justnotes-server`, `justnotes-cli`) and **React + TypeScript**. Turns uploaded videos (or YouTube links) and Markdown notes into clean textbook notes, runnable code snippets, and visual diagrams.

## Architecture

- **Web App + Future Mobile/Desktop Ready**: Client-side **IndexedDB** caching (`localStore.ts`) hydrates the sidebar and renders notes instantaneously on the user's device — cutting server RAM and bandwidth usage.
- **Client-Side Video Helpers**: Browser-native `<video>` + `<canvas>` utilities (`clientFrames.ts`) probe metadata and extract/deduplicate WebP keyframes directly on the client device.
- **Auth & Multi-User Storage**: Postgres (`sqlx`, `DATABASE_URL`) stores users, RBAC roles, sessions, jobs queue (`FOR UPDATE SKIP LOCKED`), notes/packs with `GIN` full-text search, frames metadata, and backlinks.
- **Single-Request AI Notes**: Connect any OpenAI-compatible API key (auto-detects the best available chat model from `/models`) to transform incremental OCR + transcript into clean `notes.md`, `code-snippets.md`, and `diagrams.md` in **one request**.
- **Bounded Media Pipeline**: Process-wide `ffmpeg` and `tesseract` semaphores, streaming low-res frame analysis (>95% lower RAM), panic-safe `/tmp` cleanup, and automatic source video removal inside `data/_videos/` and `data/_uploads/`.
- **Clean Data Directory**: Server assets live under `data/` (override with `JUSTNOTES_DATA_DIR` or `--output-root`) — never exposed as local paths in the UI.

## Quickstart

### Prerequisites

- Rust toolchain (`rustc` / `cargo`) + C linker (`build-essential`)
- Node.js 20+ (`npm`)
- `ffmpeg`, `ffprobe`, and `tesseract-ocr` (`yt-dlp` optional for YouTube URLs)

### Run the Web App

```bash
# Terminal 1: Backend API + Auth + Worker Pool
export DATABASE_URL="postgres://USER:PASSWORD@HOST:5432/DBNAME"
cargo run --release -p justnotes-server -- --addr 127.0.0.1:8080

# Terminal 2: Frontend dev server (or serve frontend/dist directly from justnotes-server)
cd frontend && npm install && npm run dev
```

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | *(optional)* | Postgres connection URL for auth, RBAC, job queue, and full-text search |
| `JUSTNOTES_DATA_DIR` | `data` | Root directory for stored pack assets and temporary uploads |
| `JUSTNOTES_MAX_CONCURRENT_JOBS` | `1` in Docker; 75% of logical cores if unset | Max simultaneous video jobs processed by the worker pool |
| `JUSTNOTES_FFMPEG_CONCURRENCY` | 75% of logical cores (minimum 1) | Process-wide FFmpeg process cap |
| `JUSTNOTES_TESSERACT_CONCURRENCY` | 75% of logical cores (minimum 1) | Process-wide Tesseract OS process cap |
| `JUSTNOTES_KEEP_SOURCE_VIDEOS` | `0` | Set `1` to keep temporary uploaded/downloaded `.mp4` files after processing |

These are configured concurrency/thread limits, not live CPU-utilization measurements. Docker and the sample `.env` intentionally cap video jobs at one to protect low-RAM deployments; set `JUSTNOTES_MAX_CONCURRENT_JOBS` to a higher value to process multiple videos concurrently. Frame extraction and classification also run bounded parallel work within an individual video.
