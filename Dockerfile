# =========================================================================
# JustNotes — Multi-stage production Dockerfile
# Builds React frontend + Rust Axum API + runtime media/OCR toolchain
# =========================================================================

# ---- Stage 1: Build React + TypeScript frontend ----
FROM node:20-slim AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm install --no-audit --no-fund

COPY frontend/ ./
RUN npm run build

# ---- Stage 2: Build Rust server binary (release) ----
FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /app

COPY Cargo.toml ./
COPY crates ./crates

RUN cargo build --release -p justnotes-server

# ---- Stage 3: Minimal production runtime ----
FROM debian:bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        ffmpeg \
        python3 \
        tesseract-ocr \
        tesseract-ocr-eng \
        yt-dlp \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --shell /bin/sh justnotes \
    && mkdir -p /data /app/frontend/dist \
    && chown -R justnotes:justnotes /data /app

WORKDIR /app

COPY --from=rust-builder /app/target/release/justnotes-server /app/justnotes-server
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

USER justnotes

ENV PORT=8080 \
    JUSTNOTES_ADDR=0.0.0.0:8080 \
    JUSTNOTES_DATA_DIR=/data \
    JUSTNOTES_FRONTEND_DIST=/app/frontend/dist \
    JUSTNOTES_MAX_CONCURRENT_JOBS=1 \
    RUST_LOG=info

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["/app/justnotes-server"]
