"use client";
import { useEffect, useRef, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows, Icon, Status } from "@/components/ui";
import { useMe, canEdit, canReview } from "@/components/Shell";

const MAX_BYTES = 50 * 1024 * 1024;
const BASIS: Record<string, string> = {
  own: "צילמתי בעצמי",
  permission: "הצלם נתן לי אישור",
  released: "שוחרר רשמית לשימוש חופשי (למשל דוברות, מארגנים)",
  licensed: "יש רישיון / הסכם",
};

/** "הפגנות הימין · עדכונים" – footage with rights → fixed branded 9:16 MP4 → Michael approves → downloads and uploads to TikTok himself. */
export default function Protests() {
  const me = useMe();
  const items = useRows<any>("content_items", (q) => q.eq("brand", "right_protests").neq("status", "rejected").order("created_at", { ascending: false }).limit(60));
  const pending = useRows<any>("media_items", (q) => q.not("brand_request", "is", null).in("status", ["pending", "processing", "failed"]).order("created_at", { ascending: false }).limit(20));
  useEffect(() => {
    const ch = sb().channel("protests")
      .on("postgres_changes", { event: "*", schema: "public", table: "content_items" }, () => items.reload())
      .on("postgres_changes", { event: "*", schema: "public", table: "media_items" }, () => pending.reload())
      .subscribe();
    return () => { sb().removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="note">
        עמוד נפרד מ&quot;ישראל בתיעוד&quot;: הסרטונים כאן לא נשלחים לקבוצות אוטומטית. כל סרטון מקבל את העיצוב הקבוע (שחור, מסגרת אדומה זוהרת, &quot;הפגנות הימין / עדכונים&quot; למעלה),
        מחכה לאישור שלך, ואז מורידים אותו ומעלים לטיקטוק ידנית.
      </div>
      {canEdit(me.role) && <RpForm onDone={() => pending.reload()} />}
      {pending.rows.length > 0 && (
        <div className="card">
          <h2>בעריכה</h2>
          {pending.rows.map((m) => (
            <div key={m.id} className="row" style={{ justifyContent: "space-between" }}>
              <span>{m.brand_request?.headline ?? m.title}</span>
              {m.status === "failed" ? <span className="err small">{m.error}</span> : <span className="badge">מעבד…</span>}
            </div>
          ))}
        </div>
      )}
      <div className="card">
        <h2>סרטונים</h2>
        {!items.loading && items.rows.length === 0 ? <Empty title="עדיין אין סרטונים" text="העלה תיעוד בטופס למעלה." /> :
          <div className="row" style={{ alignItems: "flex-start", gap: 16 }}>{items.rows.map((c) => <RpItem key={c.id} c={c} canAct={canReview(me.role)} onChange={items.reload} />)}</div>}
      </div>
    </div>
  );
}

function RpItem({ c, canAct, onChange }: { c: any; canAct: boolean; onChange: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [body, setBody] = useState(c.body ?? "");
  useEffect(() => {
    (async () => {
      const { data: m } = await sb().from("media_items").select("storage_path").eq("id", c.output_media_id).single();
      if (m?.storage_path) {
        const { data } = await sb().storage.from("media").createSignedUrl(m.storage_path, 3600, { download: `hafganot-hayamin-${c.id.slice(0, 8)}.mp4` });
        setUrl(data?.signedUrl ?? null);
      }
    })();
  }, [c.output_media_id, c.id]);
  async function set(patch: Record<string, unknown>, action: string) {
    const { data: u } = await sb().auth.getUser();
    if (patch.status === "approved") Object.assign(patch, { approved_by: u.user?.id, approved_at: new Date().toISOString() });
    await sb().from("content_items").update({ body, ...patch }).eq("id", c.id);
    await logActivity(action, "content_items", c.id, { title: c.title });
    onChange();
  }
  async function copy() {
    await navigator.clipboard.writeText(body); setCopied(true); setTimeout(() => setCopied(false), 2000);
  }
  const preview = url?.replace(/&download=[^&]*/, "");
  return (
    <div className="card" style={{ width: 300, padding: 12 }}>
      <div className="row" style={{ gap: 6, marginBottom: 6 }}>
        {c.tiktok_posted_at ? <span className="badge ok">הועלה לטיקטוק {fmtDate(c.tiktok_posted_at)}</span> : <Status s={c.status} />}
      </div>
      {preview ? <video src={preview} controls preload="metadata" style={{ width: "100%", borderRadius: 10, background: "#000", maxHeight: 480 }} /> : <div className="note">טוען…</div>}
      <textarea className="input" style={{ minHeight: 130, marginTop: 8 }} value={body} disabled={!canAct || !!c.tiktok_posted_at} onChange={(e) => setBody(e.target.value)} />
      <div className="row" style={{ marginTop: 8 }}>
        {canAct && c.status === "pending_review" && <>
          <button className="btn" onClick={() => set({ status: "approved" }, "rp_approved")}>✓ אשר</button>
          <button className="btn ghost" onClick={() => confirm("לדחות?") && set({ status: "rejected" }, "rp_rejected")}>✕ דחה</button>
        </>}
        {c.status === "approved" && <>
          {url && <a className="btn" href={url}><Icon name="upload" /> הורד MP4</a>}
          <button className="btn ghost" onClick={copy}>{copied ? "הועתק ✓" : "העתק טקסט"}</button>
          {!c.tiktok_posted_at && canAct && <button className="btn ghost sm" onClick={() => set({ tiktok_posted_at: new Date().toISOString() }, "rp_posted")}>סמן שהועלה</button>}
        </>}
      </div>
    </div>
  );
}

function RpForm({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ headline: "", headline_red: "", subtitle: "", still_seconds: "15", event_date: "", location: "", credit: "", source_url: "", caption: "", trim_start: "", trim_end: "", basis: "own", basis_note: "", historical: false });
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const up = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    if (!file) return setErr("בחר קובץ וידאו");
    if (file.size > MAX_BYTES) return setErr("הקובץ גדול מ-50MB");
    if (!f.headline.trim() || !f.credit.trim()) return setErr("חובה כותרת וקרדיט / מקור");
    const isImg = file.type.startsWith("image/");
    if (!ok) return setErr("צריך לאשר שיש לך זכות להשתמש בסרטון");
    setBusy(true);
    try {
      const { data: u } = await sb().auth.getUser();
      const req = {
        brand: "right_protests", headline: f.headline.trim(), headline_red: f.headline_red.trim() || null, subtitle: f.subtitle.trim() || null, still_seconds: Number(f.still_seconds) || 15, event_date: f.event_date || null, location: f.location.trim() || null,
        credit: f.credit.trim(), source_url: f.source_url.trim() || null, caption: f.caption.trim() || null,
        trim_start: f.trim_start ? Number(f.trim_start) : null, trim_end: f.trim_end ? Number(f.trim_end) : null,
        rights_basis: `${BASIS[f.basis]}${f.basis_note ? ` – ${f.basis_note}` : ""}`, historical: f.historical,
      };
      setStep("יוצר רשומה…");
      const { data: m, error } = await sb().from("media_items").insert({
        title: `הפגנות הימין: ${req.headline}`.slice(0, 300), kind: isImg ? "image" : "video", mime: file.type || null, size_bytes: file.size,
        rights: f.basis === "licensed" ? "licensed" : "authorized", rights_notes: req.rights_basis, editable: true,
        published_at: f.event_date ? new Date(f.event_date).toISOString() : null, original_url: null,
        analysis_status: "none", created_by: u.user?.id, brand_request: req, metadata: { original_filename: file.name },
      }).select("id").single();
      if (error || !m) throw new Error(error?.message);
      setStep("מעלה את הקובץ…");
      const path = `uploads/${m.id}/original${file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")).toLowerCase().replace(/[^.a-z0-9]/g, "") : ".mp4"}`;
      const r1 = await sb().storage.from("media").upload(path, file, { contentType: file.type || "video/mp4" });
      if (r1.error) throw new Error("העלאה נכשלה: " + r1.error.message);
      await sb().from("media_items").update({ storage_path: path }).eq("id", m.id);
      setStep("שולח לעריכה…");
      const r = await fetch("/api/ingest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: m.id }) });
      if (!r.ok) throw new Error((await r.json()).error);
      await logActivity("rp_uploaded", "media_items", m.id, { title: req.headline });
      setFile(null); setOk(false); if (ref.current) ref.current.value = "";
      setF({ ...f, headline: "", headline_red: "", subtitle: "", caption: "", trim_start: "", trim_end: "", source_url: "" });
      onDone();
    } catch (e2) { setErr((e2 as Error).message); } finally { setBusy(false); setStep(""); }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2><Icon name="upload" /> סרטון חדש להפגנות הימין</h2>
      <div className="field"><label>סרטון או תמונה (עד 50MB)</label><input ref={ref} className="input" type="file" accept="video/*,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
      <div className="field"><label>כותרת – שורה לבנה גדולה *</label><input className="input" value={f.headline} onChange={up("headline")} placeholder="למשל: אלפים הפגינו בקפלן" maxLength={44} /></div>
      <div className="field"><label>שורה על פס אדום</label><input className="input" value={f.headline_red} onChange={up("headline_red")} placeholder="קצר, 2–3 מילים" maxLength={22} /></div>
      <div className="field"><label>שורת הסבר</label><input className="input" value={f.subtitle} onChange={up("subtitle")} placeholder="לפי הדיווח: … (מי מסר, מה בדיוק)" maxLength={70} /></div>
      <div className="row">
        <div className="field" style={{ flex: 1 }}><label>תאריך האירוע</label><input className="input" type="date" value={f.event_date} onChange={up("event_date")} /></div>
        <div className="field" style={{ flex: 1 }}><label>מקום</label><input className="input" value={f.location} onChange={up("location")} placeholder="כיכר קפלן, תל אביב" /></div>
      </div>
      <label className="row small"><input type="checkbox" checked={f.historical} onChange={(e) => setF({ ...f, historical: e.target.checked })} /> תיעוד ישן (יופיע &quot;תיעוד מ-תאריך&quot;)</label>
      <div className="row">
        <div className="field" style={{ flex: 1 }}><label>קרדיט / מקור *</label><input className="input" value={f.credit} onChange={up("credit")} placeholder="צילום: …" /></div>
        <div className="field" style={{ flex: 1 }}><label>קישור למקור</label><input className="input" value={f.source_url} onChange={up("source_url")} placeholder="https://…" /></div>
      </div>
      <div className="row">
        <div className="field" style={{ flex: 1 }}><label>לחתוך מ-שנייה</label><input className="input" type="number" min={0} value={f.trim_start} onChange={up("trim_start")} /></div>
        <div className="field" style={{ flex: 1 }}><label>עד שנייה</label><input className="input" type="number" min={0} value={f.trim_end} onChange={up("trim_end")} /></div>
        <div className="field" style={{ flex: 1 }}><label>אורך לתמונה (שניות)</label><input className="input" type="number" min={5} max={60} value={f.still_seconds} onChange={up("still_seconds")} /></div>
      </div>
      <div className="field"><label>טקסט נוסף לפוסט בטיקטוק</label><textarea className="input" value={f.caption} onChange={up("caption")} placeholder="עובדות בלבד. טענה של מישהו – לציין שזו טענה ושל מי." /></div>
      <div className="row">
        <div className="field" style={{ flex: 1 }}><label>הזכות להשתמש בסרטון</label>
          <select className="input" value={f.basis} onChange={up("basis")}>{Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="field" style={{ flex: 1 }}><label>פירוט (ממי / איפה)</label><input className="input" value={f.basis_note} onChange={up("basis_note")} /></div>
      </div>
      <label className="row small" style={{ marginBottom: 10 }}><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> אני מאשר שמותר לי להשתמש בסרטון הזה. קרדיט לבד לא מספיק.</label>
      {err && <div className="err" style={{ marginBottom: 8 }}>{err}</div>}
      <button className="btn" disabled={busy}>{busy ? step || "…" : "העלה וערוך"}</button>
    </form>
  );
}
