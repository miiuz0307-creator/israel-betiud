"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { planPerDay } from "./Forecast";

/** Today's publishing plan: target vs. items approved and scheduled. */
export default function PublishPlan() {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    (async () => {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const end = new Date(start.getTime() + 86400_000);
      const [{ data: p }, { data: sched }, { count: pendM }, { count: pendV }, { data: next }] = await Promise.all([
        sb().from("settings").select("value").eq("key", "publishing").single(),
        sb().from("content_items").select("format").eq("brand", "israel_betiud").gte("slot_at", start.toISOString()).lt("slot_at", end.toISOString()),
        sb().from("content_items").select("*", { count: "exact", head: true }).eq("brand", "israel_betiud").eq("status", "pending_review").eq("format", "message"),
        sb().from("content_items").select("*", { count: "exact", head: true }).eq("brand", "israel_betiud").eq("status", "pending_review").eq("format", "video"),
        sb().from("content_items").select("title, format, slot_at").eq("brand", "israel_betiud").gte("slot_at", new Date().toISOString()).order("slot_at").limit(6),
      ]);
      const per = planPerDay(p!.value as any);
      setD({ per, m: (sched ?? []).filter((x) => x.format === "message").length, v: (sched ?? []).filter((x) => x.format === "video").length, pendM, pendV, next: next ?? [] });
    })();
  }, []);
  if (!d) return <div className="card">טוען…</div>;
  const bar = (n: number, t: number) => <div className="progress" style={{ height: 8, marginTop: 4 }}><div style={{ width: `${Math.min(100, (n / Math.max(1, t)) * 100)}%` }} /></div>;
  return (
    <div className="card">
      <h2>לוח פרסום – היום</h2>
      <div className="grid g2" style={{ gap: 12 }}>
        <div><div className="small muted">הודעות משובצות</div><strong>{d.m} / {d.per.messages}</strong>{bar(d.m, d.per.messages)}<div className="small muted">ממתינות לאישור: {d.pendM ?? 0}</div></div>
        <div><div className="small muted">סרטונים משובצים</div><strong>{d.v} / {d.per.videos}</strong>{bar(d.v, d.per.videos)}<div className="small muted">ממתינים לאישור: {d.pendV ?? 0}</div></div>
      </div>
      <h2 style={{ marginTop: 14, fontSize: 14 }}>הבאים בתור</h2>
      {d.next.length === 0 ? <p className="small muted">אין פריטים משובצים. פריט שאושר משובץ אוטומטית למשבצת הפנויה הבאה (לא בשבת ובחג).</p> :
        <table><tbody>{d.next.map((x: any, i: number) => <tr key={i}><td className="small" style={{ whiteSpace: "nowrap" }}>{new Date(x.slot_at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" })}</td><td><span className="badge">{x.format === "video" ? "סרטון" : "הודעה"}</span></td><td className="small">{x.title}</td></tr>)}</tbody></table>}
      <p className="small muted" style={{ marginBottom: 0 }}>השליחה לקבוצות תופעל אחרי חיבור מערכת ההפצה (Groupush) ובדיקה שלה.</p>
    </div>
  );
}
