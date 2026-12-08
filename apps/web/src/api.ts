// The `skimmer serve` API: days with their counts and spend, a day's
// briefings, setting a briefing's read state, and briefing every topic now.

/** How far the reader got through a briefing. */
export type Status = "unread" | "viewed" | "finished";

/** One day with briefings: counts per state, and what they cost to write. */
export interface Day {
  day: string;
  unread: number;
  viewed: number;
  finished: number;
  input_tokens: number;
  output_tokens: number;
  /** USD, `null` when the model had no known price. */
  cost_usd: number | null;
}

/** One highlight, citing the entries it came from. */
export interface Highlight {
  headline: string;
  detail: string;
  entry_ids: number[];
}

/** One entry Claude read. */
export interface Source {
  id: number;
  title: string;
  feed: string;
  url: string;
}

/** One topic's briefing for one day. */
export interface Briefing {
  id: number;
  topic: string;
  day: string;
  question: string;
  since: string;
  scanned: number;
  /** What happened, in one or two sentences; empty for briefings written before titles. */
  title: string;
  /** A short line under the title; empty for briefings written before titles. */
  summary: string;
  digest: string;
  highlights: Highlight[];
  sources: Source[];
  model: string;
  status: Status;
  updated_at: string;
}

/** The line that says what happened: the title, else the first headline, else the question. */
export function titleOf(briefing: Briefing): string {
  return briefing.title || (briefing.highlights[0]?.headline ?? briefing.question);
}

/** Where the server's URL is kept on this device. */
const SERVER_KEY = "skimmer.server";

/** In the Tauri app, whose page `skimmer serve` doesn't serve: the URL is required there. */
export function isNative(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/** The server's URL; empty means the site this page came from. */
export function serverUrl(): string {
  try {
    return localStorage.getItem(SERVER_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Saves the server's URL; empty goes back to the site this page came from. */
export function setServerUrl(url: string): void {
  try {
    if (url) localStorage.setItem(SERVER_KEY, url);
    else localStorage.removeItem(SERVER_KEY);
  } catch {
    // Private window: the URL lasts until the page closes.
  }
}

/** What API paths are relative to: the saved server, else this site. */
function base(): string {
  const server = serverUrl().replace(/\/+$/, "");
  return server ? `${server}/` : import.meta.env.BASE_URL;
}

/** Fetches `path` as JSON, throwing on a non-2xx answer. */
async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base()}${path}`, init);
  if (!response.ok) {
    throw new Error(`${init?.method ?? "GET"} ${path}: ${response.status}`);
  }
  return (await response.json()) as T;
}

/** Every day with briefings, newest first. */
export function getDays(): Promise<Day[]> {
  return json<Day[]>("api/days");
}

/** The briefings of `day` (`YYYY-MM-DD`). */
export function getDay(day: string): Promise<Briefing[]> {
  return json<Briefing[]>(`api/days/${day}`);
}

/** Sets a briefing's read state; answers the briefing as saved. */
export function setStatus(id: number, status: Status): Promise<Briefing> {
  return json<Briefing>(`api/briefings/${id}/status`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

/** Whether a run is going, and how the last one started from the app ended. */
export interface Refresh {
  running: boolean;
  finished_at: string | null;
  error: string | null;
}

/** Whether a run is going: one started from the app, or the daily one. */
export function getRefresh(): Promise<Refresh> {
  return json<Refresh>("api/refresh");
}

/** Briefs every topic now, in the background. Fails with 409 while a run is going. */
export function startRefresh(): Promise<Refresh> {
  return json<Refresh>("api/refresh", { method: "POST" });
}

/** Briefings not finished yet, across `days`: the number on the app icon. */
export function unreadCount(days: readonly Day[]): number {
  return days.reduce((sum, d) => sum + d.unread + d.viewed, 0);
}

/** `$0.0123`, or `—` when the price is unknown. */
export function formatCost(cost: number | null): string {
  return cost === null ? "—" : `$${cost.toFixed(4)}`;
}

/** `12.3k` for counts from a thousand up. */
export function formatTokens(tokens: number): string {
  return tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`;
}
