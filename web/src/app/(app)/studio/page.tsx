"use client";
import { useEffect, useRef, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, Status, fmtDate, fmtDur, useRows, Icon } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

const RIGHTS: Record<string, string> = {
  unknown: "לא ידוע – לבדיקה", authorized: "מורשה לשימוש", licensed: "ברישיון", public_domain: "נחלת הכלל", restricted: "ניתוח בלבד – בלי עריכה",
};
const MAX_BYTES = 50 * 1024 * 1024;

function safeName(n: string) {
  const ext = n.includes(".") ? n.slice(n.lastIndexOf(".")).toLowerCase().replace(/[^.a-z0-9]/g, "") : "";
  return `original${ext || ".mp4"}`;
}

export default function Studio() {
  const me = useMe();
  const media = useRows<any>("media_items", (q) => q.order("created_at", { ascending: false }).limit(60));
  const jobs = useRows<any>("video_jobs", (q) => q.order("created_at", { ascending: false }).limit(60));
  const sources = useRows<any>("sources", (q) => q.eq("active", true).order("name"));
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);

  // live updates from the worker
  useEffect(() => {
    const ch = sb().channel("studio")
      .on("postgres_changes", { event: "*", schema: "public", table: "video_jobs" }, () => jobs.reload())
      .on("postgres_changes", { event: "*", schema: "public", table: "media_items" }, () => media.reload())
      .subscribe();
    return () => { sb().removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const paths = media.rows.filter((m) => m.thumbnail_path && !thumbs[m.id]);
    if (!paths.length) return;
    sb().storage.from("media").createSignedUrls(paths.map((m) => m.thumbnail_path), 3600).then(({ data }) => {
      const next = { ...thumbs };
      data?.forEach((d, i) => { if (d.signedUrl) next[paths[i].id] = d.signedUrl; });
      setThumbs(next);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.rows]);

  async function openPreview(m: any) {
    const { data } = await sb().storage.from("media").createSignedUrl(m.storage_path, 3600);
    if (data?.signedUrl) setPreview({ title: m.title, url: data.signedUrl });
  }

  async function requeue(m: any) {
    const r = await fetch("/api/ingest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: m.id }) });
    const j = await r.json();
    if (!r.ok) alert(j.error); else jobs.reload();
  }

  const jobFor = (id: string) => jobs.rows.find((j) => j.media_id === id);
  async function analyze(m: any) {
    const r = await fetch("/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: m.id }) });
    const j = await r.json(); if (!r.ok) alert(j.error); else media.reload();
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      {canEdit(me.role) && <IngestForm sources={sources.rows} onDone={() => { media.reload(); jobs.reload(); }} />}

      <div className="card">
        <h2>חומרים שנקלטו</h2>
        {media.error && <div className="err">{media.error}</div>}
        {!media.loading && media.rows.length === 0 ? <Empty title="עדיין לא נקלט אף סרטון" text="העלה סרטון אמיתי בטופס למעלה כדי להתחיל." /> : (
          <div className="table-wrap"><table>
            <thead><tr><th></th><th>כותרת</th><th>קובץ</th><th>ניתוח</th><th>משך</th><th>רזולוציה</th><th>זכויות</th><th>נקלט</th><th></th></tr></thead>
            <tbody>
              {media.rows.map((m) => {
                const j = jobFor(m.id);
                return (
                  <tr key={m.id}>
                    <td>{thumbs[m.id] || m.metadata?.thumb_url ? <img className="media-thumb" src={thumbs[m.id] ?? m.metadata.thumb_url} alt="" /> : <div className="media-thumb" />}</td>
                    <td><div style={{ fontWeight: 600 }}>{m.title}</div>
                      {m.original_url && <a className="small muted ltr" href={m.original_url} target="_blank" rel="noreferrer">מקור ↗</a>}
                      {m.error && <div className="small" style={{ color: "var(--red)" }}>{m.error}</div>}
                    </td>
                    <td><Status s={m.status} />{j && (j.status === "running" || j.status === "queued") && <div className="progress" style={{ marginTop: 6, width: 90 }}><div style={{ width: `${j.progress}%` }} /></div>}</td>
                    <td><Status s={m.analysis_status} />{m.analysis_error && <div className="small muted" style={{ maxWidth: 220 }}>{m.analysis_error}</div>}</td>
                    <td>{fmtDur(m.duration_sec)}</td>
                    <td className="ltr">{m.width ? `${m.width}×${m.height}` : "—"}</td>
                    <td><span className={`badge ${m.rights === "restricted" ? "red" : m.rights === "unknown" ? "warn" : "ok"}`}>{RIGHTS[m.rights]}</span></td>
                    <td className="small muted">{fmtDate(m.created_at)}</td>
                    <td className="row" style={{ flexWrap: "nowrap" }}>
                      {m.storage_path && <button className="btn ghost sm" onClick={() => openPreview(m)}><Icon name="play" />צפייה</button>}
                      {m.original_url && !m.storage_path && <a className="btn ghost sm" href={m.original_url} target="_blank" rel="noreferrer"><Icon name="play" />מקור</a>}
                      {canEdit(me.role) && m.status === "failed" && m.storage_path && <button className="btn ghost sm" onClick={() => requeue(m)}>נסה שוב</button>}
                      {canEdit(me.role) && !m.generated && ["none", "failed", "skipped", "done"].includes(m.analysis_status) && m.status !== "failed" && <button className="btn ghost sm" onClick={() => analyze(m)}>{m.analysis_status === "none" ? "נתח" : "נתח שוב"}</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </div>

      <div className="card">
        <h2>משימות עיבוד</h2>
        {jobs.rows.length === 0 ? <Empty title="אין משימות" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>סוג</th><th>סטטוס</th><th>התקדמות</th><th>ניסיונות</th><th>נוצרה</th><th>הסתיימה</th><th>הודעה</th></tr></thead>
            <tbody>{jobs.rows.map((j) => (
              <tr key={j.id}><td>{j.type === "ingest" ? "קליטה ובדיקה" : j.type}</td><td><Status s={j.status} /></td>
                <td style={{ minWidth: 100 }}><div className="progress"><div style={{ width: `${j.progress}%` }} /></div></td>
                <td>{j.attempts}</td><td className="small muted">{fmtDate(j.created_at)}</td><td className="small muted">{fmtDate(j.finished_at)}</td>
                <td className="small" style={{ color: j.error ? "var(--red)" : undefined }}>{j.error ?? (j.result?.duplicate_of ? "כפילות – קיים כבר בארכיון" : "")}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      {preview && (
        <div className="scrim open" style={{ display: "grid", placeItems: "center", zIndex: 50 }} onClick={() => setPreview(null)}>
          <div className="card" style={{ width: "min(900px, 94vw)" }} onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: "space-between" }}><h2 style={{ margin: 0 }}>{preview.title}</h2><button className="btn ghost sm" onClick={() => setPreview(null)}><Icon name="x" /></button></div>
            <video src={preview.url} controls autoPlay style={{ width: "100%", borderRadius: 10, marginTop: 12, background: "#000", maxHeight: "70vh" }} />
          </div>
        </div>
      )}
    </div>
  );
}

function IngestForm({ sources, onDone }: { sources: any[]; onDone: () => void }) {
  const [mode, setMode] = useState<"file" | "url">("file");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [publishedAt, setPublishedAt] = useState("");
  const [rights, setRights] = useState("unknown");
  const [rightsNotes, setRightsNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [autoAnalyze, setAutoAnalyze] = useState(true);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    if (mode === "file" && !file) return setErr("בחר קובץ וידאו");
    if (file && file.size > MAX_BYTES) return setErr(`הקובץ גדול מ-50MB. כרגע זו המגבלה של האחסון; אפשר להגדיל אותה בהגדרות Supabase.`);
    setBusy(true);
    try {
      if (mode === "url") {
        setStep("שולח לניתוח…");
        const r = await fetch("/api/analyze-link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, title, rights, rightsNotes, sourceId, publishedAt }) });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        setTitle(""); setUrl(""); onDone(); return;
      }
      const { data: u } = await sb().auth.getUser();
      setStep("יוצר רשומה…");
      const { data: m, error } = await sb().from("media_items").insert({
        title: title || file?.name || url,
        original_url: url || null,
        source_id: sourceId || null,
        published_at: publishedAt ? new Date(publishedAt).toISOString() : null,
        rights, rights_notes: rightsNotes || null,
        mime: file?.type || null,
        editable: ["authorized", "licensed", "public_domain"].includes(rights),
        analysis_status: autoAnalyze ? "queued" : "none",
        size_bytes: file?.size ?? null,
        kind: "video",
        created_by: u.user?.id,
        metadata: file ? { original_filename: file.name } : {},
      }).select("id").single();
      if (error) throw new Error(error.message.includes("url_hash") ? "הקישור הזה כבר נקלט" : error.message);

      if (mode === "file" && file) {
        setStep("מעלה את הקובץ…");
        const path = `uploads/${m.id}/${safeName(file.name)}`;
        const up = await sb().storage.from("media").upload(path, file, { contentType: file.type || "video/mp4", upsert: false });
        if (up.error) { await sb().from("media_items").update({ status: "failed", error: up.error.message }).eq("id", m.id); throw new Error("העלאה נכשלה: " + up.error.message); }
        await sb().from("media_items").update({ storage_path: path }).eq("id", m.id);
      }

      setStep("שולח לעיבוד…");
      const r = await fetch("/api/ingest", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mediaId: m.id }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      await logActivity("media_ingested", "media_items", m.id, { title: title || file?.name || url });
      setTitle(""); setUrl(""); setFile(null); setRightsNotes(""); setPublishedAt(""); if (fileRef.current) fileRef.current.value = "";
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(false); setStep(""); }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2><Icon name="upload" /> קליטת סרטון</h2>
      <div className="tabs">
        <button type="button" className={`tab ${mode === "file" ? "on" : ""}`} onClick={() => setMode("file")}>העלאת קובץ</button>
        <button type="button" className={`tab ${mode === "url" ? "on" : ""}`} onClick={() => setMode("url")}>הדבקת קישור לניתוח</button>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="grid g2" style={{ gap: 12 }}>
        <div>
          {mode === "file" ? (
            <div className="field"><label>קובץ וידאו (עד 50MB)</label><input ref={fileRef} className="input" type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
          ) : (
            <div className="field"><label>קישור ליוטיוב או לקובץ וידאו ישיר</label><input className="input ltr" type="url" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://www.youtube.com/watch?v=…" />
              <span className="small muted">יוטיוב: ניתוח בצפייה בלבד, בלי להוריד ובלי לערוך. קובץ ישיר: נקלט, ואם הזכויות מוסדרות – גם ייערך.</span></div>
          )}
          <div className="field"><label>כותרת</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="למשל: נאום בכנסת, דיון תקציב" /></div>
          {mode === "file" && <div className="field"><label>קישור למקור המקורי (מומלץ)</label><input className="input ltr" type="url" value={url} onChange={(e) => setUrl(e.target.value)} /></div>}
        </div>
        <div>
          <div className="field"><label>מקור</label>
            <select className="input" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              <option value="">— ללא / העלאה ידנית —</option>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}{s.is_authorized ? "" : " (לא מאושר)"}</option>)}
            </select>
          </div>
          <div className="field"><label>תאריך האירוע המקורי</label><input className="input" type="datetime-local" value={publishedAt} onChange={(e) => setPublishedAt(e.target.value)} /></div>
          <div className="field"><label>מצב זכויות</label>
            <select className="input" value={rights} onChange={(e) => setRights(e.target.value)}>
              {Object.entries(RIGHTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="field"><label>הערת זכויות</label><input className="input" value={rightsNotes} onChange={(e) => setRightsNotes(e.target.value)} placeholder="למשל: שידור ערוץ הכנסת, אישור בכתב מ…" /></div>
        </div>
      </div>
      <div className="row">
        <button className="btn red" disabled={busy}>{busy ? step || "עובד…" : mode === "url" ? "שלח לניתוח" : "קלוט ושלח לעיבוד"}</button>
        {mode === "file" && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={autoAnalyze} onChange={(e) => setAutoAnalyze(e.target.checked)} /> נתח אוטומטית (תמלול, ציטוטים, השוואות)</label>}
        <span className="small muted">עריכת וידאו אוטומטית תתבצע רק כשמצב הזכויות הוא "מורשה", "ברישיון" או "נחלת הכלל".</span>
      </div>
    </form>
  );
}
