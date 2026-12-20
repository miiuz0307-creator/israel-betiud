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
  const [prefill, setPrefill] = useState<any>(null);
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
      {me.role === "admin" && <LineCard />}
      <Stories canAct={canEdit(me.role)} onUse={(st) => { setPrefill(st); setTimeout(() => document.getElementById("rp-form")?.scrollIntoView({ behavior: "smooth" }), 50); }} />
      {canEdit(me.role) && <RpForm key={prefill?.id ?? "new"} prefill={prefill} onDone={() => { pending.reload(); setPrefill(null); }} />}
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

function RpForm({ onDone, prefill }: { onDone: () => void; prefill?: any }) {
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({
    headline: prefill?.headline ?? "", headline_red: prefill?.headline_red ?? "", subtitle: prefill?.subtitle ?? "", still_seconds: "15",
    event_date: prefill?.event_date ?? "", location: prefill?.location ?? "", credit: prefill ? (prefill.sources ?? []).map((x: any) => x.outlet).slice(0, 2).join(", ") : "",
    source_url: prefill?.sources?.[0]?.url ?? "", caption: prefill?.caption ?? "", trim_start: "", trim_end: "", basis: "own", basis_note: "", historical: false,
  });
  const [ai, setAi] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const up = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    if (!ai && !file) return setErr("בחר קובץ, או סמן איור AI");
    if (ai && aiPrompt.trim().length < 8) return setErr("תאר במילים מה האיור יראה (סמלי, בלי אנשים אמיתיים)");
    if (file && file.size > MAX_BYTES) return setErr("הקובץ גדול מ-50MB");
    if (!f.headline.trim() || !f.credit.trim()) return setErr("חובה כותרת וקרדיט / מקור");
    const isImg = ai || !!file?.type.startsWith("image/");
    if (!ai && !ok) return setErr("צריך לאשר שיש לך זכות להשתמש בסרטון");
    setBusy(true);
    try {
      const { data: u } = await sb().auth.getUser();
      const req = {
        brand: "right_protests", headline: f.headline.trim(), headline_red: f.headline_red.trim() || null, subtitle: f.subtitle.trim() || null, still_seconds: Number(f.still_seconds) || 15, event_date: f.event_date || null, location: f.location.trim() || null,
        credit: f.credit.trim(), source_url: f.source_url.trim() || null, caption: f.caption.trim() || null,
        trim_start: f.trim_start ? Number(f.trim_start) : null, trim_end: f.trim_end ? Number(f.trim_end) : null,
        rights_basis: ai ? "איור AI" : `${BASIS[f.basis]}${f.basis_note ? ` – ${f.basis_note}` : ""}`, historical: f.historical,
        ai_prompt: ai ? aiPrompt.trim() : null, story_id: prefill?.id ?? null,
      };
      setStep("יוצר רשומה…");
      const { data: m, error } = await sb().from("media_items").insert({
        title: `הפגנות הימין: ${req.headline}`.slice(0, 300), kind: isImg ? "image" : "video", mime: file?.type || null, size_bytes: file?.size ?? null,
        rights: f.basis === "licensed" ? "licensed" : "authorized", rights_notes: req.rights_basis, editable: true,
        published_at: f.event_date ? new Date(f.event_date).toISOString() : null, original_url: null,
        analysis_status: "none", created_by: u.user?.id, brand_request: req, metadata: { original_filename: file?.name ?? null },
      }).select("id").single();
      if (error || !m) throw new Error(error?.message);
      if (ai || !file) {
        setStep("שולח ליצירת איור…");
        const r0 = await fetch("/api/rp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "illustrate", mediaId: m.id }) });
        if (!r0.ok) throw new Error((await r0.json()).error);
        await logActivity("rp_uploaded", "media_items", m.id, { title: req.headline });
        onDone(); return;
      }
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
    <form className="card" id="rp-form" onSubmit={submit}>
      <h2><Icon name="upload" /> {prefill ? `פוסט מהסיפור: ${prefill.title}` : "סרטון חדש להפגנות הימין"}</h2>
      <label className="row small"><input type="checkbox" checked={ai} onChange={(e) => setAi(e.target.checked)} /> אין לי תיעוד – צור איור AI (כ-₪0.15, יסומן &quot;איור AI – לא תיעוד&quot;)</label>
      {ai ? <div className="field"><label>מה האיור יראה</label><input className="input" value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} placeholder="סמלי בלבד, למשל: מגפון ודגלי ישראל ברחוב לילי" /></div>
        : <div className="field"><label>סרטון או תמונה (עד 50MB)</label><input ref={ref} className="input" type="file" accept="video/*,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>}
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
      {!ai && <label className="row small" style={{ marginBottom: 10 }}><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> אני מאשר שמותר לי להשתמש בסרטון הזה. קרדיט לבד לא מספיק.</label>}
      {err && <div className="err" style={{ marginBottom: 8 }}>{err}</div>}
      <button className="btn" disabled={busy}>{busy ? step || "…" : "העלה וערוך"}</button>
    </form>
  );
}

function Stories({ canAct, onUse }: { canAct: boolean; onUse: (s: any) => void }) {
  const st = useRows<any>("rp_stories", (q) => q.eq("status", "review").order("created_at", { ascending: false }).limit(20));
  useEffect(() => {
    const ch = sb().channel("rp_stories").on("postgres_changes", { event: "*", schema: "public", table: "rp_stories" }, () => st.reload()).subscribe();
    return () => { sb().removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!st.rows.length) return null;
  return (
    <div className="card">
      <h2>סיפורים שנמצאו – לבדיקה שלך</h2>
      {st.rows.map((x) => (
        <div key={x.id} style={{ borderTop: "1px solid var(--line, #ddd)", paddingTop: 10, marginTop: 10 }}>
          <div className="row" style={{ justifyContent: "space-between" }}><b>{x.title}</b><span className="small muted">{x.event_date ? fmtDate(x.event_date) : "תאריך לא ודאי"}{x.location ? ` · ${x.location}` : ""}</span></div>
          <div style={{ margin: "6px 0" }}><span className="badge red">{x.headline}</span> {x.headline_red && <span className="badge">{x.headline_red}</span>} <span className="small">{x.subtitle}</span></div>
          <ul className="small" style={{ margin: "4px 0", paddingInlineStart: 18 }}>
            {(x.facts ?? []).map((f: any, i: number) => <li key={i}><span className={`badge ${f.kind === "fact" ? "ok" : "warn"}`}>{f.kind === "fact" ? "עובדה מאומתת" : `טענה${f.by ? ` – ${f.by}` : ""}`}</span> {f.text}</li>)}
          </ul>
          <div className="small">מקורות: {(x.sources ?? []).map((s: any) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer" style={{ marginInlineEnd: 8 }}>{s.outlet}</a>)}</div>
          {x.checks?.conflicts && <div className="small warn">סתירות: {x.checks.conflicts}</div>}
          {x.checks?.quote_dropped && <div className="small muted">ציטוט הוסר – לא נמצא מילה במילה במקור</div>}
          <div className="small muted">תיעוד: {x.visual?.kind === "official_free" ? <>מקור רשמי חופשי – <a href={x.visual.url} target="_blank" rel="noreferrer">{x.visual.note || "קישור"}</a></> : (x.visual?.note || "צריך תיעוד שיש לך זכות עליו")}</div>
          {canAct && <div className="row" style={{ marginTop: 6 }}>
            <button className="btn sm" onClick={() => onUse(x)}>הכן פוסט מזה</button>
            <button className="btn ghost sm" onClick={async () => { await sb().from("rp_stories").update({ status: "rejected" }).eq("id", x.id); st.reload(); }}>✕ לא רלוונטי</button>
          </div>}
        </div>
      ))}
    </div>
  );
}

/** Admin: on/off, monthly cap, actual spend, run now, API keys (write-only). */
function LineCard() {
  const [cfg, setCfg] = useState<any>(null);
  const [spent, setSpent] = useState(0);
  const [rate, setRate] = useState(3.35);
  const [keys, setKeys] = useState<any[]>([]);
  const [k, setK] = useState({ ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" });
  const [msg, setMsg] = useState<string | null>(null);
  async function load() {
    const { data } = await sb().from("settings").select("key, value").in("key", ["rp_engine", "budget"]);
    setCfg(data?.find((d) => d.key === "rp_engine")?.value); setRate((data?.find((d) => d.key === "budget")?.value as any)?.usd_ils ?? 3.35);
    const from = new Date(); from.setDate(1); from.setHours(0, 0, 0, 0);
    const { data: u } = await sb().from("ai_usage").select("cost_usd").like("operation", "rp_%").gte("created_at", from.toISOString());
    setSpent((u ?? []).reduce((a, r: any) => a + Number(r.cost_usd ?? 0), 0));
    const { data: ks } = await sb().rpc("secret_status"); setKeys(ks ?? []);
  }
  useEffect(() => { load(); }, []);
  if (!cfg) return null;
  async function save(patch: any) {
    const v = { ...cfg, ...patch };
    const { error } = await sb().from("settings").update({ value: v }).eq("key", "rp_engine");
    if (error) return setMsg(error.message);
    setCfg(v); logActivity("rp_settings", "settings", null as any, { title: `הפגנות הימין: ${v.enabled ? "פעיל" : "כבוי"}, תקרה ₪${v.month_cap_ils}` });
  }
  async function saveKey(name: "ANTHROPIC_API_KEY" | "OPENAI_API_KEY") {
    const { error } = await sb().rpc("set_secret", { p_name: name, p_value: k[name] });
    setMsg(error ? error.message : "המפתח נשמר בשרת. הוא לא יוצג שוב."); setK({ ...k, [name]: "" }); load();
  }
  async function runNow() {
    const r = await fetch("/api/rp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "research" }) });
    setMsg(r.ok ? "המחקר הופעל – תוך כדקה תקבל התראה אם נמצא סיפור" : (await r.json()).error);
  }
  const has = (n: string) => keys.find((x) => x.name === n);
  return (
    <div className="card">
      <h2>מנוע המחקר והעיצוב</h2>
      <div className="row" style={{ gap: 16 }}>
        <label className="row"><input type="checkbox" checked={!!cfg.enabled} onChange={(e) => save({ enabled: e.target.checked })} /> מחקר אוטומטי {cfg.research_per_day} פעמים ביום (09:17, 17:17, לא בשבת)</label>
        <label className="row small">תקרה חודשית ₪ <input className="input" style={{ width: 80 }} type="number" min={0} value={cfg.month_cap_ils} onChange={(e) => setCfg({ ...cfg, month_cap_ils: Number(e.target.value) })} onBlur={() => save({})} /></label>
        <span className="badge">הוצאה בפועל החודש: ₪{(spent * rate).toFixed(2)}</span>
      </div>
      <p className="small muted">הערכה: מחקר אחד ≈ ₪0.5–1 (Claude + עד {cfg.max_searches} חיפושים). איור AI ≈ ₪0.15. בקצב של 2 מחקרים ביום ו-1 איור ביום ≈ ₪35–60 בחודש. בהגעה לתקרה הכל נעצר ותקבל התראה. כפתור עצירת החירום עוצר גם את זה.</p>
      <div className="field" style={{ marginTop: 8 }}><label>ערוצי טלגרם ציבוריים למעקב (מופרדים בפסיק)</label>
        <input className="input" defaultValue={(cfg.telegram_channels ?? []).join(", ")} placeholder="@channel1, @channel2" onBlur={(e) => save({ telegram_channels: e.target.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) })} /></div>
      <div className="row" style={{ gap: 8, marginTop: 8 }}>
        {(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"] as const).map((n) => (
          <div key={n} className="field" style={{ flex: 1, minWidth: 240 }}>
            <label>{n === "ANTHROPIC_API_KEY" ? "מפתח Claude (מחקר)" : "מפתח OpenAI (איורים)"} {has(n) ? <span className="badge ok">שמור · …{has(n).last4}</span> : <span className="badge warn">חסר</span>}</label>
            <div className="row"><input className="input" type="password" autoComplete="off" value={k[n]} onChange={(e) => setK({ ...k, [n]: e.target.value })} placeholder="הדבק כאן – לא בצ׳אט" />
              <button className="btn sm" disabled={k[n].length < 20} onClick={() => saveKey(n)}>שמור</button></div>
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn" disabled={!has("ANTHROPIC_API_KEY")} onClick={runNow}>חפש סיפור עכשיו</button>
        {msg && <span className="small">{msg}</span>}
      </div>
    </div>
  );
}
