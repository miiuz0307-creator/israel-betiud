"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";

/** Status of the controlled trial. */
export default function TrialCard() {
  const [t, setT] = useState<any>(null);
  const [rep, setRep] = useState<any[]>([]);
  const [rate, setRate] = useState(3.35);
  useEffect(() => {
    (async () => {
      const { data } = await sb().from("settings").select("key, value").in("key", ["trial", "budget"]);
      const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
      setT(v.trial); setRate((v.budget as any)?.usd_ils ?? 3.35);
      const { data: r } = await sb().rpc("daily_report", { p_days: (v.trial as any)?.days ?? 7 });
      setRep((r ?? []) as any[]);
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
      {t.status === "not_started" && <p className="muted" style={{ margin: 0 }}>הניסוי יתחיל אוטומטית כשתפעיל את המנוע. בסופו המנוע ייעצר ותקבל סיכום של העלויות האמיתיות.</p>}
      {t.status === "running" && (
        <>
          <div className="row" style={{ gap: 8 }}><strong>יום {dayN} מתוך {t.days}</strong><span className="small muted">מסתיים {new Date(t.ends_at).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}</span></div>
          <div className="progress" style={{ margin: "8px 0" }}><div style={{ width: `${(dayN / t.days) * 100}%` }} /></div>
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
