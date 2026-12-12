"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

const TYPES: Record<string, string> = { youtube: "יוטיוב", telegram: "טלגרם", website: "אתר חדשות", rss: "RSS", social: "רשת חברתית", upload: "העלאה ידנית", other: "אחר" };

export default function Sources() {
  const me = useMe();
  const list = useRows<any>("sources", (q) => q.order("created_at", { ascending: false }));
  const sugg = useRows<any>("source_suggestions", (q) => q.eq("status", "new").order("hits", { ascending: false }).limit(30));
  async function acceptSuggestion(x: any) {
    if (!confirm(`להוסיף את "${x.name}" כמקור מורשה לניתוח? ודא שהשימוש בתכנים שלו מותר.`)) return;
    const { error } = await sb().from("sources").insert({ name: x.name, type: "youtube", url: x.url, external_id: x.external_id, is_authorized: true, video_editable: false, license_notes: "נוסף מהצעת האיתור ההיסטורי – ניתוח בלבד" });
    if (error) return alert(error.message);
    await sb().from("source_suggestions").update({ status: "added" }).eq("id", x.id);
    logActivity("source_added", "sources", x.external_id, { title: x.name }); list.reload(); sugg.reload();
  }
  async function ignoreSuggestion(x: any) { await sb().from("source_suggestions").update({ status: "ignored" }).eq("id", x.id); sugg.reload(); }
  const empty = { name: "", type: "youtube", url: "", is_authorized: false, license_notes: "", video_editable: false, backfill_from: "", scan_every_min: 30 };
  const [f, setF] = useState(empty);
  const [err, setErr] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    const { data, error } = await sb().from("sources").insert({ ...f, url: f.url || null, license_notes: f.license_notes || null, backfill_from: f.backfill_from || null }).select("id").single();
    if (error) return setErr(error.message);
    logActivity("source_added", "sources", data.id, { title: f.name });
    setF(empty); list.reload();
  }
  async function toggle(s: any, field: "active" | "is_authorized" | "video_editable") {
    await sb().from("sources").update({ [field]: !s[field] }).eq("id", s.id);
    logActivity("source_updated", "sources", s.id, { title: s.name, [field]: !s[field] }); list.reload();
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      {canEdit(me.role) && (
        <form className="card" onSubmit={add}>
          <h2>מקור חדש</h2>
          {err && <div className="err">{err}</div>}
          <div className="row">
            <input className="input grow" placeholder="שם המקור" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
            <select className="input" style={{ width: 160 }} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input className="input grow ltr" type="url" placeholder={f.type === "youtube" ? "https://www.youtube.com/@ערוץ" : "https://"} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <div className="field" style={{ margin: 0 }}><label>סריקה היסטורית מתאריך</label><input className="input" type="date" value={f.backfill_from} onChange={(e) => setF({ ...f, backfill_from: e.target.value })} /></div>
            <div className="field" style={{ margin: 0 }}><label>סריקה כל (דקות)</label><input className="input" style={{ width: 110 }} type="number" min="5" value={f.scan_every_min} onChange={(e) => setF({ ...f, scan_every_min: Number(e.target.value) })} /></div>
            <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.video_editable} onChange={(e) => setF({ ...f, video_editable: e.target.checked })} /> מותר לערוך את הסרטונים (יש אישור מבעל הזכויות)</label>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <input className="input grow" placeholder="תנאי שימוש / רישיון" value={f.license_notes} onChange={(e) => setF({ ...f, license_notes: e.target.value })} />
            <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={f.is_authorized} onChange={(e) => setF({ ...f, is_authorized: e.target.checked })} /> מורשה לשימוש</label>
            <button className="btn red">הוסף</button>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>המנוע סורק רק מקורות שמסומנים "מורשה" ו"פעיל". ביוטיוב המערכת מנתחת בצפייה בלבד ולא מורידה קבצים. עריכת וידאו אפשרית רק לקבצים שהגיעו בהעלאה, בקישור ישיר או בפיד RSS ממקור שסומן "מותר לערוך".</p>
        </form>
      )}
      {sugg.rows.length > 0 && (
        <div className="card">
          <h2>ערוצים שהאיתור ההיסטורי מצא ({sugg.rows.length})</h2>
          <p className="small muted" style={{ marginTop: -6 }}>ערוצים עם סרטונים ישנים על דוברים ונושאים מהארכיון. הם לא נסרקים עד שתאשר אותם.</p>
          <div className="table-wrap"><table><tbody>{sugg.rows.map((x) => (
            <tr key={x.id}><td style={{ fontWeight: 600 }}><a href={x.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{x.name}</a><div className="small muted">{x.sample_titles.slice(0, 2).join(" · ")}</div></td>
              <td>{x.hits} סרטונים</td>
              <td className="row" style={{ flexWrap: "nowrap" }}>{canEdit(me.role) && <><button className="btn sm" onClick={() => acceptSuggestion(x)}>הוסף כמקור</button><button className="btn ghost sm" onClick={() => ignoreSuggestion(x)}>התעלם</button></>}</td></tr>
          ))}</tbody></table></div>
        </div>
      )}
      <div className="card">
        {list.rows.length === 0 ? <Empty title="עדיין אין מקורות" text="הוסף את המקורות המורשים שמהם המערכת תאסוף חומרים." /> : (
          <div className="table-wrap"><table><thead><tr><th>שם</th><th>סוג</th><th>קישור</th><th>מורשה</th><th>עריכה</th><th>פעיל</th><th>היסטוריה</th><th>סריקה אחרונה</th></tr></thead>
            <tbody>{list.rows.map((s) => (
              <tr key={s.id}><td style={{ fontWeight: 600 }}>{s.name}<div className="small muted">{s.license_notes}</div></td><td>{TYPES[s.type]}</td>
                <td>{s.url ? <a className="ltr small" href={s.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>פתח ↗</a> : "—"}</td>
                <td><button className={`badge ${s.is_authorized ? "ok" : "warn"}`} style={{ border: 0, cursor: "pointer" }} disabled={!canEdit(me.role)} onClick={() => toggle(s, "is_authorized")}>{s.is_authorized ? "מורשה" : "לא מאושר"}</button></td>
                <td><button className={`badge ${s.video_editable ? "ok" : ""}`} style={{ border: 0, cursor: "pointer" }} disabled={!canEdit(me.role)} onClick={() => toggle(s, "video_editable")}>{s.video_editable ? "מותר" : "ניתוח בלבד"}</button></td>
                <td><button className={`badge ${s.active ? "ok" : ""}`} style={{ border: 0, cursor: "pointer" }} disabled={!canEdit(me.role)} onClick={() => toggle(s, "active")}>{s.active ? "פעיל" : "מושבת"}</button></td>
                <td className="small">{s.backfill_from ? `${new Date(s.backfill_from).toLocaleDateString("he-IL")} ${s.backfill_done ? "✓" : "…"}` : "—"}</td>
                <td className="small muted">{fmtDate(s.last_scanned_at)}{s.last_error && <div style={{ color: "var(--red)" }}>{s.last_error}</div>}</td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
