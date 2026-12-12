"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { Empty, fmtDate } from "@/components/ui";

const ACTIONS: Record<string, string> = {
  media_ingested: "סרטון נקלט", media_queued: "נשלח לעיבוד", media_processed: "עיבוד הושלם", media_failed: "עיבוד נכשל", media_duplicate: "זוהתה כפילות",
  content_drafted: "טיוטה נוצרה", content_submitted: "נשלח לאישור", content_approved: "תוכן אושר", content_rejected: "תוכן נדחה", content_retracted: "תוכן הוסר / תוקן", content_status: "שינוי סטטוס",
  source_added: "מקור נוסף", source_updated: "מקור עודכן", group_added: "קבוצה נוספה", advertiser_added: "מפרסם נוסף", campaign_added: "קמפיין נוצר",
  finance_entry: "רישום כספי", role_changed: "שינוי הרשאה", integration_test: "בדיקת חיבור", worker_started: "שרת העיבוד עלה", settings_changed: "הגדרות עודכנו",
};

export default function Activity() {
  const [rows, setRows] = useState<any[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [live, setLive] = useState(false);

  useEffect(() => {
    sb().from("activity_log").select("*").order("created_at", { ascending: false }).limit(200).then(({ data }) => setRows(data ?? []));
    sb().from("profiles").select("id, full_name, email").then(({ data }) => setNames(Object.fromEntries((data ?? []).map((p) => [p.id, p.full_name || p.email]))));
    const ch = sb().channel("log").on("postgres_changes", { event: "INSERT", schema: "public", table: "activity_log" }, (p) => setRows((r) => [p.new, ...r].slice(0, 300)))
      .subscribe((s) => setLive(s === "SUBSCRIBED"));
    return () => { sb().removeChannel(ch); };
  }, []);

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>200 הפעולות האחרונות</h2>
        <span className={`badge ${live ? "ok" : ""}`}><span className={`dot ${live ? "live" : ""}`} />{live ? "מחובר בזמן אמת" : "מתחבר…"}</span>
      </div>
      {rows.length === 0 ? <Empty title="הלוג ריק" /> : (
        <div className="table-wrap"><table><thead><tr><th>זמן</th><th>פעולה</th><th>פרטים</th><th>מבצע</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(r.created_at)}</td><td style={{ fontWeight: 600 }}>{ACTIONS[r.action] ?? r.action}</td>
              <td className="small">{r.details?.title ?? ""}{r.details?.from && ` (${r.details.from} ← ${r.details.to})`}{r.details?.error && <span style={{ color: "var(--red)" }}> {r.details.error}</span>}</td>
              <td className="small">{r.actor_id ? names[r.actor_id] ?? "" : "מערכת"}</td></tr>
          ))}</tbody></table></div>
      )}
    </div>
  );
}
