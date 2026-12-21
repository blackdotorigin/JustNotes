import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

const SPEED_OPTIONS = [1, 1.25, 1.5, 2] as const;
const BAR_COUNT = 34;

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Deterministic organic waveform heights (0.22–1.0) so each note has a stable look with zero decoding cost. */
function buildWaveformBars(seed: string): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < BAR_COUNT; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const rand = (h >>> 0) / 0xffffffff;
    // Gentle envelope so edges taper slightly like real speech audio.
    const pos = i / (BAR_COUNT - 1);
    const envelope = 0.55 + 0.45 * Math.sin(pos * Math.PI);
    const height = Math.max(0.2, Math.min(1, (0.26 + rand * 0.74) * envelope));
    bars.push(height);
  }
  return bars;
}

function cleanAudioTitle(rawLabel: string): { title: string; subtitle: string } {
  const stripped = rawLabel.replace(/^Voice note:\s*/i, "").trim();
  if (!stripped || /^voice-note-\d+\.[a-z0-9]+$/i.test(stripped)) {
    return { title: "Voice note", subtitle: "On this device" };
  }
  return { title: stripped, subtitle: "Local audio" };
}

interface Props {
  src: string;
  label: string;
  seed?: string;
}

export const AudioPlayerCard: React.FC<Props> = ({ src, label, seed }) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [dragging, setDragging] = useState(false);

  const bars = useMemo(() => buildWaveformBars(seed || label || src), [seed, label, src]);
  const { title, subtitle } = useMemo(() => cleanAudioTitle(label), [label]);
  const speed = SPEED_OPTIONS[speedIdx];
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const progress = hasDuration ? Math.max(0, Math.min(1, currentTime / duration)) : 0;

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      try {
        await el.play();
      } catch {
        setPlaying(false);
      }
    } else {
      el.pause();
    }
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const seekToClientX = (clientX: number) => {
    const track = trackRef.current;
    const el = audioRef.current;
    if (!track || !el || !hasDuration) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const nextTime = ratio * duration;
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!hasDuration) return;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    seekToClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!dragging) return;
    seekToClientX(e.clientX);
  };

  const handlePointerUp = () => {
    if (dragging) setDragging(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLSpanElement>) => {
    const el = audioRef.current;
    if (!el || !hasDuration) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      el.currentTime = Math.min(duration, el.currentTime + 5);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      el.currentTime = Math.max(0, el.currentTime - 5);
    } else if (e.key === " ") {
      e.preventDefault();
      void togglePlay();
    }
  };

  const updateDuration = () => {
    const el = audioRef.current;
    if (!el) return;
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
    }
  };

  return (
    <span className={`audio-player-card ${playing ? "playing" : ""}`} role="group" aria-label={title}>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
        }}
        onLoadedMetadata={updateDuration}
        onDurationChange={updateDuration}
        onTimeUpdate={() => {
          const el = audioRef.current;
          if (!el) return;
          setCurrentTime(el.currentTime);
          if (!hasDuration && Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          }
        }}
      />

      <button
        type="button"
        className="audio-play-btn"
        onClick={() => void togglePlay()}
        aria-label={playing ? "Pause audio" : "Play audio"}
      >
        {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="play-offset" />}
      </button>

      <span className="audio-body">
        <span className="audio-meta-row">
          <span className="audio-title" title={title}>{title}</span>
          <span className="audio-time">
            {formatAudioTime(currentTime)}
            {hasDuration ? ` / ${formatAudioTime(duration)}` : ""}
          </span>
        </span>

        <span
          ref={trackRef}
          className={`audio-wave ${hasDuration ? "seekable" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="Audio progress"
          aria-valuemin={0}
          aria-valuemax={hasDuration ? Math.round(duration) : 0}
          aria-valuenow={Math.round(currentTime)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
        >
          {bars.map((height, idx) => {
            const barPos = (idx + 0.5) / bars.length;
            const active = barPos <= progress;
            const nearHead = playing && Math.abs(barPos - progress) < 0.2;
            const delay = `${((idx % 7) * 0.09).toFixed(2)}s`;
            return (
              <span
                key={idx}
                className={`audio-bar ${active ? "active" : ""} ${nearHead ? "wave-live" : ""}`}
                style={{
                  height: `${Math.round(height * 100)}%`,
                  animationDelay: playing ? delay : undefined
                }}
              />
            );
          })}
        </span>

        <span className="audio-footer-row">
          <span className="audio-chip">
            {playing && (
              <span className="audio-eq" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            )}
            {playing ? "Playing" : subtitle}
          </span>
          <button
            type="button"
            className="audio-speed-btn"
            onClick={cycleSpeed}
            title="Playback speed"
            aria-label={`Playback speed ${speed}x`}
          >
            {speed}x
          </button>
        </span>
      </span>
    </span>
  );
};
