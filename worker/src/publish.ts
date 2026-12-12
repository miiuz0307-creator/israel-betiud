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
  const plan = await setting<Plan>("publishing", 60_000);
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

const PRIORITY: Record<string, number> = { breaking: 0, then_and_now: 1, promised_vs_done: 1, true_or_fake: 1, field_footage: 2, national_memory: 3, edition_vs_edition: 3, daily_summary: 4, archive: 5 };

/** Put approved items into the next free slots. Sending itself happens through the distribution channel once it is connected. */
export async function fillSlots() {
  const free = await slots(6);
  const { data: taken } = await sb.from("content_items").select("slot_at, format").not("slot_at", "is", null).gte("slot_at", new Date().toISOString());
  const used = new Set((taken ?? []).map((x) => `${x.format}|${new Date(x.slot_at!).toISOString().slice(0, 16)}`));
  const open = free.filter((s) => !used.has(`${s.format}|${s.at.toISOString().slice(0, 16)}`));
  const { data: ready } = await sb.from("content_items").select("id, format, section, approved_at, created_at, title").eq("status", "approved").is("slot_at", null).limit(200);
  const queue = (ready ?? []).sort((a, b) => (PRIORITY[a.section] ?? 9) - (PRIORITY[b.section] ?? 9) || new Date(a.approved_at ?? a.created_at).getTime() - new Date(b.approved_at ?? b.created_at).getTime());
  let n = 0;
  for (const s of open) {
    const i = queue.findIndex((c) => c.format === s.format);
    if (i < 0) continue;
    const [c] = queue.splice(i, 1);
    const { error } = await sb.from("content_items").update({ slot_at: s.at.toISOString(), status: "scheduled", scheduled_at: s.at.toISOString() }).eq("id", c.id);
    if (!error) n++;
  }
  if (n) await log("slots_filled", "content_items", null, { title: `${n} פריטים שובצו ללוח הפרסום` });
  return n;
}
