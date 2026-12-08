import { useCallback, useEffect, useState } from "react";
import {
  type Briefing,
  type Day,
  getDay,
  getDays,
  getRefresh,
  isNative,
  type Status,
  serverUrl,
  setServerUrl,
  setStatus,
  startRefresh,
  unreadCount,
} from "./api";
import { BriefingRow } from "./components/BriefingRow";
import { NotifyRow } from "./components/NotifyRow";
import { Reader } from "./components/Reader";
import { ServerForm } from "./components/ServerForm";
import { Usage } from "./components/Usage";
import { updateUnread } from "./notify";
import type { SwipeAction } from "./swipe";

/** How often the app checks for new briefings on its own while it's on screen. */
const AUTO_SYNC_MS = 30_000;

/** Calls `sync` every 30 s while visible, on coming back online or on screen, as todo does. */
function useAutoSync(sync: () => void) {
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && sync();
    const timer = window.setInterval(onVisible, AUTO_SYNC_MS);
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sync]);
}

/** How often the app asks whether a refresh it's waiting on is over. */
const REFRESH_POLL_MS = 3_000;

/** Where the morning popup remembers the last day it was shown for. */
const POPUP_KEY = "skimmer.popup-day";

/** The day the popup was last shown for, if the browser lets us know. */
function popupDay(): string | null {
  try {
    return localStorage.getItem(POPUP_KEY);
  } catch {
    return null;
  }
}

/** Remembers that the popup was shown for `day`. */
function rememberPopup(day: string) {
  try {
    localStorage.setItem(POPUP_KEY, day);
  } catch {
    // Private window: the popup may show again, which is harmless.
  }
}

/** The last status change, so the toast can undo it. */
interface Undo {
  id: number;
  status: Status;
  text: string;
}

/** The app: the day's briefings, a reader, and the usage history. */
export function App() {
  const [page, setPage] = useState<"today" | "usage">("today");
  const [days, setDays] = useState<Day[]>([]);
  const [day, setDay] = useState<string | null>(null);
  const [briefings, setBriefings] = useState<Briefing[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [popup, setPopup] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Why the last sync failed, offline say; cleared by the next one that works.
  const [syncError, setSyncError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Each refresh pays for a Claude call per topic: ask first, so a stray tap costs nothing.
  const [confirmRefresh, setConfirmRefresh] = useState(false);
  const native = isNative();
  const [server, setServer] = useState(serverUrl);
  // The Tauri app can't fetch anything until it knows where the server is.
  const [editServer, setEditServer] = useState(native && !server);
  // Bumped by the auto sync: the effects below fetch again on each bump.
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  useAutoSync(bump);

  const refreshDays = useCallback(async () => {
    const fresh = await getDays();
    // The server answered: an earlier failed sync is over.
    setSyncError(null);
    setDays(fresh);
    // The newest day's briefings: the ones the notifications are for.
    const newest = fresh[0] ? await getDay(fresh[0].day) : [];
    void updateUnread(newest);
    return fresh;
  }, []);

  // `tick` is read so the effect runs again on each auto sync.
  useEffect(() => {
    void tick;
    if (native && !server) return;
    refreshDays()
      .then((fresh) => {
        const newest = fresh[0];
        if (!newest) return;
        if (newest.unread > 0 && popupDay() !== newest.day) {
          // A new morning, even with the app left open: show it.
          setDay(newest.day);
          setPopup(true);
        } else {
          setDay((d) => d ?? newest.day);
        }
      })
      .catch((e: unknown) => setSyncError(String(e)));
  }, [refreshDays, tick, native, server]);

  // A run already going on start, the daily one say, shows as one.
  useEffect(() => {
    if (native && !server) return;
    getRefresh().then(
      (r) => setRefreshing(r.running),
      () => {
        // An older server without refresh: the button just starts one.
      },
    );
  }, [native, server]);

  // While a run is going, ask every few seconds; once it's over, fetch what it wrote.
  useEffect(() => {
    if (!refreshing) return;
    const timer = window.setInterval(() => {
      getRefresh().then(
        (r) => {
          if (r.running) return;
          setRefreshing(false);
          if (r.error) setError(r.error);
          bump();
        },
        (e: unknown) => {
          setRefreshing(false);
          setError(String(e));
        },
      );
    }, REFRESH_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshing, bump]);

  const refreshNow = async () => {
    setConfirmRefresh(false);
    setError(null);
    setRefreshing(true);
    try {
      await startRefresh();
    } catch {
      // A 409 means a run is going already: follow it. Any other failure
      // shows on the first poll.
    }
  };

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 4000);
    return () => clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    void tick;
    if (native && !server) return;
    if (day) getDay(day).then(setBriefings, (e: unknown) => setSyncError(String(e)));
  }, [day, tick, native, server]);

  const change = useCallback(
    async (id: number, status: Status, text?: string) => {
      const before = briefings.find((b) => b.id === id);
      if (!before || before.status === status) return;
      try {
        const saved = await setStatus(id, status);
        setBriefings((list) => list.map((b) => (b.id === id ? saved : b)));
        if (text) setUndo({ id, status: before.status, text });
        await refreshDays();
      } catch (e) {
        setError(String(e));
      }
    },
    [briefings, refreshDays],
  );

  const openBriefing = (b: Briefing) => {
    setOpen(b.id);
    if (b.status === "unread") void change(b.id, "viewed");
  };

  const swipe = (b: Briefing, action: SwipeAction) =>
    action === "read"
      ? change(b.id, "finished", "Marked as read")
      : change(b.id, "unread", "Kept for later");

  const closePopup = () => {
    setPopup(false);
    if (day) rememberPopup(day);
  };

  const saveServer = (url: string) => {
    setServerUrl(url);
    setServer(url);
    setEditServer(false);
    setError(null);
    setSyncError(null);
    setDays([]);
    setDay(null);
    setBriefings([]);
    bump();
  };

  const current = briefings.find((b) => b.id === open);
  // Stable, so the reader's slide out isn't restarted by a re-render.
  const closeReader = useCallback(() => setOpen(null), []);
  const finishCurrent = useCallback(() => {
    if (open !== null) void change(open, "finished");
  }, [open, change]);

  if (current) {
    return (
      <main>
        <Reader briefing={current} onBack={closeReader} onFinished={finishCurrent} />
      </main>
    );
  }

  const today = days.find((d) => d.day === day);
  const left = briefings.filter((b) => b.status !== "finished");
  const order = [...left, ...briefings.filter((b) => b.status === "finished")];

  return (
    <>
      <header>
        <b>skimmer</b>
        {unreadCount(days) > 0 && <span className="badge">{unreadCount(days)}</span>}
        <nav>
          <button
            type="button"
            className={page === "today" ? "active" : ""}
            onClick={() => setPage("today")}
          >
            Today
          </button>
          <button
            type="button"
            className={page === "usage" ? "active" : ""}
            onClick={() => setPage("usage")}
          >
            Usage
          </button>
          <button type="button" disabled={refreshing} onClick={() => setConfirmRefresh(true)}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </nav>
      </header>
      <main>
        {(error ?? syncError) && <p className="status error">{error ?? syncError}</p>}
        {page === "usage" ? (
          <>
            <Usage days={days} />
            {native && (
              <p className="notify">
                <button type="button" onClick={() => setEditServer(true)}>
                  Server: {server}
                </button>
              </p>
            )}
          </>
        ) : (
          <>
            <div className="days">
              {days.map((d) => (
                <button
                  type="button"
                  key={d.day}
                  className={d.day === day ? "day on" : "day"}
                  onClick={() => setDay(d.day)}
                >
                  {d.day.slice(5)}
                  {d.unread + d.viewed > 0 && <i />}
                </button>
              ))}
            </div>
            {today && (
              <div className="summary">
                <div className="tiles">
                  <div className="tile">
                    <span>Unread</span>
                    <strong>{today.unread}</strong>
                  </div>
                  <div className="tile">
                    <span>Viewed</span>
                    <strong className="count-viewed">{today.viewed}</strong>
                  </div>
                  <div className="tile">
                    <span>Finished</span>
                    <strong className="count-done">{today.finished}</strong>
                  </div>
                </div>
                <span className="progress">
                  <span style={{ width: `${(100 * today.finished) / (briefings.length || 1)}%` }} />
                </span>
              </div>
            )}
            {briefings.length === 0 ? (
              <p className="empty">No briefings yet. They arrive at 07:00.</p>
            ) : (
              <ul>
                {order.map((b) => (
                  <BriefingRow
                    key={b.id}
                    briefing={b}
                    onOpen={() => openBriefing(b)}
                    onSwipe={(action) => void swipe(b, action)}
                  />
                ))}
              </ul>
            )}
            {native && <NotifyRow onNotify={bump} />}
          </>
        )}
      </main>
      {undo && (
        <div className="toast">
          <span>{undo.text}</span>
          <button
            type="button"
            onClick={() => {
              void change(undo.id, undo.status);
              setUndo(null);
            }}
          >
            Undo
          </button>
        </div>
      )}
      {editServer && (
        <ServerForm
          server={server}
          native={native}
          onSave={saveServer}
          {...(server ? { onClose: () => setEditServer(false) } : {})}
        />
      )}
      {confirmRefresh && (
        <div className="backdrop">
          <div className="dialog" role="dialog" aria-label="Refresh now?">
            <h2>Refresh now?</h2>
            <p>This briefs every topic now, with one paid Claude call for each.</p>
            <div className="buttons">
              <button type="button" onClick={() => setConfirmRefresh(false)}>
                No
              </button>
              <span className="grow" />
              <button type="button" className="primary" onClick={() => void refreshNow()}>
                Yes, refresh
              </button>
            </div>
          </div>
        </div>
      )}
      {popup && (
        <div className="backdrop">
          <div className="dialog" role="dialog" aria-label="New briefings">
            <h2>Good morning</h2>
            <p>
              {left.length} new briefing{left.length === 1 ? "" : "s"} for {day}.
            </p>
            <ul>
              {left.map((b) => (
                <li key={b.id}>{b.topic}</li>
              ))}
            </ul>
            <div className="buttons">
              <button type="button" onClick={closePopup}>
                Later
              </button>
              <span className="grow" />
              <button
                type="button"
                className="primary"
                onClick={() => {
                  closePopup();
                  const first = left[0];
                  if (first) openBriefing(first);
                }}
              >
                Start reading
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
