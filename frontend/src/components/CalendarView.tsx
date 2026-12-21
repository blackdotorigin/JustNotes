import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Link2,
  PanelLeftOpen,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { fetchCalendar, saveCalendarDay } from "../api";
import type { CalendarDay, CalendarTask, PackSummary } from "../types";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface Props {
  userId: string;
  allItems: PackSummary[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onNavigateNote: (videoId: string) => void;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EMPTY_DAY: CalendarDay = { title: "", markdown: "", tasks: [] };

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${
    String(date.getMonth() + 1).padStart(2, "0")
  }-${
    String(
      date.getDate(),
    ).padStart(2, "0")
  }`;
}

function dateFromKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function readLegacyCalendar(
  userId: string,
): { days: Record<string, CalendarDay>; error: string | null } {
  try {
    const raw = window.localStorage.getItem(`justnotes-calendar-v1:${userId}`);
    if (!raw) return { days: {}, error: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Calendar data has an invalid format.");
    }

    const days: Record<string, CalendarDay> = {};
    for (const [date, value] of Object.entries(parsed)) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        localDateKey(dateFromKey(date)) !== date ||
        !value ||
        typeof value !== "object"
      ) {
        throw new Error("Calendar data contains an invalid date entry.");
      }
      const day = value as Partial<CalendarDay>;
      if (
        typeof day.title !== "string" ||
        typeof day.markdown !== "string" ||
        !Array.isArray(day.tasks) ||
        !day.tasks.every(
          (task) =>
            task &&
            typeof task.id === "string" &&
            typeof task.text === "string" &&
            typeof task.done === "boolean",
        )
      ) {
        throw new Error("Calendar data contains an invalid note or checklist.");
      }
      days[date] = {
        title: day.title,
        markdown: day.markdown,
        tasks: day.tasks,
      };
    }
    return { days, error: null };
  } catch (error) {
    return {
      days: {},
      error: error instanceof Error
        ? error.message
        : "Could not read saved calendar data.",
    };
  }
}

function dateLabel(date: Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

export const CalendarView: React.FC<Props> = ({
  userId,
  allItems,
  sidebarOpen,
  onOpenSidebar,
  onNavigateNote,
}) => {
  const [days, setDays] = useState<Record<string, CalendarDay>>({});
  const [calendarLoaded, setCalendarLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [selectedDate, setSelectedDate] = useState(() =>
    localDateKey(new Date())
  );
  const [taskDraft, setTaskDraft] = useState("");
  const [linkTarget, setLinkTarget] = useState("");
  const [preview, setPreview] = useState(false);
  const [saveMessage, setSaveMessage] = useState("Loading your calendar…");
  const daysRef = useRef(days);
  const markdownEditorRef = useRef<HTMLTextAreaElement>(null);
  const saveVersionsRef = useRef(new Map<string, number>());
  const savedVersionsRef = useRef(new Map<string, number>());
  const saveTimersRef = useRef(new Map<string, number>());
  const savingDatesRef = useRef(new Set<string>());
  const pendingSavesRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const migrationErrorRef = useRef(false);

  useEffect(() => {
    daysRef.current = days;
  }, [days]);

  useEffect(() => {
    let active = true;
    setCalendarLoaded(false);
    setLoadError(null);
    setSaveMessage("Loading your calendar…");

    void fetchCalendar().then(async (response) => {
      const legacy = readLegacyCalendar(userId);
      const mergedDays = { ...legacy.days, ...response.days };
      const missingFromServer = Object.entries(legacy.days).filter(
        ([date]) => !(date in response.days),
      );
      let migrationError = legacy.error;

      if (missingFromServer.length > 0) {
        try {
          await Promise.all(
            missingFromServer.map(([date, day]) => saveCalendarDay(date, day)),
          );
          window.localStorage.removeItem(`justnotes-calendar-v1:${userId}`);
        } catch (error) {
          migrationError = error instanceof Error
            ? `Older calendar entries could not be migrated: ${error.message}`
            : "Older calendar entries could not be migrated.";
        }
      }

      if (!active) return;
      migrationErrorRef.current = Boolean(migrationError);
      daysRef.current = mergedDays;
      setDays(mergedDays);
      setCalendarLoaded(true);
      setStorageError(migrationError);
      setSaveMessage(migrationError ? "Sync needs attention" : "Saved to your account");
    }).catch((error: unknown) => {
      if (!active) return;
      setLoadError(error instanceof Error ? error.message : "Could not load your calendar.");
      setSaveMessage("Not synced");
    });

    return () => {
      active = false;
    };
  }, [loadAttempt, userId]);

  const persistCalendarDay = useCallback(async (date: string) => {
    if (savingDatesRef.current.has(date)) return;
    savingDatesRef.current.add(date);
    try {
      while (
        savedVersionsRef.current.get(date) !==
          saveVersionsRef.current.get(date)
      ) {
        const version = saveVersionsRef.current.get(date) ?? 0;
        const day = daysRef.current[date] ?? EMPTY_DAY;
        await saveCalendarDay(date, day);
        savedVersionsRef.current.set(date, version);
      }
      pendingSavesRef.current.delete(date);
      if (mountedRef.current) {
        setStorageError((current) =>
          current?.startsWith("Calendar changes could not be saved:")
            ? null
            : current
        );
        setSaveMessage(
          pendingSavesRef.current.size > 0
            ? "Saving to your account…"
            : migrationErrorRef.current
            ? "Sync needs attention"
            : "Saved to your account",
        );
      }
    } catch (error) {
      if (mountedRef.current) {
        setStorageError(error instanceof Error
          ? `Calendar changes could not be saved: ${error.message}`
          : "Calendar changes could not be saved.");
        setSaveMessage("Not saved");
      }
    } finally {
      savingDatesRef.current.delete(date);
    }
  }, []);

  const scheduleSave = (date: string) => {
    if (!calendarLoaded) return;
    const version = (saveVersionsRef.current.get(date) ?? 0) + 1;
    saveVersionsRef.current.set(date, version);
    pendingSavesRef.current.add(date);
    setStorageError((current) =>
      current?.startsWith("Calendar changes could not be saved:")
        ? null
        : current
    );
    setSaveMessage("Saving to your account…");
    const existingTimer = saveTimersRef.current.get(date);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    const timer = window.setTimeout(() => {
      saveTimersRef.current.delete(date);
      void persistCalendarDay(date);
    }, 350);
    saveTimersRef.current.set(date, timer);
  };

  const retrySync = () => {
    if (pendingSavesRef.current.size > 0) {
      setSaveMessage("Saving to your account…");
      for (const date of pendingSavesRef.current) {
        void persistCalendarDay(date);
      }
    } else {
      setLoadAttempt((attempt) => attempt + 1);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const [date, timer] of saveTimersRef.current) {
        window.clearTimeout(timer);
        void persistCalendarDay(date);
      }
      saveTimersRef.current.clear();
    };
  }, [persistCalendarDay]);

  const selected = dateFromKey(selectedDate);
  const monthStart = new Date(selected.getFullYear(), selected.getMonth(), 1);
  const monthLabel = dateLabel(monthStart, { month: "long", year: "numeric" });
  const todayKey = localDateKey(new Date());
  const entry = days[selectedDate] ?? EMPTY_DAY;
  const completedTasks = entry.tasks.filter((task) => task.done).length;

  useLayoutEffect(() => {
    const resizeEditor = () => {
      const editor = markdownEditorRef.current;
      if (!editor) return;
      if (window.matchMedia("(max-width: 700px)").matches) {
        editor.style.height = "auto";
        editor.style.height = `${editor.scrollHeight}px`;
      } else {
        editor.style.height = "";
      }
    };

    resizeEditor();
    window.addEventListener("resize", resizeEditor);
    return () => window.removeEventListener("resize", resizeEditor);
  }, [entry.markdown, preview]);

  const calendarCells = useMemo(() => {
    const start = new Date(monthStart);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return date;
    });
  }, [monthStart.getFullYear(), monthStart.getMonth()]);

  const updateDay = (update: (current: CalendarDay) => CalendarDay) => {
    setDays((current) => ({
      ...current,
      [selectedDate]: update(
        current[selectedDate] ?? { ...EMPTY_DAY, tasks: [] },
      ),
    }));
    scheduleSave(selectedDate);
  };

  const changeMonth = (amount: number) => {
    const next = new Date(
      selected.getFullYear(),
      selected.getMonth() + amount,
      1,
    );
    setSelectedDate(localDateKey(next));
  };

  const addTask = (event: React.FormEvent) => {
    event.preventDefault();
    const text = taskDraft.trim();
    if (!text) return;
    updateDay((current) => ({
      ...current,
      tasks: [...current.tasks, { id: crypto.randomUUID(), text, done: false }],
    }));
    setTaskDraft("");
  };

  const appendNoteLink = () => {
    const target = allItems.find((item) => item.video_id === linkTarget);
    if (!target) return;
    updateDay((current) => ({
      ...current,
      markdown: `${current.markdown}${
        current.markdown.trim() ? "\n\n" : ""
      }[[${target.video_id}|${target.title}]]`,
    }));
    setLinkTarget("");
  };

  const toggleMarkdownTask = (
    occurrenceIndex: number,
    nextChecked: boolean,
  ) => {
    let taskIndex = 0;
    const markdown = entry.markdown
      .split("\n")
      .map((line) =>
        line.replace(
          /^(\s*(?:[-*+]|\d+\.)\s+\[)( |x|X)(\])/,
          (match, before, _checked, after) => {
            if (taskIndex++ !== occurrenceIndex) return match;
            return `${before}${nextChecked ? "x" : " "}${after}`;
          },
        )
      )
      .join("\n");
    updateDay((current) => ({ ...current, markdown }));
  };

  return (
    <main className="workspace-main calendar-workspace">
      <header className="doc-topbar">
        <div className="topbar-left">
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSidebar}
              title="Open sidebar"
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <span className="breadcrumbs">
            <span className="breadcrumb-group">Workspace</span>
            <span className="breadcrumb-sep">/</span>
            <span className="breadcrumb-title">Calendar</span>
          </span>
        </div>
        <div
          className={`calendar-save-state ${
            storageError || loadError
              ? "error"
              : saveMessage.startsWith("Saving") ||
                  saveMessage.startsWith("Loading")
              ? "pending"
              : ""
          }`}
        >
          <span className="calendar-save-dot" />
          {saveMessage}
        </div>
      </header>

      <div className="calendar-scroll">
        {!calendarLoaded
          ? (
            <div className="calendar-load-state" role={loadError ? "alert" : "status"}>
              {loadError
                ? (
                  <>
                    <p>Could not sync your Calendar: {loadError}</p>
                    <button
                      type="button"
                      className="calendar-today-btn"
                      onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                    >
                      Try again
                    </button>
                  </>
                )
                : <p>Loading your Calendar…</p>}
            </div>
          )
          : (
            <>
        <section className="calendar-heading">
          <div className="calendar-heading-copy">
            <span className="calendar-eyebrow">
              <Sparkles size={13} /> YOUR PERSONAL PLANNER
            </span>
            <h1>Make time for what matters.</h1>
            <p>
              Keep daily thoughts, linked notes, and little promises in one calm
              place.
            </p>
          </div>
          <div className="calendar-month-control">
            <button
              type="button"
              className="icon-btn"
              onClick={() => changeMonth(-1)}
              aria-label="Previous month"
            >
              <ChevronLeft size={18} />
            </button>
            <strong>{monthLabel}</strong>
            <button
              type="button"
              className="icon-btn"
              onClick={() => changeMonth(1)}
              aria-label="Next month"
            >
              <ChevronRight size={18} />
            </button>
            <button
              type="button"
              className="calendar-today-btn"
              onClick={() => setSelectedDate(todayKey)}
            >
              Today
            </button>
          </div>
        </section>

        {storageError && (
          <div className="calendar-storage-error" role="alert">
            {storageError}
            <button type="button" onClick={retrySync}>Retry sync</button>
          </div>
        )}

        <div className="calendar-layout">
          <section
            className="calendar-month-card"
            aria-label={`${monthLabel} calendar`}
          >
            <div className="calendar-weekdays">
              {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
            </div>
            <div className="calendar-grid">
              {calendarCells.map((date) => {
                const key = localDateKey(date);
                const dayEntry = days[key];
                const hasNotes = Boolean(
                  dayEntry?.markdown.trim() || dayEntry?.title.trim(),
                );
                const taskCount = dayEntry?.tasks.length ?? 0;
                const inMonth = date.getMonth() === selected.getMonth();
                const daySummary = taskCount > 0
                  ? `, ${taskCount} checklist items`
                  : hasNotes
                  ? ", has notes"
                  : "";
                return (
                  <button
                    type="button"
                    key={key}
                    className={[
                      "calendar-day",
                      inMonth ? "" : "outside-month",
                      key === selectedDate ? "selected" : "",
                      key === todayKey ? "today" : "",
                    ].filter(Boolean).join(" ")}
                    onClick={() => setSelectedDate(key)}
                    aria-label={`${
                      dateLabel(date, {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                      })
                    }${daySummary}`}
                    aria-pressed={key === selectedDate}
                  >
                    <span className="calendar-day-number">
                      {date.getDate()}
                    </span>
                    {(hasNotes || taskCount > 0) && (
                      <span className="calendar-day-markers">
                        {hasNotes && <span className="calendar-note-marker" />}
                        {taskCount > 0 && (
                          <span className="calendar-task-count">
                            {taskCount}
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="calendar-legend">
              <span>
                <i className="calendar-note-marker" /> Notes
              </span>
              <span>
                <i className="calendar-legend-task" /> Checklist items
              </span>
            </div>
          </section>

          <section
            className="calendar-entry-card"
            aria-label="Selected day notes"
          >
            <div className="calendar-entry-header">
              <div className="calendar-date-icon">
                <CalendarDays size={18} />
              </div>
              <div className="calendar-entry-date">
                <span>{dateLabel(selected, { weekday: "long" })}</span>
                <h2>
                  {dateLabel(selected, {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })}
                </h2>
              </div>
              {selectedDate === todayKey && (
                <span className="calendar-today-pill">Today</span>
              )}
            </div>

            <div className="calendar-entry-scroll">
              <label
                className="calendar-field-label"
                htmlFor="calendar-entry-title"
              >
                A title for this day
              </label>
              <input
                id="calendar-entry-title"
                className="calendar-title-input"
                value={entry.title}
                onChange={(event) =>
                  updateDay((current) => ({
                    ...current,
                    title: event.target.value,
                  }))}
                placeholder="A little focus for today…"
                maxLength={120}
              />

              <div className="calendar-section-head">
                <div>
                  <h3>Daily notes</h3>
                  <p>
                    Write freely in Markdown or link a note with{" "}
                    <code>[[title]]</code>.
                  </p>
                </div>
                <div className="calendar-note-actions">
                  <select
                    value={linkTarget}
                    onChange={(event) => setLinkTarget(event.target.value)}
                    aria-label="Choose a note to link"
                  >
                    <option value="">Link a note…</option>
                    {allItems.map((item) => (
                      <option key={item.video_id} value={item.video_id}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="calendar-link-btn"
                    onClick={appendNoteLink}
                    disabled={!linkTarget}
                    title="Insert selected note link"
                  >
                    <Link2 size={14} />
                  </button>
                  <button
                    type="button"
                    className={`calendar-preview-btn ${
                      preview ? "active" : ""
                    }`}
                    onClick={() => setPreview((value) => !value)}
                  >
                    {preview ? "Write" : "Preview"}
                  </button>
                </div>
              </div>

              {preview
                ? (
                  <div className="calendar-markdown-preview">
                    {entry.markdown.trim()
                      ? (
                        <MarkdownRenderer
                          markdown={entry.markdown}
                          allItems={allItems}
                          onNavigateNote={onNavigateNote}
                          onToggleCheckbox={toggleMarkdownTask}
                        />
                      )
                      : (
                        <p className="calendar-empty-copy">
                          Your daily notes will look lovely here.
                        </p>
                      )}
                  </div>
                )
                : (
                  <textarea
                    ref={markdownEditorRef}
                    className="calendar-markdown-editor"
                    value={entry.markdown}
                    onChange={(event) =>
                      updateDay((current) => ({
                        ...current,
                        markdown: event.target.value,
                      }))}
                    placeholder={"## A thought for today\n\n- Write a note, add a bullet, or paste a [[note link]]."}
                    aria-label="Daily notes in Markdown"
                  />
                )}

              <div className="calendar-section-head calendar-checklist-head">
                <div>
                  <h3>Little steps</h3>
                  <p>
                    {entry.tasks.length === 0
                      ? "Add a checklist for this date."
                      : `${completedTasks} of ${entry.tasks.length} complete`}
                  </p>
                </div>
                <span className="calendar-task-summary">
                  {entry.tasks.length > 0
                    ? `${completedTasks}/${entry.tasks.length}`
                    : "Optional"}
                </span>
              </div>

              {entry.tasks.length > 0 && (
                <ul className="calendar-task-list">
                  {entry.tasks.map((task) => (
                    <li
                      key={task.id}
                      className={task.done ? "completed" : "pending"}
                    >
                      <button
                        type="button"
                        className="calendar-task-toggle"
                        onClick={() =>
                          updateDay((current) => ({
                            ...current,
                            tasks: current.tasks.map((item) =>
                              item.id === task.id
                                ? { ...item, done: !item.done }
                                : item
                            ),
                          }))}
                        aria-label={`${
                          task.done ? "Mark incomplete" : "Mark complete"
                        }: ${task.text}`}
                        aria-pressed={task.done}
                      >
                        {task.done ? <Check size={14} /> : <Circle size={14} />}
                      </button>
                      <span className="calendar-task-text">{task.text}</span>
                      <button
                        type="button"
                        className="calendar-task-delete"
                        onClick={() =>
                          updateDay((current) => ({
                            ...current,
                            tasks: current.tasks.filter((item) =>
                              item.id !== task.id
                            ),
                          }))}
                        aria-label={`Delete ${task.text}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <form className="calendar-add-task" onSubmit={addTask}>
                <input
                  value={taskDraft}
                  onChange={(event) => setTaskDraft(event.target.value)}
                  placeholder="Add a checklist item…"
                  aria-label="New checklist item"
                />
                <button
                  type="submit"
                  disabled={!taskDraft.trim()}
                  aria-label="Add checklist item"
                >
                  <Plus size={16} />
                  Add
                </button>
              </form>

              {allItems.length === 0 && (
                <p className="calendar-empty-copy calendar-no-notes">
                  Your saved notes will appear in the link menu when you create
                  or import one.
                </p>
              )}
            </div>
          </section>
        </div>
            </>
          )}
      </div>
    </main>
  );
};
