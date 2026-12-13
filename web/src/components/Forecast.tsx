"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";

export type BudgetCfg = { monthly_ils: number; usd_ils: number; active_days_per_month: number; infra: { name: string; usd_month: number; basis?: string }[] };
type Plan = { day_start: string; day_end: string; day: { messages: number; videos: number }; night: { messages: number; videos: number } };

const ils = (n: number) => `₪${n.toLocaleString("he-IL", { maximumFractionDigits: n < 10 ? 2 : 0 })}`;

export function planPerDay(p: Plan) {
  const [sh, sm] = p.day_start.split(":").map(Number), [eh, em] = p.day_end.split(":").map(Number);
  let dayH = ((eh * 60 + em) - (sh * 60 + sm)) / 60; if (dayH < 0) dayH += 24;
  const nightH = 24 - dayH;
  return { messages: Math.round(dayH * p.day.messages + nightH * p.night.messages), videos: Math.round(dayH * p.day.videos + nightH * p.night.videos), dayH, nightH };
}

export function useForecast() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    (async () => {
      const monthStart = new Date(); monthStart.setDate(1);
      const [{ data: st }, { data: sum }, { data: sp }, { data: inf }] = await Promise.all([
        sb().from("settings").select("key, value").in("key", ["budget", "publishing"]),
        sb().rpc("cost_summary"),
        sb().rpc("ai_spend"),
        sb().from("infra_usage").select("day, provider, service, usd").gte("day", monthStart.toISOString().slice(0, 10)),
      ]);
      const v = Object.fromEntries((st ?? []).map((r) => [r.key, r.value]));
      const b = v.budget as BudgetCfg, plan = v.publishing as Plan;
      if (!b || !plan || !sum) return;
      const spendRow = Array.isArray(sp) ? sp[0] : sp;
      const rate = b.usd_ils;
      const estInfra = b.infra.reduce((a, x) => a + Number(x.usd_month || 0), 0);
      const mdays = new Set((inf ?? []).map((x) => x.day)).size;
      const measuredMtd = (inf ?? []).reduce((a, x) => a + Number(x.usd), 0);
      const infraUsd = mdays >= 2 ? (measuredMtd / mdays) * sum.days_in_month : estInfra;
      const totalUsd = b.monthly_ils / rate;
      const aiMonthly = Math.max(0, totalUsd - infraUsd);
      const mtd = Number(spendRow?.month_usd ?? 0), today = Number(spendRow?.today_usd ?? 0);
      const daysLeft = sum.days_in_month - sum.day_of_month;
      const aiProj = mtd + (Number(sum.ai_last7_usd ?? 0) / 7) * daysLeft;
      const activeRemaining = Math.max(1, (daysLeft + 1) * (b.active_days_per_month / sum.days_in_month));
      const dailyCap = Math.max(0, Math.min(aiMonthly - (mtd - today), Math.max(aiMonthly * 0.02, (aiMonthly - (mtd - today)) / activeRemaining)));
      const perDay = planPerDay(plan);
      const target = { messages: perDay.messages * b.active_days_per_month, videos: perDay.videos * b.active_days_per_month };
      const items = sum.items_by_format ?? {}, ai = sum.ai_by_pipeline ?? {};
      const nMsg = Number(items.message ?? 0), nVid = Number(items.video ?? 0);
      const shared = Number(ai.shared ?? 0) + Number(ai.discovery ?? 0);
      const share = (n: number) => (nMsg + nVid ? (shared * n) / (nMsg + nVid) : 0);
      const infraPerItem = infraUsd / Math.max(1, target.messages + target.videos);
      setD({
        b, rate, infraUsd, totalUsd, aiMonthly, mtd, today, aiProj, dailyCap, perDay, target, nMsg, nVid,
        perMsg: nMsg ? (Number(ai.text ?? 0) + share(nMsg)) / nMsg : null,
        perVid: nVid ? (Number(ai.video ?? 0) + share(nVid)) / nVid : null,
        infraPerItem, forecastUsd: aiProj + infraUsd, infraMeasured: mdays >= 2, measuredMtd, mdays,
      });
    })();
  }, []);
  return d;
}

export default function ForecastCard({ compact = false }: { compact?: boolean }) {
  const d = useForecast();
  if (!d) return <div className="card">טוען תחזית…</div>;
  const f = (u: number) => ils(u * d.rate);
  const pct = Math.min(100, (d.forecastUsd / d.totalUsd) * 100);
  return (
    <div className="card">
      <h2>תחזית הוצאות לחודש</h2>
      <div className="row" style={{ alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: 32, fontWeight: 800 }}>{f(d.forecastUsd)}</span>
        <span className="muted">מתוך תקציב {ils(d.b.monthly_ils)}</span>
      </div>
      <div className="progress" style={{ margin: "8px 0 14px", height: 10 }}><div style={{ width: `${pct}%` }} /></div>
      <table><tbody>
        {d.infraMeasured
          ? <tr><td>תשתית – נמדדה בפועל ({d.mdays} ימים, צפי לחודש)</td><td className="ltr" style={{ textAlign: "left" }}>{f(d.infraUsd)}</td></tr>
          : d.b.infra.map((x: any) => <tr key={x.name}><td>{x.name} <span className="small muted">(הערכה)</span></td><td className="ltr" style={{ textAlign: "left" }}>{f(Number(x.usd_month))}</td></tr>)}
        <tr><td>בינה מלאכותית – לפי השימוש שהספקים דיווחו (צפי לפי 7 הימים האחרונים)</td><td className="ltr" style={{ textAlign: "left" }}>{f(d.aiProj)}</td></tr>
        <tr><td style={{ fontWeight: 700 }}>סה"כ צפוי</td><td className="ltr" style={{ textAlign: "left", fontWeight: 700 }}>{f(d.forecastUsd)}</td></tr>
      </tbody></table>
      <div className="grid g4" style={{ marginTop: 14 }}>
        <div className="stat"><div className="label">עלות ממוצעת להודעה</div><div className="value" style={{ fontSize: 22 }}>{d.perMsg == null ? "אין נתונים" : f(d.perMsg)}</div><div className="small muted">AI בפועל · {d.nMsg} החודש</div></div>
        <div className="stat"><div className="label">עלות ממוצעת לסרטון</div><div className="value" style={{ fontSize: 22 }}>{d.perVid == null ? "אין נתונים" : f(d.perVid)}</div><div className="small muted">AI בפועל · {d.nVid} החודש</div></div>
        <div className="stat"><div className="label">חלק התשתית לכל פריט</div><div className="value" style={{ fontSize: 22 }}>{f(d.infraPerItem)}</div><div className="small muted">בקצב היעד</div></div>
        <div className="stat"><div className="label">AI היום / תקרה יומית</div><div className="value" style={{ fontSize: 22 }}>{f(d.today)} / {f(d.dailyCap)}</div><div className="small muted">התקרה מחושבת מחדש כל יום</div></div>
      </div>
      {!compact && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          יעד: {d.perDay.messages} הודעות ו-{d.perDay.videos} סרטונים ביום ({d.target.messages.toLocaleString()} הודעות ו-{d.target.videos.toLocaleString()} סרטונים בחודש, 24/6).
          עלויות התשתית הן הערכה לפי מחירוני הספקים ומדידת השימוש. עלויות ה-AI נמדדות בכל קריאה. החלק של ה-AI בתקציב הוא {f(d.aiMonthly)}, וזה מה שנשאר אחרי התשתית.
        </p>
      )}
    </div>
  );
}
