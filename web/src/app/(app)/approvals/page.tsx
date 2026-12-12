"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows, SECTIONS, Status } from "@/components/ui";
import { useMe, canReview } from "@/components/Shell";

export default function Approvals() {
  const me = useMe();
  const items = useRows<any>("content_items", (q) => q.in("status", ["pending_review", "approved", "published"]).order("created_at", { ascending: true }).limit(100));
  const srcs = useRows<any>("content_sources", (q) => q.select("*, media_items(title, original_url, published_at, rights)"));
  const [note, setNote] = useState<Record<string, string>>({});

  async function act(c: any, status: "approved" | "rejected" | "retracted") {
    const { data: u } = await sb().auth.getUser();
    const patch: Record<string, unknown> = { status };
    if (status === "approved") { patch.approved_by = u.user?.id; patch.approved_at = new Date().toISOString(); }
    if (status === "retracted") { if (!note[c.id]) return alert("כתוב הערת תיקון לפני הסרה"); patch.correction_note = note[c.id]; }
    const { error } = await sb().from("content_items").update(patch).eq("id", c.id);
    if (error) return alert(error.message);
    if (status === "retracted") await sb().from("distributions").update({ status: "cancelled" }).eq("content_id", c.id).in("status", ["queued"]);
    await logActivity(`content_${status}`, "content_items", c.id, { title: c.title, note: note[c.id] });
    items.reload();
  }

  const pending = items.rows.filter((c) => c.status === "pending_review");
  const live = items.rows.filter((c) => c.status !== "pending_review");

  return (
    <div className="grid" style={{ gap: 20 }}>
      {!canReview(me.role) && <div className="note">רק "מאשר תוכן" או מנהל יכולים לאשר. אתה רואה את התור במצב צפייה.</div>}
      <div className="card">
        <h2>ממתינים לאישור ({pending.length})</h2>
        {pending.length === 0 ? <Empty title="אין תכנים שממתינים" text="תכנים שנשלחים לאישור מחדר החדשות יופיעו כאן." /> : pending.map((c) => {
          const s = srcs.rows.filter((x) => x.content_id === c.id);
          return (
            <div key={c.id} className="card" style={{ boxShadow: "none", marginBottom: 12 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div><span className="badge">{SECTIONS[c.section]}</span> <span className={`badge ${c.sensitivity === "normal" ? "" : "warn"}`}>{c.sensitivity === "political" ? "פוליטי" : c.sensitivity === "sensitive" ? "רגיש" : "רגיל"}</span>{c.is_sponsored && <span className="badge red">ממומן</span>}</div>
                <span className="small muted">{fmtDate(c.created_at)}</span>
              </div>
              <h3 style={{ margin: "10px 0 4px" }}>{c.title}</h3>
              {c.body && <p style={{ whiteSpace: "pre-wrap", margin: "0 0 10px" }}>{c.body}</p>}
              <div className="note" style={{ marginBottom: 10 }}>
                <strong>מקורות לבדיקה:</strong>
                {s.length === 0 ? <div style={{ color: "var(--red)" }}>אין מקור מצורף – אין לאשר.</div> : s.map((x) => (
                  <div key={x.id}>
                    {x.media_items && <>🎬 {x.media_items.title} · תאריך מקור: {fmtDate(x.media_items.published_at)} · זכויות: {x.media_items.rights}</>}
                    {x.url && <> · <a className="ltr" href={x.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{x.url}</a></>}
                  </div>
                ))}
              </div>
              {canReview(me.role) && (
                <div className="row">
                  <button className="btn" disabled={s.length === 0} onClick={() => act(c, "approved")}>אשר</button>
                  <button className="btn ghost" onClick={() => act(c, "rejected")}>דחה</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="card">
        <h2>תיקון והסרה של תכנים שאושרו או פורסמו</h2>
        {live.length === 0 ? <Empty title="אין תכנים שאושרו" /> : (
          <div className="table-wrap"><table><thead><tr><th>כותרת</th><th>סטטוס</th><th>אושר</th><th>הערת תיקון</th><th></th></tr></thead>
            <tbody>{live.map((c) => (
              <tr key={c.id}><td>{c.title}</td><td><Status s={c.status} /></td><td className="small muted">{fmtDate(c.approved_at)}</td>
                <td><input className="input" placeholder="מה היה שגוי?" value={note[c.id] ?? ""} onChange={(e) => setNote({ ...note, [c.id]: e.target.value })} /></td>
                <td>{canReview(me.role) && <button className="btn red sm" onClick={() => act(c, "retracted")}>הסר / תקן</button>}</td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
