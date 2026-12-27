/**
 * Focus time: while an event called "Focus time" (in any of Post's languages) is on, mail notifications pause, and
 * come back when it ends. Post only turns back on what it turned off itself.
 */
import { api } from "@/lib/api";
import { main } from "@/wailsjs/go/models";

const NAMES = ["focus time", "专注时间", "čas na soustředění", "время фокусировки"];
const FLAG = "post.focusPaused";

export function startFocusWatch(): () => void {
  let stopped = false;
  async function check() {
    if (stopped) return;
    try {
      const now = new Date();
      const list = (await api.listEvents(new Date(now.getTime() - 60_000).toISOString(), new Date(now.getTime() + 60_000).toISOString())) ?? [];
      const on = list.some((e) => !e.allDay && NAMES.includes((e.title ?? "").trim().toLowerCase())
        && new Date(e.start).getTime() <= now.getTime() && new Date(e.end).getTime() > now.getTime());
      const paused = window.localStorage.getItem(FLAG) === "1";
      const settings = await api.getSettings();
      if (!settings) return;
      if (on && !paused && settings.notifyMail) {
        await api.saveSettings(main.AppSettings.createFrom({ ...settings, notifyMail: false }));
        window.localStorage.setItem(FLAG, "1");
      } else if (!on && paused) {
        await api.saveSettings(main.AppSettings.createFrom({ ...settings, notifyMail: true }));
        window.localStorage.removeItem(FLAG);
      }
    } catch { /* try again next minute */ }
  }
  void check();
  const timer = setInterval(check, 60_000);
  return () => { stopped = true; clearInterval(timer); };
}
