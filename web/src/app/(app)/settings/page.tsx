"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Status, fmtDate, useRows } from "@/components/ui";
import { useMe } from "@/components/Shell";

const WORKER_TESTED = ["ffmpeg", "webpush", "knesset"];
const NOT_BUILT = ["r2", "push", "whatsapp"];
const IN_CARD = ["telegram"];

export default function Settings() {
  const me = useMe();
  const isAdmin = me.role === "admin";
  const integ = useRows<any>("integrations", (q) => q.order("key"));
  const [busy, setBusy] = useState<string | null>(null);
  const [hours, setHours] = useState<any>(null);
  const [engine, setEngine] = useState<any>(null);
  const [cfg, setCfg] = useState<Record<string, any>>({});

  useEffect(() => {
    sb().from("settings").select("value").eq("key", "activity_hours").single().then(({ data }) => setHours(data?.value ?? null));
    sb().from("settings").select("value").eq("key", "engine").single().then(({ data }) => setEngine(data?.value ?? null));
    sb().from("settings").select("key, value").in("key", ["publishing", "knesset_protocols", "discovery", "data_cards", "content_mix", "distribution", "trial", "trial_publishing"]).then(({ data }) => setCfg(Object.fromEntries((data ?? []).map((r) => [r.key, r.value]))));
  }, []);

  async function test(key: string) {
    setBusy(key);
    const r = await fetch("/api/integrations/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    const j = await r.json();
    if (!r.ok) alert(j.error);
    setBusy(null); integ.reload();
  }

  async function saveHours() {
    const { error } = await sb().from("settings").update({ value: hours, updated_at: new Date().toISOString() }).eq("key", "activity_hours");
    if (error) alert(error.message); else { logActivity("settings_changed", "settings", "activity_hours", { title: "שעות פעילות" }); alert("נשמר"); }
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="card">
        <h2>חיבורים ושירותים</h2>
        <p className="small muted" style={{ marginTop: -6 }}>"נבדק ופעיל" מופיע רק אחרי בדיקה אמיתית מול השירות. מפתחות API נשמרים רק בשרת (במשתני הסביבה ב-Railway) ולא נחשפים בדפדפן.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>שירות</th><th>מה נדרש</th><th>מצב</th><th>בדיקה אחרונה</th><th></th></tr></thead>
          <tbody>{integ.rows.map((i) => (
            <tr key={i.key}>
              <td style={{ fontWeight: 600 }}>{i.display_name}</td>
              <td className="small muted">{i.requires}</td>
              <td><Status s={i.status} />{i.last_error && <div className="small" style={{ color: "var(--red)" }}>{i.last_error}</div>}</td>
              <td className="small muted">{fmtDate(i.last_tested_at)}</td>
              <td>{isAdmin && (
                WORKER_TESTED.includes(i.key) ? <span className="small muted">נבדק אוטומטית בהפעלת שרת העיבוד</span>
                : IN_CARD.includes(i.key) ? <span className="small muted">נבדק בכרטיס ההפצה למטה</span>
                : i.key === "push" ? <span className="small muted">נבדק בפרסום הראשון לקבוצת הניסוי</span>
                : NOT_BUILT.includes(i.key) ? <span className="small muted">לא בשימוש כרגע</span>
                : <button className="btn ghost sm" disabled={busy === i.key} onClick={() => test(i.key)}>{busy === i.key ? "בודק…" : "בדוק עכשיו"}</button>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      {engine && (
        <div className="card">
          <h2>מנוע אוטומטי</h2>
          <div className="row">
            <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!isAdmin} checked={engine.enabled} onChange={(e) => setEngine({ ...engine, enabled: e.target.checked })} /> מנוע פעיל (סריקה וניתוח ברקע)</label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!isAdmin} checked={engine.triage} onChange={(e) => setEngine({ ...engine, triage: e.target.checked })} /> סינון רלוונטיות זול לפני ניתוח</label>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!isAdmin} checked={engine.auto_render} onChange={(e) => setEngine({ ...engine, auto_render: e.target.checked })} /> עריכת וידאו אוטומטית (כשמותר)</label>
            <div className="field"><label>סף ודאות להשוואה (0–1)</label><input className="input" style={{ width: 110 }} type="number" step="0.05" min="0.5" max="1" disabled={!isAdmin} value={engine.min_confidence} onChange={(e) => setEngine({ ...engine, min_confidence: Number(e.target.value) })} /></div>
          </div>
          {isAdmin && <button className="btn" onClick={async () => { const { error } = await sb().from("settings").update({ value: engine, updated_at: new Date().toISOString() }).eq("key", "engine"); if (error) alert(error.message); else { logActivity("settings_changed", "settings", "engine", { title: "הגדרות מנוע" }); alert("נשמר"); } }}>שמור</button>}
          <p className="small muted" style={{ marginBottom: 0 }}>תקרות התקציב נמצאות ב"מרכז עלויות AI". כל השוואה שהמנוע מוצא נכנסת למרכז האישורים, ושום דבר לא מתפרסם בלי אישור אנושי.</p>
        </div>
      )}

      {cfg.distribution && (
        <div className="card">
          <h2>הפצה דרך Groupush</h2>
          <p className="small muted" style={{ marginTop: -6 }}>המערכת מפרסמת לקבוצת השליטה ({cfg.distribution.channel === "whatsapp" ? "וואטסאפ" : "טלגרם"}{cfg.distribution.control_title ? `: ${cfg.distribution.control_title}` : ""}), ו-Groupush מעתיק משם לקבוצות ההפצה. את הקבוצה בוחרים במסך "ניהול קבוצות". כל פרסום כולל קישור למקור, ופרסום בלי מקור נחסם.</p>
          <div className="row">
            {cfg.distribution.channel === "telegram" && <div className="field"><label>מזהה ערוץ השליטה בטלגרם</label><input className="input ltr" disabled={!isAdmin} value={cfg.distribution.control_chat_id ?? ""} onChange={(e) => setCfg({ ...cfg, distribution: { ...cfg.distribution, control_chat_id: e.target.value.trim() || null } })} /></div>}
            <div className="field"><label>שם קבוצת הניסוי</label><input className="input" disabled={!isAdmin} value={cfg.distribution.test_group_name ?? ""} onChange={(e) => setCfg({ ...cfg, distribution: { ...cfg.distribution, test_group_name: e.target.value } })} /></div>
            <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!isAdmin} checked={cfg.distribution.enabled} onChange={(e) => setCfg({ ...cfg, distribution: { ...cfg.distribution, enabled: e.target.checked } })} /> הפצה פעילה</label>
            {isAdmin && cfg.distribution.channel === "telegram" && <button className="btn ghost sm" onClick={async () => {
              const r = await fetch("/api/telegram", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: cfg.distribution.control_chat_id }) });
              const j = await r.json(); alert(r.ok ? `החיבור תקין ✅${j.title ? ` – נשלחה הודעת בדיקה לערוץ "${j.title}"` : ` – הבוט @${j.bot}`}` : j.error); integ.reload();
            }}>בדוק חיבור ושלח הודעת בדיקה</button>}
            {isAdmin && <button className="btn ghost sm" onClick={async () => {
              const r = await fetch("/api/test-items", { method: "POST" }); const j = await r.json();
              alert(r.ok ? `נוצרו ${j.ids.length} פריטי בדיקה. תקבל התראה לטלפון – לחץ עליה, אשר או "פרסם עכשיו".` : j.error);
            }}>צור פריטי בדיקה (הודעה + סרטון)</button>}
          </div>
          {cfg.trial && cfg.trial_publishing && (
            <div className="row">
              <div className="field"><label>תקרת הוצאות לניסוי (₪)</label><input className="input" style={{ width: 110 }} type="number" min="0" disabled={!isAdmin || cfg.trial.status === "running"} value={cfg.trial.max_ils} onChange={(e) => setCfg({ ...cfg, trial: { ...cfg.trial, max_ils: Number(e.target.value) } })} /></div>
              {(["day", "night"] as const).map((k) => (["messages", "videos"] as const).map((f) => (
                <div className="field" key={k + f}><label>ניסוי · {k === "day" ? "יום" : "לילה"} · {f === "messages" ? "הודעות" : "סרטונים"} לשעה</label>
                  <input className="input" style={{ width: 80 }} type="number" min="0" disabled={!isAdmin} value={cfg.trial_publishing[k][f]} onChange={(e) => setCfg({ ...cfg, trial_publishing: { ...cfg.trial_publishing, [k]: { ...cfg.trial_publishing[k], [f]: Number(e.target.value) } } })} /></div>
              )))}
            </div>
          )}
          {isAdmin && <button className="btn" onClick={async () => {
            for (const k of ["distribution", "trial", "trial_publishing"]) { const { error } = await sb().from("settings").update({ value: cfg[k], updated_at: new Date().toISOString() }).eq("key", k); if (error) return alert(error.message); }
            logActivity("settings_changed", "settings", "distribution", { title: "הגדרות הפצה וניסוי" }); alert("נשמר");
          }}>שמור</button>}
        </div>
      )}

      {cfg.publishing && (
        <div className="card">
          <h2>קצב פרסום</h2>
          <div className="row">
            <div className="field"><label>תחילת יום</label><input className="input" type="time" disabled={!isAdmin} value={cfg.publishing.day_start} onChange={(e) => setCfg({ ...cfg, publishing: { ...cfg.publishing, day_start: e.target.value } })} /></div>
            <div className="field"><label>סוף יום</label><input className="input" type="time" disabled={!isAdmin} value={cfg.publishing.day_end} onChange={(e) => setCfg({ ...cfg, publishing: { ...cfg.publishing, day_end: e.target.value } })} /></div>
            {(["day", "night"] as const).map((k) => (["messages", "videos"] as const).map((f) => (
              <div className="field" key={k + f}><label>{k === "day" ? "יום" : "לילה"} – {f === "messages" ? "הודעות" : "סרטונים"} לשעה</label>
                <input className="input" style={{ width: 90 }} type="number" min="0" disabled={!isAdmin} value={cfg.publishing[k][f]} onChange={(e) => setCfg({ ...cfg, publishing: { ...cfg.publishing, [k]: { ...cfg.publishing[k], [f]: Number(e.target.value) } } })} /></div>
            )))}
          </div>
          {cfg.content_mix && <>
            <h2 style={{ fontSize: 14 }}>תמהיל תוכן (% מהפרסומים)</h2>
            <div className="row">
              {Object.entries({ news: "חדשות ותיעוד אקטואלי", comparison: "השוואות מהעבר", promise: "הבטחות ועשייה", vote: "הצבעות רלוונטיות", archive: "ארכיון" }).map(([k, l]) => (
                <div className="field" key={k}><label>{l}</label><input className="input" style={{ width: 90 }} type="number" min="0" max="100" disabled={!isAdmin} value={cfg.content_mix.targets[k]} onChange={(e) => setCfg({ ...cfg, content_mix: { ...cfg.content_mix, targets: { ...cfg.content_mix.targets, [k]: Number(e.target.value) } } })} /></div>
              ))}
            </div>
            <div className="row">
              <div className="field"><label>תקרה להצבעות (%)</label><input className="input" style={{ width: 90 }} type="number" disabled={!isAdmin} value={cfg.content_mix.max_share.vote} onChange={(e) => setCfg({ ...cfg, content_mix: { ...cfg.content_mix, max_share: { ...cfg.content_mix.max_share, vote: Number(e.target.value) } } })} /></div>
              <div className="field"><label>תקרה לארכיון (%)</label><input className="input" style={{ width: 90 }} type="number" disabled={!isAdmin} value={cfg.content_mix.max_share.archive} onChange={(e) => setCfg({ ...cfg, content_mix: { ...cfg.content_mix, max_share: { ...cfg.content_mix.max_share, archive: Number(e.target.value) } } })} /></div>
              <div className="field"><label>לא יותר מ-X ברצף מאותו סוג</label><input className="input" style={{ width: 90 }} type="number" min="1" disabled={!isAdmin} value={cfg.content_mix.max_in_a_row} onChange={(e) => setCfg({ ...cfg, content_mix: { ...cfg.content_mix, max_in_a_row: Number(e.target.value) } })} /></div>
              <div className="field"><label>חסימת כפילויות (ימים)</label><input className="input" style={{ width: 90 }} type="number" min="1" disabled={!isAdmin} value={cfg.content_mix.dedupe_days} onChange={(e) => setCfg({ ...cfg, content_mix: { ...cfg.content_mix, dedupe_days: Number(e.target.value) } })} /></div>
            </div>
            <p className="small muted">משבצת שאין לה פריט מאושר שמתאים לתמהיל נשארת ריקה. המערכת לא ממלאת מכסות בתוכן חלש. אותו אירוע מזווית דומה לא נוצר שוב בתוך מספר הימים שהוגדר.</p>
          </>}
          <h2 style={{ fontSize: 14 }}>מקורות חינמיים ואיתור היסטורי</h2>
          <div className="row">
            {cfg.knesset_protocols && <>
              <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={!isAdmin} checked={cfg.knesset_protocols.enabled} onChange={(e) => setCfg({ ...cfg, knesset_protocols: { ...cfg.knesset_protocols, enabled: e.target.checked } })} /> פרוטוקולים של הכנסת (חינם)</label>
              <div className="field"><label>פרוטוקולים היסטוריים מתאריך</label><input className="input" type="date" disabled={!isAdmin} value={cfg.knesset_protocols.since} onChange={(e) => setCfg({ ...cfg, knesset_protocols: { ...cfg.knesset_protocols, since: e.target.value, committee_cursor: null, plenum_cursor: null } })} /></div>
            </>}
            {cfg.data_cards && <div className="field"><label>כרטיסי הצבעות ביום</label><input className="input" style={{ width: 90 }} type="number" min="0" disabled={!isAdmin} value={cfg.data_cards.per_day} onChange={(e) => setCfg({ ...cfg, data_cards: { ...cfg.data_cards, per_day: Number(e.target.value) } })} /></div>}
            {cfg.discovery && <div className="field"><label>חיפושי יוטיוב היסטוריים ביום (חינם עד 100)</label><input className="input" style={{ width: 90 }} type="number" min="0" max="90" disabled={!isAdmin} value={cfg.discovery.max_searches_per_day} onChange={(e) => setCfg({ ...cfg, discovery: { ...cfg.discovery, max_searches_per_day: Number(e.target.value) } })} /></div>}
          </div>
          {isAdmin && <button className="btn" onClick={async () => {
            for (const k of Object.keys(cfg).filter((x) => !["distribution", "trial", "trial_publishing"].includes(x))) { const { error } = await sb().from("settings").update({ value: cfg[k], updated_at: new Date().toISOString() }).eq("key", k); if (error) return alert(error.message); }
            logActivity("settings_changed", "settings", "publishing", { title: "קצב פרסום ומקורות" }); alert("נשמר");
          }}>שמור</button>}
        </div>
      )}

      {hours && (
        <div className="card">
          <h2>שעות פעילות, שבת וחג</h2>
          <div className="row">
            <div className="field"><label>מצב</label><select className="input" disabled={!isAdmin} value={hours.mode} onChange={(e) => setHours({ ...hours, mode: e.target.value })}><option value="24/6">24/6 – עצירה בשבת ובחג</option><option value="24/7">24/7</option></select></div>
            <div className="field"><label>עיר לזמני שבת</label><select className="input" disabled={!isAdmin} value={hours.city} onChange={(e) => setHours({ ...hours, city: e.target.value })}>{[["Jerusalem", "ירושלים"], ["Tel Aviv", "תל אביב"], ["Haifa", "חיפה"], ["Beer Sheva", "באר שבע"]].map(([c, h]) => <option key={c} value={c}>{h}</option>)}</select></div>
            <div className="field"><label>עצירה לפני הדלקת נרות (דקות)</label><input className="input" type="number" disabled={!isAdmin} value={hours.candle_minutes_before} onChange={(e) => setHours({ ...hours, candle_minutes_before: Number(e.target.value) })} /></div>
            <div className="field"><label>חידוש אחרי צאת שבת (דקות)</label><input className="input" type="number" disabled={!isAdmin} value={hours.havdalah_minutes_after} onChange={(e) => setHours({ ...hours, havdalah_minutes_after: Number(e.target.value) })} /></div>
          </div>
          {isAdmin && <button className="btn" onClick={saveHours}>שמור</button>}
          <p className="small muted" style={{ marginBottom: 0 }}>במצב 24/6 כל המנוע (סריקה, ניתוח ועריכה) נעצר מהדלקת נרות ועד צאת שבת או חג, וממשיך אוטומטית אחר כך.</p>
        </div>
      )}
    </div>
  );
}
