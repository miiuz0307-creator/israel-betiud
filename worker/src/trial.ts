import { sb, setting, saveSetting, log } from "./sb.js";
import { notify } from "./notify.js";

/**
 * Controlled trial: starts automatically the first time the engine is switched on, runs N days,
 * then stops the engine and sends a summary. Continuing after the trial is the owner's decision.
 */
export async function trialCheck() {
  const t = await setting<any>("trial", 0);
  const engine = await setting<any>("engine", 0);
  if (!t) return;
  if (t.status === "not_started" && engine?.enabled) {
    const now = new Date();
    const ends = new Date(now.getTime() + (t.days ?? 7) * 86400_000);
    await saveSetting("trial", { ...t, status: "running", started_at: now.toISOString(), ends_at: ends.toISOString() });
    await log("trial_started", "settings", "trial", { title: `ניסוי מבוקר של ${t.days ?? 7} ימים התחיל` });
    await notify("הניסוי המבוקר התחיל", `המנוע פועל ${t.days ?? 7} ימים, ואז ייעצר לסיכום עלויות`, "/", ["admin"]);
    return;
  }
  if (t.status === "running" && Date.now() >= new Date(t.ends_at).getTime()) {
    const days = t.days ?? 7;
    const { data: rep } = await sb.rpc("daily_report", { p_days: days });
    const rows = (rep ?? []) as any[];
    const b = await setting<any>("budget", 0);
    const rate = b?.usd_ils ?? 3.35;
    const infraMonthUsd = (b?.infra ?? []).reduce((a: number, x: any) => a + Number(x.usd_month || 0), 0);
    const ai = rows.reduce((a, r) => a + Number(r.ai_usd || 0), 0);
    const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
    const members = rows.map((r) => r.members).filter((x) => x != null);
    const summary = {
      ai_ils: +(ai * rate).toFixed(2), infra_ils: +((infraMonthUsd * days) / 30 * rate).toFixed(2),
      projected_month_ils: +(((ai / days) * 30 + infraMonthUsd) * rate).toFixed(0),
      created: sum("created"), videos: sum("videos"), approved: sum("approved"), rejected: sum("rejected"), scheduled: sum("scheduled"),
      members_start: members[0] ?? null, members_end: members[members.length - 1] ?? null,
    };
    await saveSetting("trial", { ...t, status: "done", summary });
    await saveSetting("engine", { ...engine, enabled: false });
    await log("trial_done", "settings", "trial", { title: `הניסוי הסתיים: עלות AI ₪${summary.ai_ils}, צפי חודשי ₪${summary.projected_month_ils}` });
    await notify("הניסוי המבוקר הסתיים – המנוע נעצר",
      `AI: ₪${summary.ai_ils} · צפי חודשי: ₪${summary.projected_month_ils} · נוצרו ${summary.created}, אושרו ${summary.approved}, נדחו ${summary.rejected}. להמשך יש להפעיל את המנוע מחדש.`, "/", ["admin"]);
  }
}
