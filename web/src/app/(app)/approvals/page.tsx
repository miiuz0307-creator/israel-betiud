"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows, SECTIONS, Status, Relation } from "@/components/ui";
import { useMe, canReview } from "@/components/Shell";

const SRC_SELECT = "*, statements(quote_text, start_sec, end_sec, said_at, speaker_uncertain, speakers(name)), media_items(id, title, original_url, published_at, rights, storage_path, editable, metadata, sources(name))";

export function SourcePlayer({ s }: { s: any }) {
  const m = s.media_items, st = s.statements;
  const [url, setUrl] = useState<string | null>(null);
  const start = Math.max(0, Math.floor((st?.start_sec ?? 0) - 1)), end = Math.ceil((st?.end_sec ?? 0) + 1);
  useEffect(() => {
    if (m?.storage_path) sb().storage.from("media").createSignedUrl(m.storage_path, 3600).then(({ data }) => setUrl(data?.signedUrl ?? null));
  }, [m?.storage_path]);
  const yid = m?.metadata?.youtube_id;
  return (
    <div style={{ flex: 1, minWidth: 260 }}>
      <div className="small" style={{ fontWeight: 700, marginBottom: 4 }}>{s.note ?? "מקור"} · {fmtDate(st?.said_at ?? m?.published_at)}</div>
      {m?.storage_path && url ? (
        <video src={`${url}#t=${start}${st?.end_sec ? `,${end}` : ""}`} controls preload="metadata" style={{ width: "100%", borderRadius: 10, background: "#000", maxHeight: 320 }} />
      ) : yid ? (
        <iframe src={`https://www.youtube-nocookie.com/embed/${yid}?start=${start}${st?.end_sec ? `&end=${end}` : ""}`} style={{ width: "100%", aspectRatio: "16/9", border: 0, borderRadius: 10 }} allow="encrypted-media; picture-in-picture" allowFullScreen title="מקור" />
      ) : !m && s.url ? <div className="note">מקור נתונים רשמי: <a href={s.url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>פתח</a></div> : <div className="note">אין תצוגה זמינה</div>}
      {st && <div style={{ marginTop: 6 }}>״{st.quote_text}״ <span className="small muted">— {st.speakers?.name ?? "לא מזוהה"}{st.speaker_uncertain && " (זיהוי לא ודאי)"}</span></div>}
      <div className="small muted">{m?.sources?.name ?? m?.title}{m?.original_url && <> · <a href={m.original_url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>קישור מקורי</a></>}</div>
    </div>
  );
}

export function Outputs({ c }: { c: any }) {
  const [fmt, setFmt] = useState<string>(c.outputs?.[0]?.format ?? "");
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    (async () => {
      const ids = (c.outputs ?? []).map((o: any) => o.media_id);
      if (!ids.length) return;
      const { data } = await sb().from("media_items").select("id, storage_path").in("id", ids);
      const out: Record<string, string> = {};
      for (const o of c.outputs) {
        const p = data?.find((d) => d.id === o.media_id)?.storage_path;
        if (p) { const { data: s } = await sb().storage.from("media").createSignedUrl(p, 3600); if (s) out[o.format] = s.signedUrl; }
      }
      setUrls(out);
    })();
  }, [c.outputs]);
  if (c.render_status === "not_allowed") return <div className="note">ניתוח בלבד: לפחות אחד מהסרטונים אינו מורשה לעריכה, ולכן לא נוצר סרטון ערוך. אפשר לפרסם כטקסט עם קישורים למקור.</div>;
  if (c.render_status !== "done") return <div className="note">סרטון ערוך: <Status s={c.render_status} /></div>;
  return (
    <div style={{ flex: 1, minWidth: 260 }}>
      <div className="tabs" style={{ marginBottom: 6 }}>
        {(c.outputs ?? []).map((o: any) => <button key={o.format} className={`tab ${fmt === o.format ? "on" : ""}`} onClick={() => setFmt(o.format)}>{o.format === "vertical" ? "אנכי" : o.format === "horizontal" ? "רוחבי" : "מסך מפוצל"}</button>)}
      </div>
      {urls[fmt] ? <video key={fmt} src={urls[fmt]} controls preload="metadata" style={{ width: "100%", borderRadius: 10, background: "#000", maxHeight: fmt === "vertical" ? 520 : 320 }} /> : <div className="note">טוען…</div>}
      {urls[fmt] && <a className="btn ghost sm" style={{ marginTop: 6 }} href={urls[fmt]} download>הורדה</a>}
    </div>
  );
}

export default function Approvals() {
  const me = useMe();
  const items = useRows<any>("content_items", (q) => q.select("*, comparisons(relation, confidence, explanation, context_check)").eq("brand", "israel_betiud").in("status", ["pending_review", "approved", "scheduled", "published"]).order("created_at", { ascending: true }).limit(200));
  const srcs = useRows<any>("content_sources", (q) => q.select(SRC_SELECT));
  const [note, setNote] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    const ch = sb().channel("approvals").on("postgres_changes", { event: "*", schema: "public", table: "content_items" }, () => { items.reload(); srcs.reload(); }).subscribe();
    return () => { sb().removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const [fix, setFix] = useState<Record<string, string>>({});
  async function correct(c: any, mode: "edit" | "delete") {
    const n = note[c.id];
    if (!n?.trim()) return alert("כתוב מה היה שגוי ומה תוקן");
    if (mode === "delete" && !confirm("להסיר את הפרסום מכל הקבוצות ולפרסם הודעת תיקון?")) return;
    const r = await fetch("/api/correct", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contentId: c.id, mode, note: n, body: fix[c.id] }) });
    const j = await r.json(); if (!r.ok) return alert(j.error);
    items.reload();
  }
  const pending = items.rows.filter((c) => c.status === "pending_review");
  const dataPending = pending.filter((c) => c.data_only);
  async function approveData() {
    if (!confirm(`לאשר ${dataPending.length} פריטי נתונים רשמיים (הצבעות כנסת)? עברת על התוכן שלהם?`)) return;
    const { data: u } = await sb().auth.getUser();
    const { error } = await sb().from("content_items").update({ status: "approved", approved_by: u.user?.id, approved_at: new Date().toISOString() }).in("id", dataPending.map((c) => c.id));
    if (error) return alert(error.message);
    await logActivity("content_approved_batch", "content_items", null as any, { title: `${dataPending.length} פריטי נתונים אושרו` });
    items.reload();
  }
  const live = items.rows.filter((c) => c.status !== "pending_review");

  return (
    <div className="grid" style={{ gap: 20 }}>
      {!canReview(me.role) && <div className="note">רק "מאשר תוכן" או מנהל יכולים לאשר. אתה רואה את התור במצב צפייה.</div>}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>ממתינים לאישור ({pending.length})</h2>
          {canReview(me.role) && dataPending.length > 1 && <button className="btn sm" onClick={approveData}>אישור מרוכז לנתונים רשמיים ({dataPending.length})</button>}
        </div>
        {pending.length === 0 ? <Empty title="אין תכנים שממתינים" text="תכנים שהמנוע או חדר החדשות מכינים יופיעו כאן." /> : pending.map((c) => {
          const s = srcs.rows.filter((x) => x.content_id === c.id);
          const isOpen = open === c.id || pending.length === 1;
          return (
            <div key={c.id} className="card" style={{ boxShadow: "none", marginBottom: 12 }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="badge">{c.format === "video" ? "סרטון" : "הודעה"}</span>
                  <span className="badge">{SECTIONS[c.section]}</span>
                  {c.data_only && <span className="badge ok">נתונים רשמיים</span>}
                  {c.category && <span className="badge">{({ news: "חדשות", comparison: "השוואה", promise: "הבטחות ועשייה", vote: "הצבעה", archive: "ארכיון" } as any)[c.category]}</span>}
                  {c.comparisons && <Relation r={c.comparisons.relation} />}
                  {c.comparisons && <span className="badge">ודאות {Math.round(c.comparisons.confidence * 100)}%</span>}
                  {c.is_sponsored && <span className="badge red">ממומן</span>}
                  {!c.created_by && <span className="badge">נוצר אוטומטית</span>}
                </div>
                <span className="small muted">{fmtDate(c.created_at)}</span>
              </div>
              <h3 style={{ margin: "10px 0 4px" }}><a href={`/item/${c.id}`} style={{ textDecoration: "underline" }}>{c.title}</a></h3>
              {c.body && <p style={{ whiteSpace: "pre-wrap", margin: "0 0 10px" }}>{c.body}</p>}
              {s.length === 0 ? <div className="err">אין מקור מצורף – אין לאשר.</div> : !isOpen ? (
                <button className="btn ghost sm" onClick={() => setOpen(c.id)}>הצג מקור לצד הסרטון הערוך</button>
              ) : (
                <div className="row" style={{ alignItems: "flex-start", gap: 16, marginBottom: 10 }}>
                  <div className="row" style={{ flex: 2, alignItems: "flex-start", gap: 12, minWidth: 280 }}>{s.map((x) => <SourcePlayer key={x.id} s={x} />)}</div>
                  {(c.comparison_id || c.format === "video") && <Outputs c={c} />}
                </div>
              )}
              {canReview(me.role) && (
                <div className="row">
                  <button className="btn" disabled={s.length === 0 || ["queued", "rendering"].includes(c.render_status)} onClick={() => act(c, "approved")}>אשר</button>
                  <button className="btn ghost" onClick={() => act(c, "rejected")}>דחה</button>
                  {["queued", "rendering"].includes(c.render_status) && <span className="small muted">ממתין לסיום עריכת הווידאו</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="card">
        <h2>תיקון והסרה של תכנים שאושרו או פורסמו</h2>
        <p className="small muted" style={{ marginTop: -6 }}>תיקון עורך את הפרסום בערוץ השליטה, ו-Groupush מעדכן את כל העותקים. הסרה מוחקת את הפרסום בכל מקום ומפרסמת הודעת תיקון קצרה.</p>
        {live.length === 0 ? <Empty title="אין תכנים שאושרו" /> : live.map((c) => (
          <div key={c.id} style={{ borderBottom: "1px solid var(--line)", padding: "10px 0" }}>
            <div className="row" style={{ justifyContent: "space-between" }}><strong>{c.title}</strong><span className="row" style={{ gap: 6 }}><Status s={c.status} /><span className="small muted">{fmtDate(c.published_at ?? c.slot_at ?? c.approved_at)}</span></span></div>
            {canReview(me.role) && (
              <div className="grid" style={{ gap: 8, marginTop: 8 }}>
                <input className="input" placeholder="מה היה שגוי? (חובה)" value={note[c.id] ?? ""} onChange={(e) => setNote({ ...note, [c.id]: e.target.value })} />
                {c.status === "published" && <textarea className="input" placeholder="נוסח מתוקן (לא חובה – אם ריק, יתווסף רק סימון 'עודכן')" value={fix[c.id] ?? ""} onChange={(e) => setFix({ ...fix, [c.id]: e.target.value })} />}
                <div className="row">
                  {c.status === "published" && <button className="btn sm" onClick={() => correct(c, "edit")}>תקן בכל הקבוצות</button>}
                  <button className="btn red sm" onClick={() => c.status === "published" ? correct(c, "delete") : act(c, "retracted")}>{c.status === "published" ? "הסר מכל הקבוצות" : "בטל פרסום"}</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
