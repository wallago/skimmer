// The number on the app's icon, on Android: its launcher counts an app's
// notifications, so each unread briefing gets one quiet notification, removed
// once it's opened or read, as wallago/todo does for its due todos. Only in
// the Tauri app, where tauri-plugin-notification posts them; a browser gets
// none.

import { type Briefing, titleOf } from "./api";

/** What this needs of the plugin's API, `window.__TAURI__.notification`. */
export interface Notifier {
  isPermissionGranted(): Promise<boolean>;
  sendNotification(options: { id: number; title: string; body: string; silent: boolean }): void;
  removeActive(notifications: { id: number }[]): Promise<void>;
}

/** The plugin's API in the Tauri app (`withGlobalTauri`), else nothing. */
export function notifier(): Notifier | undefined {
  const tauri = (window as { __TAURI__?: { notification?: Notifier } }).__TAURI__;
  return tauri?.notification;
}

/** What was posted, by notification id (the briefing's): `title\nbody`. */
export type Shown = Record<string, string>;

/**
 * Posts a notification per unread briefing whose text changed since `shown`,
 * and removes those no longer unread. Returns what is shown now. Does nothing
 * without the plugin or permission. Never throws.
 */
export async function showUnread(
  briefings: readonly Briefing[],
  shown: Shown,
  api: Notifier | undefined = notifier(),
): Promise<Shown> {
  if (!api) return shown;
  try {
    if (!(await api.isPermissionGranted())) return shown;
    const now: Shown = {};
    for (const briefing of briefings) {
      if (briefing.status !== "unread") continue;
      const { id, topic: title } = briefing;
      const body = titleOf(briefing);
      now[id] = `${title}\n${body}`;
      if (shown[id] !== now[id]) api.sendNotification({ id, title, body, silent: true });
    }
    const gone = Object.keys(shown).filter((id) => !(id in now));
    if (gone.length > 0) await api.removeActive(gone.map((id) => ({ id: Number(id) })));
    return now;
  } catch {
    // Notifications turned off: the icon shows no count.
    return shown;
  }
}

/** Where `Shown` is kept between runs. */
const KEY = "skimmer.notified";

/** The last update, so two never interleave. */
let last: Promise<void> = Promise.resolve();

/** Brings the notifications in line with `newest`, the newest day's briefings. */
export function updateUnread(newest: readonly Briefing[]): Promise<void> {
  const api = notifier();
  if (!api) return last;
  last = last.then(async () => {
    let shown: Shown = {};
    try {
      shown = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Shown;
    } catch {
      // Unreadable: post them all again.
    }
    const now = await showUnread(newest, shown, api);
    try {
      localStorage.setItem(KEY, JSON.stringify(now));
    } catch {
      // Not saved: the next update posts them again.
    }
  });
  return last;
}
