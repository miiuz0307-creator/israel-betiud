"use client";
import { useEffect, useState, use } from "react";
import Link from "next/link";
import { sb, logActivity } from "@/lib/supabase";
import { Status, SECTIONS, Relation, fmtDate } from "@/components/ui";
import { useMe, canReview } from "@/components/Shell";
import { SourcePlayer, Outputs } from "../../approvals/page";

const CAT: Record<string, string> = { news: "חדשות", comparison: "השוואה", promise: "הבטחות ועשייה", vote: "הצבעה", archive: "ארכיון" };

/** One item: watch, edit, approve, reject or publish now. Opened from the phone notification. */
export default function Item({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const me = useMe();
  const [c, setC] = useState<any>(null);
  const [srcs, setSrcs] = useState<any[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const { data } = await sb().from("content_items").select("*, comparisons(relation, confidence, context_check)").eq("id", id).single();
    setC(data); setTitle(data?.title ?? ""); setBody(data?.body ?? "");
    const { data: s } = await sb().from("content_sources").select("*, statements(quote_text, start_sec, end_sec, said_at, speaker_uncertain, speakers(name)), media_items(id, title, original_url, published_at, rights, storage_path, editable, metadata, sources(name))").eq("content_id", id);
    setSrcs(s ?? []);
  }
  useEffect(() => { load(); }, [id]);

  async function save(extra: Record<string, unknown> = {}, label = "נשמר") {
    setBusy(true); setMsg(null);
    const { error } = await sb().from("content_items").update({ title, body, ...extra }).eq("id", id);
    setBusy(false);
    if (error) return setMsg(error.message);
    setMsg(label); load();
  }
  async function approve() {
    const { data: u } = await sb().auth.getUser();
    await save({ status: "approved", approved_by: u.user?.id, approved_at: new Date().toISOString() }, "אושר – ישובץ אוטומטית למשבצת הפנויה הבאה");
    logActivity("content_approved", "content_items", id, { title });
  }
  async function reject() {
    if (!confirm("לדחות את הפריט?")) return;
    await save({ status: "rejected" }, "נדחה"); logActivity("content_rejected", "content_items", id, { title });
  }
  async function publishNow() {
    if (!confirm("לפרסם עכשיו, מחוץ ללוח הזמנים?")) return;
    setBusy(true);
    await sb().from("content_items").update({ title, body }).eq("id", id);
    const r = await fetch("/api/publish-now", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contentId: id }) });
    const j = await r.json(); setBusy(false);
    setMsg(r.ok ? "נשלח לפרסום מיידי – תוך דקה" : j.error); load();
  }

  if (!c) return <div className="card">טוען…</div>;
  const editable = canReview(me.role) && ["pending_review", "approved", "scheduled"].includes(c.status);
  const renderBusy = ["queued", "rendering"].includes(c.render_status);
  return (
    <div className="grid" style={{ gap: 16, maxWidth: 900 }}>
      <Link href="/approvals" className="small muted">→ חזרה למרכז האישורים</Link>
      <div className="card">
        <div className="row" style={{ gap: 6, marginBottom: 8 }}>
          <Status s={c.status} />
          <span className="badge">{c.format === "video" ? "סרטון" : "הודעה"}</span>
          {c.category && <span className="badge">{CAT[c.category]}</span>}
          <span className="badge">{SECTIONS[c.section]}</span>
          {c.data_only && <span className="badge ok">נתונים רשמיים</span>}
          {c.comparisons && <><Relation r={c.comparisons.relation} /><span className="badge">ודאות {Math.round(c.comparisons.confidence * 100)}%</span></>}
          {c.slot_at && <span className="badge">מתוזמן ל-{fmtDate(c.slot_at)}</span>}
        </div>
        {c.format === "video" && <Outputs c={c} />}
        <div className="field" style={{ marginTop: 12 }}><label>כותרת</label><input className="input" value={title} disabled={!editable} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field"><label>הטקסט שיפורסם</label><textarea className="input" style={{ minHeight: 220 }} value={body} disabled={!editable} onChange={(e) => setBody(e.target.value)} /></div>
        {msg && <div className="note" style={{ marginBottom: 10 }}>{msg}</div>}
        {editable && (
          <div className="row">
            {c.status === "pending_review" && <button className="btn" disabled={busy || renderBusy} onClick={approve}>✓ אשר</button>}
            <button className="btn red" disabled={busy || renderBusy} onClick={publishNow}>⚡ פרסם עכשיו</button>
            <button className="btn ghost" disabled={busy} onClick={() => save()}>שמור עריכה</button>
            {c.status === "pending_review" && <button className="btn ghost" disabled={busy} onClick={reject}>✕ דחה</button>}
          </div>
        )}
        {renderBusy && <p className="small muted">הסרטון עדיין בעריכה. אפשר לאשר אחרי שהעריכה תסתיים.</p>}
      </div>
      <div className="card">
        <h2>מקורות</h2>
        {srcs.length === 0 ? <div className="err">אין מקור – הפריט לא יפורסם.</div> :
          <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>{srcs.map((x) => <SourcePlayer key={x.id} s={x} />)}</div>}
        {c.comparisons?.context_check && <p className="small muted">בדיקת הקשר: {c.comparisons.context_check}</p>}
      </div>
    </div>
  );
}
