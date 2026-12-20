"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, Status, fmtDate, useRows, SECTIONS } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

const SENS: Record<string, string> = { normal: "רגיל", political: "פוליטי", sensitive: "רגיש" };

export default function Newsroom() {
  const me = useMe();
  const [filter, setFilter] = useState("all");
  const items = useRows<any>("content_items", (q) => {
    q = q.eq("brand", "israel_betiud").order("created_at", { ascending: false }).limit(100);
    return filter === "all" ? q : q.eq("status", filter);
  }, [filter]);
  const media = useRows<any>("media_items", (q) => q.eq("status", "ready").order("created_at", { ascending: false }).limit(100));
  const campaigns = useRows<any>("campaigns", (q) => q.order("created_at", { ascending: false }));

  const [f, setF] = useState({ section: "national_memory", title: "", body: "", sensitivity: "political", media_id: "", source_url: "", is_sponsored: false, campaign_id: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(submit: boolean) {
    setErr(null);
    if (!f.title.trim()) return setErr("חובה לתת כותרת");
    if (submit && !f.media_id && !f.source_url) return setErr("אי אפשר לשלוח לאישור תוכן בלי מקור – צרף סרטון מהארכיון או קישור למקור");
    setBusy(true);
    const { data: u } = await sb().auth.getUser();
    const { data, error } = await sb().from("content_items").insert({
      section: f.section, title: f.title, body: f.body || null, sensitivity: f.sensitivity,
      status: submit ? "pending_review" : "draft", created_by: u.user?.id,
      is_sponsored: f.is_sponsored, campaign_id: f.campaign_id || null,
    }).select("id").single();
    if (error) { setErr(error.message); setBusy(false); return; }
    if (f.media_id || f.source_url) {
      await sb().from("content_sources").insert({ content_id: data.id, media_id: f.media_id || null, url: f.source_url || null });
    }
    await logActivity(submit ? "content_submitted" : "content_drafted", "content_items", data.id, { title: f.title });
    setF({ ...f, title: "", body: "", media_id: "", source_url: "" });
    setBusy(false); items.reload();
  }

  async function submitDraft(id: string, title: string) {
    const { count } = await sb().from("content_sources").select("*", { count: "exact", head: true }).eq("content_id", id);
    if (!count) return alert("לתוכן הזה אין מקור. אי אפשר לשלוח לאישור בלי מקור.");
    const { error } = await sb().from("content_items").update({ status: "pending_review" }).eq("id", id);
    if (error) alert(error.message); else { logActivity("content_submitted", "content_items", id, { title }); items.reload(); }
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      {canEdit(me.role) && (
        <div className="card">
          <h2>תוכן חדש</h2>
          {err && <div className="err">{err}</div>}
          <div className="grid g2" style={{ gap: 12 }}>
            <div>
              <div className="field"><label>מדור</label><select className="input" value={f.section} onChange={(e) => setF({ ...f, section: e.target.value })}>{Object.entries(SECTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div className="field"><label>כותרת</label><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
              <div className="field"><label>טקסט</label><textarea className="input" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></div>
            </div>
            <div>
              <div className="field"><label>רגישות</label><select className="input" value={f.sensitivity} onChange={(e) => setF({ ...f, sensitivity: e.target.value })}>{Object.entries(SENS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
              <div className="field"><label>סרטון מקור מהארכיון</label><select className="input" value={f.media_id} onChange={(e) => setF({ ...f, media_id: e.target.value })}><option value="">—</option>{media.rows.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></div>
              <div className="field"><label>או קישור למקור</label><input className="input ltr" type="url" value={f.source_url} onChange={(e) => setF({ ...f, source_url: e.target.value })} /></div>
              <div className="row" style={{ marginBottom: 12 }}>
                <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.is_sponsored} onChange={(e) => setF({ ...f, is_sponsored: e.target.checked })} /> תוכן ממומן</label>
                {f.is_sponsored && <select className="input grow" value={f.campaign_id} onChange={(e) => setF({ ...f, campaign_id: e.target.value })}><option value="">בחר קמפיין…</option>{campaigns.rows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
              </div>
            </div>
          </div>
          <div className="row">
            <button className="btn red" disabled={busy} onClick={() => create(true)}>שלח לאישור</button>
            <button className="btn ghost" disabled={busy} onClick={() => create(false)}>שמור כטיוטה</button>
            <span className="small muted">תוכן פוליטי, רגיש או השוואתי תמיד עובר אישור אנושי. המערכת חוסמת פרסום בלי אישור.</span>
          </div>
        </div>
      )}

      <div className="card">
        <div className="tabs">
          {[["all", "הכול"], ["draft", "טיוטות"], ["pending_review", "ממתינים"], ["approved", "אושרו"], ["published", "פורסמו"], ["rejected", "נדחו"], ["retracted", "הוסרו"]].map(([k, v]) => (
            <button key={k} className={`tab ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{v}</button>
          ))}
        </div>
        {items.rows.length === 0 ? <Empty title="אין תכנים בתצוגה הזו" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>כותרת</th><th>מדור</th><th>רגישות</th><th>סטטוס</th><th>נוצר</th><th></th></tr></thead>
            <tbody>{items.rows.map((c) => (
              <tr key={c.id}>
                <td style={{ fontWeight: 600 }}>{c.title}{c.is_sponsored && <span className="badge red" style={{ marginInlineStart: 6 }}>ממומן</span>}</td>
                <td>{SECTIONS[c.section]}</td><td>{SENS[c.sensitivity]}</td><td><Status s={c.status} /></td>
                <td className="small muted">{fmtDate(c.created_at)}</td>
                <td>{canEdit(me.role) && c.status === "draft" && <button className="btn ghost sm" onClick={() => submitDraft(c.id, c.title)}>שלח לאישור</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </div>
  );
}
