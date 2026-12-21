import React, { useEffect, useState } from "react";
import { BatteryCharging, Clock, Zap } from "lucide-react";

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

export const NoteWidget: React.FC<{ name: string }> = ({ name }) => {
  const normalized = name.trim().toLowerCase();
  if (normalized === "clock1") return <Clock1Widget />;
  if (normalized === "clock2") return <Clock2Widget />;
  if (normalized === "battery" || normalized === "battery1") return <BatteryWidget />;

  return (
    <span className="note-widget-unknown" title={`Unknown widget "${name}"`}>
      <Clock size={12} />
      {`{{widget:${name}}}`}
    </span>
  );
};
