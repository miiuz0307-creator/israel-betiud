import { HebrewCalendar, Location } from "@hebcal/core";
import { setting } from "./sb.js";

type Hours = { mode: "24/6" | "24/7"; city: string; candle_minutes_before: number; havdalah_minutes_after: number; shabbat_block: boolean };

let cached: { at: number; windows: [number, number][]; key: string } | null = null;

async function windows(h: Hours) {
  const key = JSON.stringify(h);
  if (cached && cached.key === key && Date.now() - cached.at < 6 * 3600_000) return cached.windows;
  const loc = Location.lookup(h.city) ?? Location.lookup("Jerusalem")!;
  const start = new Date(Date.now() - 4 * 86400_000), end = new Date(Date.now() + 10 * 86400_000);
  const ev = HebrewCalendar.calendar({
    start, end, location: loc, il: true, candlelighting: true,
    candleLightingMins: h.candle_minutes_before ?? 40, havdalahMins: h.havdalah_minutes_after ?? 42,
  });
  const marks = ev
    .filter((e: any) => e.eventTime && /Candle lighting|Havdalah/.test(e.getDesc()))
    .map((e: any) => ({ t: (e.eventTime as Date).getTime(), open: e.getDesc().startsWith("Candle") }))
    .sort((a, b) => a.t - b.t);
  const w: [number, number][] = [];
  let openAt: number | null = null;
  for (const m of marks) {
    if (m.open && openAt === null) openAt = m.t;
    else if (!m.open && openAt !== null) { w.push([openAt, m.t]); openAt = null; }
  }
  cached = { at: Date.now(), windows: w, key };
  return w;
}

/** True during Shabbat / Yom Tov (from candle lighting until havdalah) when the system runs 24/6. */
export async function restNow(): Promise<{ rest: boolean; until?: Date }> {
  const h = await setting<Hours>("activity_hours", 60_000);
  if (!h || h.mode === "24/7") return { rest: false };
  const now = Date.now();
  for (const [a, b] of await windows(h)) if (now >= a && now < b) return { rest: true, until: new Date(b) };
  return { rest: false };
}

/** Rest windows ([start,end] ms) around now, empty when running 24/7. */
export async function restWindows(): Promise<[number, number][]> {
  const h = await setting<Hours>("activity_hours", 60_000);
  if (!h || h.mode === "24/7") return [];
  return windows(h);
}
