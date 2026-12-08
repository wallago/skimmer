import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { Briefing, Day } from "./api";

const DAY: Day = {
  day: "2026-11-23",
  unread: 1,
  viewed: 0,
  finished: 0,
  input_tokens: 1500,
  output_tokens: 300,
  cost_usd: 0.0003,
};

const BRIEFING: Briefing = {
  id: 1,
  topic: "rust",
  day: "2026-11-23",
  question: "What's new?",
  since: "2026-11-22T06:00:00Z",
  scanned: 1,
  title: "Rust 2.0 is out, sort of.",
  summary: "A rumour, denied the same day.",
  digest: "A quiet day.",
  highlights: [{ headline: "Rust 2.0", detail: "Not really.", entry_ids: [42] }],
  sources: [{ id: 42, title: "T", feed: "This Week in Rust", url: "https://example.com/42" }],
  model: "claude-haiku-5-5",
  status: "unread",
  updated_at: "2026-11-23T06:00:00Z",
};

/** Answers the API from the fixtures above; records status changes. */
let puts: string[] = [];

beforeEach(() => {
  puts = [];
  try {
    localStorage.clear();
  } catch {
    // No storage in this environment.
  }
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      puts.push(`${url} ${init.body}`);
      const { status } = JSON.parse(String(init.body)) as { status: Briefing["status"] };
      return new Response(JSON.stringify({ ...BRIEFING, status }));
    }
    if (url.endsWith("api/days")) return new Response(JSON.stringify([DAY]));
    return new Response(JSON.stringify([BRIEFING]));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("shows the morning popup, then the day's briefings", async () => {
  render(<App />);
  expect(await screen.findByRole("dialog", { name: "New briefings" })).toBeTruthy();
  fireEvent.click(screen.getByText("Later"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByText("Rust 2.0 is out, sort of.")).toBeTruthy();
});

test("each card says what happened, with a short line under it", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  expect(await screen.findByText("Rust 2.0 is out, sort of.")).toBeTruthy();
  expect(screen.getByText("A rumour, denied the same day.")).toBeTruthy();
  expect(screen.queryByText("A quiet day.")).toBeNull();
});

test("a briefing from before titles shows its first headline and digest", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("api/days")) return new Response(JSON.stringify([DAY]));
    return new Response(JSON.stringify([{ ...BRIEFING, title: "", summary: "" }]));
  });
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  expect(await screen.findByText("Rust 2.0")).toBeTruthy();
  expect(screen.getByText("A quiet day.")).toBeTruthy();
});

test("opening a briefing marks it viewed and shows its highlights", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  const card = (await screen.findByText("Rust 2.0 is out, sort of.")).closest(".card");
  if (!card) throw new Error("no card");
  fireEvent.pointerDown(card, { clientX: 10, clientY: 10 });
  fireEvent.pointerUp(card, { clientX: 10, clientY: 10 });
  expect(await screen.findByText("Not really.")).toBeTruthy();
  expect(puts).toEqual(['/api/briefings/1/status {"status":"viewed"}']);
});

test("the reader leads with the card's title and short line, not the question", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(await screen.findByRole("button", { name: /Rust 2\.0/ }));
  const heading = await screen.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBe("Rust 2.0 is out, sort of.");
  expect(screen.getByText("A rumour, denied the same day.")).toBeTruthy();
  expect(screen.queryByText("What's new?")).toBeNull();
});

test("an empty briefing opens without an empty box or highlights heading", async () => {
  const empty = { ...BRIEFING, title: "", summary: "", digest: "", highlights: [] };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return new Response(JSON.stringify({ ...empty, status: "viewed" }));
    if (url.endsWith("api/days")) return new Response(JSON.stringify([DAY]));
    return new Response(JSON.stringify([empty]));
  });
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(await screen.findByRole("button", { name: /What's new\?/ }));
  const heading = await screen.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBe("What's new?");
  expect(screen.queryByRole("heading", { name: "Highlights" })).toBeNull();
  expect(document.querySelector(".digest")).toBeNull();
});

test("a failed fetch's error goes away once a sync works again", async () => {
  let offline = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (offline) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(url.endsWith("api/days") ? [DAY] : [BRIEFING]));
  });
  render(<App />);
  expect(await screen.findByText("TypeError: Failed to fetch")).toBeTruthy();
  offline = false;
  fireEvent(window, new Event("online"));
  expect(await screen.findByRole("dialog", { name: "New briefings" })).toBeTruthy();
  expect(screen.queryByText("TypeError: Failed to fetch")).toBeNull();
});

test("swiping right marks it read, with an undo", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  const card = (await screen.findByText("Rust 2.0 is out, sort of.")).closest(".card");
  if (!card) throw new Error("no card");
  fireEvent.pointerDown(card, { clientX: 10, clientY: 10 });
  fireEvent.pointerUp(card, { clientX: 200, clientY: 12 });
  expect(await screen.findByText("Marked as read")).toBeTruthy();
  expect(puts).toEqual(['/api/briefings/1/status {"status":"finished"}']);
});

test("swiping right in the reader goes back to the list", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(await screen.findByRole("button", { name: /Rust 2\.0/ }));
  const article = await screen.findByRole("article");
  // A short drag snaps back: still reading.
  fireEvent.pointerDown(article, { clientX: 10, clientY: 10 });
  fireEvent.pointerMove(article, { clientX: 40, clientY: 12 });
  fireEvent.pointerUp(article, { clientX: 40, clientY: 12 });
  expect(screen.getByRole("article")).toBeTruthy();
  // A long one slides it away, then shows the list.
  fireEvent.pointerDown(article, { clientX: 10, clientY: 10 });
  fireEvent.pointerMove(article, { clientX: 200, clientY: 12 });
  fireEvent.pointerUp(article, { clientX: 200, clientY: 12 });
  expect(await screen.findByText("Today")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
});

test("the usage page lists tokens and cost per day", async () => {
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(screen.getByText("Usage"));
  expect(screen.getByText("1.5k")).toBeTruthy();
  expect(screen.getAllByText("$0.0003").length).toBeGreaterThan(0);
});

test("a new morning arriving while the app is open shows the popup", async () => {
  // The first load: yesterday, already read, so no popup.
  const read: Day = { ...DAY, unread: 0, finished: 1 };
  let days = [read];
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("api/days")
      ? new Response(JSON.stringify(days))
      : new Response(JSON.stringify([{ ...BRIEFING, status: "finished" }])),
  );
  render(<App />);
  expect(await screen.findByText("Rust 2.0 is out, sort of.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  // 07:00: a new day lands, and the app is brought back on screen.
  days = [{ ...DAY, day: "2026-11-24" }, read];
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByRole("dialog", { name: "New briefings" })).toBeTruthy();
});

test("refresh briefs every topic now, then fetches what it wrote", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let running = false;
  const posts: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("api/refresh")) {
      if (init?.method === "POST") {
        posts.push(url);
        running = true;
      }
      return new Response(JSON.stringify({ running, finished_at: null, error: null }));
    }
    if (url.endsWith("api/days")) return new Response(JSON.stringify([DAY]));
    return new Response(JSON.stringify([BRIEFING]));
  });
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  fireEvent.click(await screen.findByRole("button", { name: "Yes, refresh" }));
  const busy = await screen.findByRole("button", { name: "Refreshing…" });
  expect((busy as HTMLButtonElement).disabled).toBe(true);
  expect(posts).toEqual(["/api/refresh"]);
  // The run ends: the next poll sees it and the button comes back.
  running = false;
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(await screen.findByRole("button", { name: "Refresh" })).toBeTruthy();
  vi.useRealTimers();
});

test("refresh asks first, and No starts nothing", async () => {
  const posts: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("api/refresh")) {
      if (init?.method === "POST") posts.push(url);
      return new Response(JSON.stringify({ running: false, finished_at: null, error: null }));
    }
    if (url.endsWith("api/days")) return new Response(JSON.stringify([DAY]));
    return new Response(JSON.stringify([BRIEFING]));
  });
  render(<App />);
  fireEvent.click(await screen.findByText("Later"));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("dialog", { name: "Refresh now?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "No" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  expect(posts).toEqual([]);
});

test("the Tauri app asks where the server is before fetching", async () => {
  const fetched: string[] = [];
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("fetch", async (url: string) => {
    fetched.push(url);
    return new Response(JSON.stringify(url.endsWith("api/days") ? [DAY] : [BRIEFING]));
  });
  render(<App />);
  expect(screen.getByRole("dialog", { name: "Server" })).toBeTruthy();
  expect(fetched).toEqual([]);

  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "https://skimmer.example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("dialog", { name: "New briefings" })).toBeTruthy();
  expect(fetched).toContain("https://skimmer.example.com/api/days");
});
