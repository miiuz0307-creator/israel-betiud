import { sb, setting, log } from "./sb.js";
import { restWindows } from "./shabbat.js";

type Plan = { day_start: string; day_end: string; day: { messages: number; videos: number }; night: { messages: number; videos: number } };

const ilParts = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return { h: +p.find((x) => x.type === "hour")!.value, m: +p.find((x) => x.type === "minute")!.value };
};
const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

/** Publishing slots for the next `hours`: day hours get day quotas, night hours night quotas; none during Shabbat/Yom Tov. */
export async function slots(hours = 6) {
  const base = await setting<Plan>("publishing", 60_000);
  const trial = await setting<any>("trial", 60_000);
  const tp = await setting<any>("trial_publishing", 60_000);
  const plan: Plan = trial?.status === "running" && tp ? { ...base, day: tp.day, night: tp.night } : base;
  const rest = await restWindows();
  const out: { at: Date; format: "message" | "video" }[] = [];
  const start = new Date(); start.setMinutes(0, 0, 0);
  for (let h = 0; h <= hours; h++) {
    const hourStart = new Date(start.getTime() + h * 3600_000);
    const { h: ih } = ilParts(hourStart);
    const mins = ih * 60;
    const ds = toMin(plan.day_start), de = toMin(plan.day_end);
    const isDay = ds <= de ? mins >= ds && mins < de : mins >= ds || mins < de;
    const q = isDay ? plan.day : plan.night;
    const add = (n: number, format: "message" | "video", offset: number) => {
      for (let i = 0; i < n; i++) {
        const at = new Date(hourStart.getTime() + ((i * 60) / n + offset) * 60_000);
        if (at.getTime() < Date.now() + 2 * 60_000) continue;
        if (rest.some(([a, b]) => at.getTime() >= a && at.getTime() < b)) continue;
        out.push({ at, format });
      }
    };
    add(q.messages, "message", 0);
    add(q.videos, "video", 7);
  }
  return out;
}

type Mix = { targets: Record<string, number>; max_share: Record<string, number>; max_in_a_row: number };

/**
 * Put approved items into free slots following the content mix. A slot with no suitable approved item stays empty:
 * nothing is published just to fill a quota. Sending happens through the distribution channel once it is connected.
 */
export async function fillSlots() {
  const mix = await setting<Mix>("content_mix", 60_000);
  const free = await slots(6);
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const { data: taken } = await sb.from("content_items").select("slot_at, format, category").eq("brand", "israel_betiud").not("slot_at", "is", null).gte("slot_at", dayStart.toISOString()).order("slot_at");
  const used = new Set((taken ?? []).map((x) => `${x.format}|${new Date(x.slot_at!).toISOString().slice(0, 16)}`));
  const open = free.filter((s) => !used.has(`${s.format}|${s.at.toISOString().slice(0, 16)}`));
  const { data: ready } = await sb.from("content_items").select("id, format, category, approved_at, created_at, title").eq("status", "approved").eq("brand", "israel_betiud").is("slot_at", null).limit(300);
  const queue = (ready ?? []).sort((a, b) => new Date(a.approved_at ?? a.created_at).getTime() - new Date(b.approved_at ?? b.created_at).getTime());
  const counts: Record<string, number> = {};
  const seq: string[] = [];
  for (const t of taken ?? []) { const c = t.category ?? "news"; counts[c] = (counts[c] ?? 0) + 1; seq.push(c); }
  let n = 0;
  for (const s of open.sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0) + 1;
    const last = seq.slice(-(mix.max_in_a_row ?? 2));
    const candidates = queue.filter((c) => c.format === s.format).filter((c) => {
      const cat = c.category ?? "news";
      const cap = mix.max_share?.[cat];
      if (cap != null && ((counts[cat] ?? 0) + 1) / total * 100 > cap && total > 4) return false;
      if (last.length >= (mix.max_in_a_row ?? 2) && last.every((x) => x === cat)) return false;
      return true;
    });
    if (!candidates.length) continue; // stays empty – quality over quantity
    // the category furthest below its target share goes first
    const deficit = (cat: string) => (mix.targets?.[cat] ?? 0) / 100 - (counts[cat] ?? 0) / total;
    candidates.sort((a, b) => deficit(b.category ?? "news") - deficit(a.category ?? "news"));
    const c = candidates[0];
    queue.splice(queue.indexOf(c), 1);
    const { error } = await sb.from("content_items").update({ slot_at: s.at.toISOString(), status: "scheduled", scheduled_at: s.at.toISOString() }).eq("id", c.id);
    if (error) continue;
    const cat = c.category ?? "news"; counts[cat] = (counts[cat] ?? 0) + 1; seq.push(cat); n++;
  }
  if (n) await log("slots_filled", "content_items", null, { title: `${n} פריטים שובצו ללוח הפרסום לפי תמהיל התוכן` });
  return n;
}
