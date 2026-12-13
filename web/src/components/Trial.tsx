"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";

/** Status of the controlled trial. */
export default function TrialCard() {
  const [t, setT] = useState<any>(null);
  const [rep, setRep] = useState<any[]>([]);
  const [rate, setRate] = useState(3.35);
  const [spent, setSpent] = useState<{ ai: number; infra: number; est: number } | null>(null);
  useEffect(() => {
    (async () => {
      const { data } = await sb().from("settings").select("key, value").in("key", ["trial", "budget"]);
      const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
      setT(v.trial); setRate((v.budget as any)?.usd_ils ?? 3.35);
      const { data: r } = await sb().rpc("daily_report", { p_days: (v.trial as any)?.days ?? 7 });
      setRep((r ?? []) as any[]);
      const tr: any = v.trial;
      if (tr?.started_at) {
        const [{ data: ai }, { data: inf }] = await Promise.all([
          sb().from("ai_usage").select("cost_usd").gte("created_at", tr.started_at),
          sb().from("infra_usage").select("day, usd").gte("day", tr.started_at.slice(0, 10)),
        ]);
        const b: any = v.budget;
        const aiUsd = (ai ?? []).reduce((a, x) => a + Number(x.cost_usd ?? 0), 0);
        const measured = (inf ?? []).reduce((a, x) => a + Number(x.usd), 0);
        const mdays = new Set((inf ?? []).map((x) => x.day)).size;
        const days = Math.max(0, (Date.now() - new Date(tr.started_at).getTime()) / 86400_000);
        const est = Math.max(0, days - mdays) * ((b?.infra ?? []).reduce((a: number, x: any) => a + Number(x.usd_month || 0), 0) / 30);
        setSpent({ ai: aiUsd, infra: measured, est });
      }
    })();
  }, []);
  if (!t) return null;
  const started = t.started_at ? new Date(t.started_at) : null;
  const dayN = started ? Math.min(t.days, Math.floor((Date.now() - started.getTime()) / 86400_000) + 1) : 0;
  const inTrial = started ? rep.filter((r) => new Date(r.day) >= new Date(started.toDateString())) : [];
  const ai = inTrial.reduce((a, r) => a + Number(r.ai_usd || 0), 0) * rate;
  const sum = (k: string) => inTrial.reduce((a, r) => a + Number(r[k] || 0), 0);
  return (
    <div className="card" style={{ borderTop: "3px solid var(--red)" }}>
      <h2>ניסוי מבוקר – {t.days} ימים</h2>
      {t.status === "not_started" && <p className="muted" style={{ margin: 0 }}>הניסוי יתחיל אוטומטית כשתפעיל את המנוע. תקרת הוצאות לניסוי: ₪{t.max_ils}. בסוף המנוע ייעצר ותקבל סיכום של העלויות האמיתיות.</p>}
      {t.status === "running" && (
        <>
          <div className="row" style={{ gap: 8 }}><strong>יום {dayN} מתוך {t.days}</strong><span className="small muted">מסתיים {new Date(t.ends_at).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}</span></div>
          <div className="progress" style={{ margin: "8px 0" }}><div style={{ width: `${(dayN / t.days) * 100}%` }} /></div>
          {spent && <>
            <div className="row" style={{ gap: 8, marginTop: 6 }}><strong>הוצאה בניסוי: ₪{((spent.ai + spent.infra + spent.est) * rate).toFixed(2)} מתוך ₪{t.max_ils}</strong></div>
            <div className="progress" style={{ margin: "6px 0", height: 8 }}><div style={{ width: `${Math.min(100, ((spent.ai + spent.infra + spent.est) * rate / t.max_ils) * 100)}%` }} /></div>
            <div className="small muted">AI (לפי חיוב הספקים): ₪{(spent.ai * rate).toFixed(2)} · תשתית שנמדדה: ₪{(spent.infra * rate).toFixed(2)} · הערכה לימים שעוד לא נמדדו: ₪{(spent.est * rate).toFixed(2)}</div>
          </>}
          <div className="small">AI עד כה: ₪{ai.toFixed(2)} · נוצרו {sum("created")} · אושרו {sum("approved")} · נדחו {sum("rejected")} · שובצו {sum("scheduled")}</div>
        </>
      )}
      {t.status === "done" && t.summary && (
        <div className="small">
          <strong>הניסוי הסתיים והמנוע נעצר.</strong> AI: ₪{t.summary.ai_ils} · תשתית (יחסית): ₪{t.summary.infra_ils} · <strong>צפי לחודש מלא: ₪{t.summary.projected_month_ils}</strong><br />
          נוצרו {t.summary.created} (סרטונים {t.summary.videos}) · אושרו {t.summary.approved} · נדחו {t.summary.rejected} · שובצו {t.summary.scheduled}
          {t.summary.members_start != null && <> · חברים: {t.summary.members_start} ← {t.summary.members_end}</>}
        </div>
      )}
    </div>
  );
}
