import { expect, test, vi } from "vitest";
import type { Briefing, Status } from "./api";
import { type Notifier, showUnread } from "./notify";

function briefing(id: number, status: Status = "unread", topic = "rust"): Briefing {
  return {
    id,
    topic,
    day: "2026-11-25",
    question: "What's new?",
    since: "2026-11-24T06:00:00Z",
    scanned: 3,
    title: "",
    summary: "",
    digest: "A quiet day.",
    highlights: [{ headline: `Headline ${id}`, detail: "", entry_ids: [] }],
    sources: [],
    model: "claude-haiku-5-5",
    status,
    updated_at: "2026-11-25T06:00:00Z",
  };
}

/** A fake plugin API, allowed to notify unless `granted` is false. */
function api(granted = true) {
  return {
    isPermissionGranted: vi.fn(async () => granted),
    sendNotification: vi.fn(),
    removeActive: vi.fn(async () => {}),
  } satisfies Notifier;
}

test("posts one quiet notification per unread briefing", async () => {
  const fake = api();
  const shown = await showUnread(
    [briefing(1), briefing(2, "unread", "dofus"), briefing(3, "viewed")],
    {},
    fake,
  );
  expect(Object.keys(shown).sort()).toEqual(["1", "2"]);
  expect(fake.sendNotification).toHaveBeenCalledWith({
    id: 2,
    title: "dofus",
    body: "Headline 2",
    silent: true,
  });
  expect(fake.sendNotification).toHaveBeenCalledTimes(2);
});

test("says what happened when the briefing has a title", async () => {
  const fake = api();
  await showUnread([{ ...briefing(1), title: "Rust 2.0 shipped." }], {}, fake);
  expect(fake.sendNotification).toHaveBeenCalledWith(
    expect.objectContaining({ body: "Rust 2.0 shipped." }),
  );
});

test("removes the notification of a read briefing, and leaves an unchanged one be", async () => {
  const fake = api();
  const before = { 1: "rust\nHeadline 1", 2: "rust\nHeadline 2" };
  const shown = await showUnread([briefing(1), briefing(2, "finished")], before, fake);
  expect(shown).toEqual({ 1: "rust\nHeadline 1" });
  expect(fake.removeActive).toHaveBeenCalledWith([{ id: 2 }]);
  // Unchanged: not posted again, so it doesn't move or buzz.
  expect(fake.sendNotification).not.toHaveBeenCalled();
});

test("does nothing without the plugin or permission", async () => {
  await expect(showUnread([briefing(1)], {}, undefined)).resolves.toEqual({});
  const denied = api(false);
  await expect(showUnread([briefing(1)], {}, denied)).resolves.toEqual({});
  expect(denied.sendNotification).not.toHaveBeenCalled();
});
