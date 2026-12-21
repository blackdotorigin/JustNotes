import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Activity, BatteryCharging, Clock, Cpu, HardDrive, Pause, Play, Zap } from "lucide-react";
import { detectDeviceRam } from "../lib/deviceRam";

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

interface NavigatorWithBattery extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
}

const EV_SEGMENTS = 12;

/** Updates only on minute boundaries (and when tab becomes visible) for minimal CPU usage. */
function useMinuteClock(): Date {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    let timerId: number | undefined;

    const scheduleNextMinute = () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      const current = new Date();
      setNow(current);
      const msUntilNextMinute =
        (60 - current.getSeconds()) * 1000 - current.getMilliseconds() + 25;
      timerId = window.setTimeout(scheduleNextMinute, Math.max(250, msUntilNextMinute));
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        scheduleNextMinute();
      }
    };

    const initial = new Date();
    const initialDelay =
      (60 - initial.getSeconds()) * 1000 - initial.getMilliseconds() + 25;
    timerId = window.setTimeout(scheduleNextMinute, Math.max(250, initialDelay));
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  return now;
}

function getTimeParts(date: Date): {
  hour: string;
  minute: string;
  period: string;
  weekday: string;
  dateShort: string;
} {
  const formatted = date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
  const periodMatch = formatted.match(/\s*([AaPp]\.?[Mm]\.?)$/);
  const period = periodMatch ? periodMatch[1].toUpperCase().replace(/\./g, "") : "";
  const timeOnly = periodMatch ? formatted.slice(0, periodMatch.index).trim() : formatted.trim();
  const [rawHour = "00", rawMin = "00"] = timeOnly.split(":");

  return {
    hour: rawHour.padStart(2, "0"),
    minute: rawMin.padStart(2, "0"),
    period,
    weekday: date.toLocaleDateString([], { weekday: "long" }),
    dateShort: date.toLocaleDateString([], { month: "short", day: "numeric" })
  };
}

/** OnePlus signature touch: renders the digit `1` in iconic OnePlus red. */
function renderOnePlusDigits(digits: string): React.ReactNode {
  return digits.split("").map((ch, idx) => (
    <span key={idx} className={ch === "1" ? "op-digit-one" : "op-digit"}>
      {ch}
    </span>
  ));
}

/** Medium OnePlus / OxygenOS stacked lock-screen style clock (hour over minute). */
const Clock1Widget: React.FC = () => {
  const now = useMinuteClock();
  const { hour, minute, period, weekday, dateShort } = getTimeParts(now);

  return (
    <span
      className="note-widget op-clock-card op-clock-stacked"
      aria-label={`Current time ${hour}:${minute} ${period}`}
    >
      <span className="op-clock-digits">
        <span className="op-clock-hour">{renderOnePlusDigits(hour)}</span>
        <span className="op-clock-minute">{renderOnePlusDigits(minute)}</span>
      </span>
      <span className="op-clock-meta">
        <span className="op-clock-weekday">{weekday}</span>
        <span className="op-clock-date">{dateShort}</span>
        <span className="op-clock-tags">
          {period && <span className="op-clock-pill">{period}</span>}
          <span className="op-clock-dot" aria-hidden="true" />
          <span className="op-clock-local">Local</span>
        </span>
      </span>
    </span>
  );
};

/** Medium OnePlus horizontal / wide clock variant. */
const Clock2Widget: React.FC = () => {
  const now = useMinuteClock();
  const { hour, minute, period, weekday, dateShort } = getTimeParts(now);

  return (
    <span
      className="note-widget op-clock-card op-clock-wide"
      aria-label={`Current time ${hour}:${minute} ${period}`}
    >
      <span className="op-clock-wide-top">
        <span className="op-clock-wide-time">
          {renderOnePlusDigits(hour)}
          <span className="op-clock-colon" aria-hidden="true">:</span>
          {renderOnePlusDigits(minute)}
        </span>
        {period && <span className="op-clock-pill">{period}</span>}
      </span>
      <span className="op-clock-wide-bottom">
        <span className="op-clock-weekday">{weekday}</span>
        <span className="op-clock-sep" aria-hidden="true">•</span>
        <span className="op-clock-date">{dateShort}</span>
      </span>
    </span>
  );
};

interface BatteryState {
  status: "loading" | "ready" | "unsupported";
  level: number;
  charging: boolean;
}

/** Medium modern EV vehicle instrument-cluster battery gauge. */
const BatteryWidget: React.FC = () => {
  const [battery, setBattery] = useState<BatteryState>({
    status: "loading",
    level: 0,
    charging: false
  });

  useEffect(() => {
    const nav = navigator as NavigatorWithBattery;
    if (typeof nav.getBattery !== "function") {
      setBattery({ status: "unsupported", level: 0, charging: false });
      return;
    }

    let active = true;
    let manager: BatteryManagerLike | null = null;

    const sync = () => {
      if (!active || !manager) return;
      setBattery({
        status: "ready",
        level: Math.max(0, Math.min(100, Math.round(manager.level * 100))),
        charging: Boolean(manager.charging)
      });
    };

    nav
      .getBattery()
      .then((bm) => {
        if (!active) return;
        manager = bm;
        sync();
        bm.addEventListener("levelchange", sync);
        bm.addEventListener("chargingchange", sync);
      })
      .catch(() => {
        if (active) setBattery({ status: "unsupported", level: 0, charging: false });
      });

    return () => {
      active = false;
      if (manager) {
        manager.removeEventListener("levelchange", sync);
        manager.removeEventListener("chargingchange", sync);
      }
    };
  }, []);

  if (battery.status === "unsupported") {
    return (
      <span className="note-widget ev-battery-card unsupported" role="status">
        <span className="ev-battery-head">
          <span className="ev-battery-title">
            <BatteryCharging size={15} />
            Energy Pack
          </span>
          <span className="ev-status-pill">Unavailable</span>
        </span>
        <span className="ev-battery-readout">
          <span className="ev-battery-pct">--</span>
          <span className="ev-battery-unit">%</span>
        </span>
        <span className="ev-cells" aria-hidden="true">
          {Array.from({ length: EV_SEGMENTS }, (_, idx) => (
            <span key={idx} className="ev-cell" />
          ))}
        </span>
        <span className="ev-battery-footer">
          <span>Browser does not expose battery telemetry</span>
        </span>
      </span>
    );
  }

  if (battery.status === "loading") {
    return (
      <span className="note-widget ev-battery-card" role="status">
        <span className="ev-battery-head">
          <span className="ev-battery-title">
            <BatteryCharging size={15} />
            Energy Pack
          </span>
          <span className="ev-status-pill">Reading</span>
        </span>
        <span className="ev-battery-readout">
          <span className="ev-battery-pct">--</span>
          <span className="ev-battery-unit">%</span>
        </span>
        <span className="ev-cells" aria-hidden="true">
          {Array.from({ length: EV_SEGMENTS }, (_, idx) => (
            <span key={idx} className="ev-cell" />
          ))}
        </span>
      </span>
    );
  }

  const tone = battery.charging
    ? "charging"
    : battery.level <= 20
      ? "low"
      : battery.level <= 50
        ? "medium"
        : "high";

  const filledCells = Math.max(
    battery.level > 0 ? 1 : 0,
    Math.round((battery.level / 100) * EV_SEGMENTS)
  );
  const statusLabel = battery.charging
    ? battery.level >= 100
      ? "Charged"
      : "Charging"
    : battery.level <= 20
      ? "Reserve"
      : "Ready";
  const modeLabel = battery.charging
    ? "Plugged AC"
    : battery.level <= 20
      ? "Eco Save"
      : "Normal";

  return (
    <span
      className={`note-widget ev-battery-card ${tone}`}
      aria-label={`Battery ${battery.level}%${battery.charging ? ", charging" : ""}`}
    >
      <span className="ev-battery-head">
        <span className="ev-battery-title">
          {battery.charging ? <Zap size={15} className="ev-zap" /> : <BatteryCharging size={15} />}
          Energy Pack
        </span>
        <span className="ev-status-pill">
          {battery.charging && <span className="ev-live-dot" aria-hidden="true" />}
          {statusLabel}
        </span>
      </span>

      <span className="ev-battery-readout">
        <span className="ev-battery-pct">{battery.level}</span>
        <span className="ev-battery-unit">%</span>
      </span>

      <span className="ev-cells" aria-hidden="true">
        {Array.from({ length: EV_SEGMENTS }, (_, idx) => (
          <span
            key={idx}
            className={`ev-cell ${idx < filledCells ? "filled" : ""} ${
              battery.charging && idx === filledCells - 1 ? "pulse" : ""
            }`}
          />
        ))}
      </span>

      <span className="ev-battery-footer">
        <span className="ev-stat">
          <span className="ev-stat-label">Power</span>
          <span className="ev-stat-val">{modeLabel}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Cells</span>
          <span className="ev-stat-val">{filledCells}/{EV_SEGMENTS}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Health</span>
          <span className="ev-stat-val">{battery.level <= 20 ? "Low" : "Optimal"}</span>
        </span>
      </span>
    </span>
  );
};

interface PerformanceMemoryLike {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

interface PerformanceWithMemory extends Performance {
  memory?: PerformanceMemoryLike;
}

interface RamSample {
  ts: number;
  usedMb: number;
  totalMb: number;
  pct: number;
}

type RamSourceKind = "android-native" | "js-heap" | "unsupported";

const RAM_HISTORY_LEN = 30;
const RAM_INTERVALS = [1000, 2000, 5000] as const;

function formatMbOrGb(mb: number): string {
  if (!Number.isFinite(mb) || mb < 0) return "--";
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${Math.round(mb)} MB`;
}

/**
 * Interactive live RAM telemetry widget (`{{resource:ram}}`).
 * - Android APK: exact physical system RAM via native ActivityManager (`DeviceRamPlugin`).
 * - Chromium web: live tab JS heap via `performance.memory` (+ `navigator.deviceMemory` tier).
 */
const ResourceRamWidget: React.FC = () => {
  const [samples, setSamples] = useState<RamSample[]>([]);
  const [source, setSource] = useState<RamSourceKind | "loading">("loading");
  const [deviceTierGb, setDeviceTierGb] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [intervalMs, setIntervalMs] = useState<number>(2000);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const sampleOnce = useCallback(async () => {
    try {
      const info = await detectDeviceRam();
      setDeviceTierGb((prev) => prev ?? (info.source !== "estimated" ? info.tierGb : null));

      if (info.source === "android-native" && info.availMb !== null && info.rawTotalGb > 0) {
        const totalMb = Math.round(info.rawTotalGb * 1024);
        const usedMb = Math.max(0, totalMb - info.availMb);
        const pct = totalMb > 0 ? Math.min(100, Math.round((usedMb / totalMb) * 1000) / 10) : 0;
        setSource("android-native");
        setSamples((prev) => [...prev.slice(-(RAM_HISTORY_LEN - 1)), { ts: Date.now(), usedMb, totalMb, pct }]);
        return;
      }

      const mem = (performance as PerformanceWithMemory).memory;
      if (mem && mem.jsHeapSizeLimit > 0) {
        const usedMb = mem.usedJSHeapSize / (1024 * 1024);
        const totalMb = mem.jsHeapSizeLimit / (1024 * 1024);
        const pct = Math.min(100, Math.round((usedMb / totalMb) * 1000) / 10);
        setSource("js-heap");
        setSamples((prev) => [...prev.slice(-(RAM_HISTORY_LEN - 1)), { ts: Date.now(), usedMb, totalMb, pct }]);
        return;
      }

      setSource("unsupported");
    } catch {
      setSource("unsupported");
    }
  }, []);

  useEffect(() => {
    if (paused) return;
    let timerId: number | undefined;
    let disposed = false;

    const run = () => {
      if (disposed || document.visibilityState === "hidden") return;
      void sampleOnce();
    };

    run();
    timerId = window.setInterval(run, intervalMs);

    const onVisibility = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      if (timerId !== undefined) window.clearInterval(timerId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [paused, intervalMs, sampleOnce]);

  const latest = samples[samples.length - 1] ?? null;
  const inspected = hoverIdx !== null && samples[hoverIdx] ? samples[hoverIdx] : latest;
  const peakPct = useMemo(
    () => samples.reduce((max, s) => Math.max(max, s.pct), 0),
    [samples]
  );

  // Build responsive SVG area path scaled cleanly for visibility
  const chart = useMemo(() => {
    const W = 360;
    const H = 96;
    const padY = 8;
    const usableH = H - padY * 2;
    if (samples.length === 0) return { W, H, line: "", area: "", points: [] as { x: number; y: number }[] };

    const maxVal = Math.max(10, Math.ceil((Math.max(...samples.map((s) => s.pct)) * 1.25) / 10) * 10);
    const scaleMax = Math.min(100, maxVal);
    const step = samples.length > 1 ? W / (RAM_HISTORY_LEN - 1) : 0;
    const startX = W - (samples.length - 1) * step;

    const points = samples.map((s, i) => ({
      x: Math.round((startX + i * step) * 10) / 10,
      y: Math.round((padY + usableH - (Math.min(scaleMax, s.pct) / scaleMax) * usableH) * 10) / 10
    }));

    const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
    const first = points[0];
    const last = points[points.length - 1];
    const area = `${line} L${last.x},${H} L${first.x},${H} Z`;
    return { W, H, line, area, points, scaleMax };
  }, [samples]);

  const handleChartPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || chart.points.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * chart.W;
    let nearest = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chart.points.length; i++) {
      const dist = Math.abs(chart.points[i].x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = i;
      }
    }
    setHoverIdx(nearest);
  };

  const cycleInterval = () => {
    const idx = RAM_INTERVALS.indexOf(intervalMs as (typeof RAM_INTERVALS)[number]);
    setIntervalMs(RAM_INTERVALS[(idx + 1) % RAM_INTERVALS.length]);
  };

  const currentPct = inspected?.pct ?? 0;
  const tone =
    source === "unsupported"
      ? "muted"
      : currentPct >= 80
        ? "high"
        : currentPct >= 55
          ? "medium"
          : "normal";

  const sourceLabel =
    source === "android-native"
      ? "System RAM"
      : source === "js-heap"
        ? "JS Heap"
        : source === "loading"
          ? "Reading"
          : "Unavailable";

  const hoverAgeSecs =
    hoverIdx !== null && latest && samples[hoverIdx]
      ? Math.max(0, Math.round((latest.ts - samples[hoverIdx].ts) / 1000))
      : null;

  const activePoint =
    hoverIdx !== null && chart.points[hoverIdx]
      ? chart.points[hoverIdx]
      : chart.points[chart.points.length - 1] ?? null;

  return (
    <span className={`note-widget ram-card ${tone}`} role="region" aria-label="Live memory monitor">
      <span className="ram-head">
        <span className="ram-title">
          <Activity size={15} className="ram-icon" />
          Memory Monitor
        </span>
        <span className="ram-controls">
          <span className="ram-source-pill">{sourceLabel}</span>
          {source !== "unsupported" && (
            <>
              <button
                type="button"
                className="ram-ctrl-btn"
                onClick={cycleInterval}
                title="Change refresh interval"
                aria-label={`Refresh every ${intervalMs / 1000} seconds`}
              >
                {intervalMs / 1000}s
              </button>
              <button
                type="button"
                className="ram-ctrl-btn"
                onClick={() => setPaused((p) => !p)}
                title={paused ? "Resume live graph" : "Pause live graph"}
                aria-label={paused ? "Resume live graph" : "Pause live graph"}
              >
                {paused ? <Play size={11} /> : <Pause size={11} />}
              </button>
            </>
          )}
        </span>
      </span>

      <span className="ram-readout-row">
        <span className="ram-readout-main">
          <span className="ram-pct">{inspected ? inspected.pct.toFixed(1) : "--"}</span>
          <span className="ram-pct-unit">%</span>
        </span>
        <span className="ram-readout-sub">
          {inspected
            ? `${formatMbOrGb(inspected.usedMb)} / ${formatMbOrGb(inspected.totalMb)}`
            : source === "unsupported"
              ? "Live RAM API unavailable in this browser"
              : "Sampling memory…"}
          {hoverAgeSecs !== null && hoverAgeSecs > 0 ? ` · ${hoverAgeSecs}s ago` : ""}
        </span>
      </span>

      <span className="ram-chart-wrap">
        <svg
          ref={svgRef}
          className="ram-chart-svg"
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          preserveAspectRatio="none"
          onPointerMove={handleChartPointer}
          onPointerDown={handleChartPointer}
          onPointerLeave={() => setHoverIdx(null)}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="ramAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--ram-accent)" stopOpacity="0.34" />
              <stop offset="100%" stopColor="var(--ram-accent)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line x1="0" y1="24" x2={chart.W} y2="24" className="ram-grid-line" />
          <line x1="0" y1="56" x2={chart.W} y2="56" className="ram-grid-line" />
          <line x1="0" y1="88" x2={chart.W} y2="88" className="ram-grid-line" />
          {chart.area && <path d={chart.area} fill="url(#ramAreaGrad)" />}
          {chart.line && <path d={chart.line} className="ram-line-path" />}
          {activePoint && (
            <>
              {hoverIdx !== null && (
                <line
                  x1={activePoint.x}
                  y1="0"
                  x2={activePoint.x}
                  y2={chart.H}
                  className="ram-crosshair"
                />
              )}
              <circle cx={activePoint.x} cy={activePoint.y} r="3.6" className="ram-dot" />
            </>
          )}
        </svg>
      </span>

      <span className="ram-footer">
        <span className="ev-stat">
          <span className="ev-stat-label">Used</span>
          <span className="ev-stat-val">{inspected ? formatMbOrGb(inspected.usedMb) : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Free</span>
          <span className="ev-stat-val">
            {inspected ? formatMbOrGb(Math.max(0, inspected.totalMb - inspected.usedMb)) : "--"}
          </span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Peak</span>
          <span className="ev-stat-val">{samples.length ? `${peakPct.toFixed(1)}%` : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Device</span>
          <span className="ev-stat-val">{deviceTierGb ? `~${deviceTierGb} GB` : "--"}</span>
        </span>
      </span>
    </span>
  );
};

interface MetricSample {
  ts: number;
  pct: number;
  detail: string;
}

const SparklineAreaChart: React.FC<{
  samples: MetricSample[];
  hoverIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
}> = ({ samples, hoverIdx, onHoverIdx }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const gradId = useId().replace(/:/g, "");

  const chart = useMemo(() => {
    const W = 360;
    const H = 96;
    const padY = 8;
    const usableH = H - padY * 2;
    if (samples.length === 0) return { W, H, line: "", area: "", points: [] as { x: number; y: number }[] };

    const maxVal = Math.max(10, Math.ceil((Math.max(...samples.map((s) => s.pct)) * 1.25) / 10) * 10);
    const scaleMax = Math.min(100, maxVal);
    const step = samples.length > 1 ? W / (RAM_HISTORY_LEN - 1) : 0;
    const startX = W - (samples.length - 1) * step;

    const points = samples.map((s, i) => ({
      x: Math.round((startX + i * step) * 10) / 10,
      y: Math.round((padY + usableH - (Math.min(scaleMax, s.pct) / scaleMax) * usableH) * 10) / 10
    }));

    const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
    const first = points[0];
    const last = points[points.length - 1];
    const area = `${line} L${last.x},${H} L${first.x},${H} Z`;
    return { W, H, line, area, points };
  }, [samples]);

  const handlePointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || chart.points.length === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * chart.W;
    let nearest = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chart.points.length; i++) {
      const dist = Math.abs(chart.points[i].x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = i;
      }
    }
    onHoverIdx(nearest);
  };

  const activePoint =
    hoverIdx !== null && chart.points[hoverIdx]
      ? chart.points[hoverIdx]
      : chart.points[chart.points.length - 1] ?? null;

  return (
    <span className="ram-chart-wrap">
      <svg
        ref={svgRef}
        className="ram-chart-svg"
        viewBox={`0 0 ${chart.W} ${chart.H}`}
        preserveAspectRatio="none"
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => onHoverIdx(null)}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--ram-accent)" stopOpacity="0.34" />
            <stop offset="100%" stopColor="var(--ram-accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1="0" y1="24" x2={chart.W} y2="24" className="ram-grid-line" />
        <line x1="0" y1="56" x2={chart.W} y2="56" className="ram-grid-line" />
        <line x1="0" y1="88" x2={chart.W} y2="88" className="ram-grid-line" />
        {chart.area && <path d={chart.area} fill={`url(#${gradId})`} />}
        {chart.line && <path d={chart.line} className="ram-line-path" />}
        {activePoint && (
          <>
            {hoverIdx !== null && (
              <line
                x1={activePoint.x}
                y1="0"
                x2={activePoint.x}
                y2={chart.H}
                className="ram-crosshair"
              />
            )}
            <circle cx={activePoint.x} cy={activePoint.y} r="3.6" className="ram-dot" />
          </>
        )}
      </svg>
    </span>
  );
};

/**
 * Interactive live CPU / main-thread load widget (`{{resource:cpu}}`).
 * Browsers block raw OS-wide CPU%, so this measures real event-loop drift load
 * alongside `navigator.hardwareConcurrency` (real logical core count).
 */
const ResourceCpuWidget: React.FC = () => {
  const [samples, setSamples] = useState<MetricSample[]>([]);
  const [paused, setPaused] = useState(false);
  const [intervalMs, setIntervalMs] = useState<number>(1000);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 0 : 0;

  useEffect(() => {
    if (paused) return;
    let timerId: number | undefined;
    let disposed = false;
    let expected = performance.now() + intervalMs;

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      if (document.visibilityState === "visible") {
        const driftMs = Math.max(0, now - expected);
        // Map event-loop lag (0..250ms) to a smooth 0..100% main-thread load readout.
        const pct = Math.min(100, Math.round((driftMs / Math.max(120, intervalMs * 0.25)) * 1000) / 10);
        setSamples((prev) => [
          ...prev.slice(-(RAM_HISTORY_LEN - 1)),
          { ts: Date.now(), pct, detail: `${Math.round(driftMs)} ms lag` }
        ]);
      }
      expected = performance.now() + intervalMs;
      timerId = window.setTimeout(tick, intervalMs);
    };

    timerId = window.setTimeout(tick, intervalMs);
    return () => {
      disposed = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [paused, intervalMs]);

  const latest = samples[samples.length - 1] ?? null;
  const inspected = hoverIdx !== null && samples[hoverIdx] ? samples[hoverIdx] : latest;
  const avgPct = useMemo(
    () => (samples.length ? samples.reduce((sum, s) => sum + s.pct, 0) / samples.length : 0),
    [samples]
  );
  const peakPct = useMemo(() => samples.reduce((max, s) => Math.max(max, s.pct), 0), [samples]);
  const pctVal = inspected?.pct ?? 0;
  const tone = pctVal >= 80 ? "high" : pctVal >= 50 ? "medium" : "normal";
  const hoverAgeSecs =
    hoverIdx !== null && latest && samples[hoverIdx]
      ? Math.max(0, Math.round((latest.ts - samples[hoverIdx].ts) / 1000))
      : null;

  const cycleInterval = () => {
    const idx = RAM_INTERVALS.indexOf(intervalMs as (typeof RAM_INTERVALS)[number]);
    setIntervalMs(RAM_INTERVALS[(idx + 1) % RAM_INTERVALS.length]);
  };

  return (
    <span className={`note-widget ram-card cpu-card ${tone}`} role="region" aria-label="Live CPU load monitor">
      <span className="ram-head">
        <span className="ram-title">
          <Cpu size={15} className="ram-icon" />
          CPU Monitor
        </span>
        <span className="ram-controls">
          <span className="ram-source-pill">Thread Load</span>
          <button
            type="button"
            className="ram-ctrl-btn"
            onClick={cycleInterval}
            title="Change refresh interval"
          >
            {intervalMs / 1000}s
          </button>
          <button
            type="button"
            className="ram-ctrl-btn"
            onClick={() => setPaused((p) => !p)}
            title={paused ? "Resume live graph" : "Pause live graph"}
            aria-label={paused ? "Resume live graph" : "Pause live graph"}
          >
            {paused ? <Play size={11} /> : <Pause size={11} />}
          </button>
        </span>
      </span>

      <span className="ram-readout-row">
        <span className="ram-readout-main">
          <span className="ram-pct">{inspected ? inspected.pct.toFixed(1) : "0.0"}</span>
          <span className="ram-pct-unit">%</span>
        </span>
        <span className="ram-readout-sub">
          {inspected ? inspected.detail : "Measuring loop lag…"}
          {hoverAgeSecs !== null && hoverAgeSecs > 0 ? ` · ${hoverAgeSecs}s ago` : ""}
        </span>
      </span>

      <SparklineAreaChart samples={samples} hoverIdx={hoverIdx} onHoverIdx={setHoverIdx} />

      <span className="ram-footer">
        <span className="ev-stat">
          <span className="ev-stat-label">Cores</span>
          <span className="ev-stat-val">{cores || "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Avg</span>
          <span className="ev-stat-val">{samples.length ? `${avgPct.toFixed(1)}%` : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Peak</span>
          <span className="ev-stat-val">{samples.length ? `${peakPct.toFixed(1)}%` : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">State</span>
          <span className="ev-stat-val">{paused ? "Paused" : "Live"}</span>
        </span>
      </span>
    </span>
  );
};

interface StorageInfo {
  status: "loading" | "ready" | "unsupported";
  usedMb: number;
  quotaMb: number;
  pct: number;
}

/** Live device/app storage widget (`{{resource:storage}}` / `{{resource:memory}}`). */
const ResourceStorageWidget: React.FC = () => {
  const [info, setInfo] = useState<StorageInfo>({
    status: "loading",
    usedMb: 0,
    quotaMb: 0,
    pct: 0
  });

  const refresh = useCallback(async () => {
    try {
      if (!navigator.storage || typeof navigator.storage.estimate !== "function") {
        setInfo({ status: "unsupported", usedMb: 0, quotaMb: 0, pct: 0 });
        return;
      }
      const est = await navigator.storage.estimate();
      const usage = est.usage ?? 0;
      const quota = est.quota ?? 0;
      const usedMb = usage / (1024 * 1024);
      const quotaMb = quota / (1024 * 1024);
      const pct = quota > 0 ? Math.min(100, Math.round((usage / quota) * 1000) / 10) : 0;
      setInfo({ status: "ready", usedMb, quotaMb, pct });
    } catch {
      setInfo({ status: "unsupported", usedMb: 0, quotaMb: 0, pct: 0 });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const tone =
    info.status !== "ready"
      ? "muted"
      : info.pct >= 85
        ? "high"
        : info.pct >= 60
          ? "medium"
          : "normal";
  const freeMb = Math.max(0, info.quotaMb - info.usedMb);

  return (
    <span className={`note-widget ram-card storage-card ${tone}`} role="region" aria-label="Storage memory monitor">
      <span className="ram-head">
        <span className="ram-title">
          <HardDrive size={15} className="ram-icon" />
          Storage Memory
        </span>
        <span className="ram-controls">
          <span className="ram-source-pill">
            {info.status === "ready" ? "App Quota" : info.status === "loading" ? "Reading" : "Unavailable"}
          </span>
          {info.status === "ready" && (
            <button
              type="button"
              className="ram-ctrl-btn"
              onClick={() => void refresh()}
              title="Refresh storage usage"
            >
              Sync
            </button>
          )}
        </span>
      </span>

      <span className="ram-readout-row">
        <span className="ram-readout-main">
          <span className="ram-pct">{info.status === "ready" ? formatMbOrGb(info.usedMb).split(" ")[0] : "--"}</span>
          <span className="ram-pct-unit">
            {info.status === "ready" ? formatMbOrGb(info.usedMb).split(" ")[1] : ""}
          </span>
        </span>
        <span className="ram-readout-sub">
          {info.status === "ready"
            ? `${info.pct.toFixed(1)}% of ${formatMbOrGb(info.quotaMb)}`
            : info.status === "loading"
              ? "Checking quota…"
              : "Storage estimate unavailable"}
        </span>
      </span>

      <span className="storage-bar-track" aria-hidden="true">
        <span
          className="storage-bar-fill"
          style={{ width: `${Math.max(info.usedMb > 0 ? 2 : 0, info.pct)}%` }}
        />
      </span>

      <span className="ram-footer">
        <span className="ev-stat">
          <span className="ev-stat-label">Used</span>
          <span className="ev-stat-val">{info.status === "ready" ? formatMbOrGb(info.usedMb) : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Free</span>
          <span className="ev-stat-val">{info.status === "ready" ? formatMbOrGb(freeMb) : "--"}</span>
        </span>
        <span className="ev-stat">
          <span className="ev-stat-label">Quota</span>
          <span className="ev-stat-val">{info.status === "ready" ? formatMbOrGb(info.quotaMb) : "--"}</span>
        </span>
      </span>
    </span>
  );
};

/** All-in-one Resource Pack (`{{resource:pack}}` / `{{resource:all}}`): CPU + RAM + Storage. */
const ResourcePackWidget: React.FC = () => (
  <span className="resource-pack-grid" role="group" aria-label="System resource pack">
    <ResourceCpuWidget />
    <ResourceRamWidget />
    <ResourceStorageWidget />
  </span>
);

export const NoteWidget: React.FC<{ name: string }> = ({ name }) => {
  const normalized = name.trim().toLowerCase();
  if (normalized === "clock1") return <Clock1Widget />;
  if (normalized === "clock2") return <Clock2Widget />;
  if (normalized === "battery" || normalized === "battery1") return <BatteryWidget />;
  if (normalized === "resource:ram" || normalized === "ram") return <ResourceRamWidget />;
  if (normalized === "resource:cpu" || normalized === "cpu") return <ResourceCpuWidget />;
  if (
    normalized === "resource:storage" ||
    normalized === "resource:memory" ||
    normalized === "resource:disk" ||
    normalized === "storage"
  ) {
    return <ResourceStorageWidget />;
  }
  if (
    normalized === "resource:pack" ||
    normalized === "resource:all" ||
    normalized === "resource:system"
  ) {
    return <ResourcePackWidget />;
  }

  return (
    <span className="note-widget-unknown" title={`Unknown widget "${name}"`}>
      <Clock size={12} />
      {`{{${normalized.startsWith("resource:") ? normalized : `widget:${name}`}}}`}
    </span>
  );
};
