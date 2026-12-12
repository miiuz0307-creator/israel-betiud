"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows } from "@/components/ui";
import { useMe } from "@/components/Shell";
import ForecastCard, { BudgetCfg } from "@/components/Forecast";

const OPS: Record<string, string> = {
  triage: "סינון רלוונטיות (מודל זול)", transcribe: "תמלול", transcribe_video: "תמלול מתוך יוטיוב", extract_statements: "חילוץ ציטוטים מסרטון (מודל זול)",
  extract_protocol: "חילוץ ציטוטים מפרוטוקול (מודל זול)", compare_screen: "סינון השוואות (מודל זול)", compare: "אימות השוואה (Claude)",
  embed_statements: "חיפוש סמנטי", embed_votes: "הצבעות כנסת", embed: "חיפוש סמנטי",
};
const PIPE: Record<string, string> = { text: "הודעות", video: "סרטונים", discovery: "איתור היסטורי", shared: "משותף" };

export default function Costs() {
  const me = useMe();
  const isAdmin = me.role === "admin";
  const [b, setB] = useState<BudgetCfg | null>(null);
  const [engine, setEngine] = useState<any>(null);
  const [state, setState] = useState<any>(null);
  const [key, setKey] = useState(0);
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const usage = useRows<any>("ai_usage", (q) => q.gte("created_at", since).order("created_at", { ascending: false }).limit(3000), [key]);

  async function load() {
    const { data } = await sb().from("settings").select("key, value").in("key", ["budget", "engine", "engine_state"]);
    const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
    setB(v.budget); setEngine(v.engine); setState(v.engine_state);
  }
  useEffect(() => { load(); }, []);

  async function save(k: string, value: any, title: string) {
    const { error } = await sb().from("settings").update({ value, updated_at: new Date().toISOString() }).eq("key", k);
    if (error) return alert(error.message);
    await logActivity("settings_changed", "settings", k, { title });
    load(); setKey((x) => x + 1);
  }

  if (!b || !engine) return <div className="card">טוען…</div>;
  const rate = b.usd_ils;
  const ils = (u: number) => `₪${(u * rate).toFixed(u * rate < 1 ? 3 : 2)}`;
  const byKey = (k: (r: any) => string) => {
    const m = new Map<string, number>();
    for (const r of usage.rows) m.set(k(r), (m.get(k(r)) ?? 0) + Number(r.cost_usd ?? 0));
    return [...m.entries()].sort((a, c) => c[1] - a[1]);
  };
  const byDay = byKey((r) => new Date(r.created_at).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })).slice(0, 14);
  const maxDay = Math.max(0.0001, ...byDay.map((d) => d[1]));

  return (
    <div className="grid" style={{ gap: 20 }}>
      {state?.paused_reason && <div className="err"><strong>המנוע עצור:</strong> {state.paused_reason}. הוא יחזור לפעול לבד כשהתקציב יתפנה.</div>}
      <ForecastCard key={key} />

      {isAdmin && (
        <div className="card">
          <h2>תקציב כולל</h2>
          <div className="row">
            <div className="field"><label>תקציב חודשי לכל המערכת (₪)</label><input className="input" type="number" min="0" value={b.monthly_ils} onChange={(e) => setB({ ...b, monthly_ils: Number(e.target.value) })} /></div>
            <div className="field"><label>שער דולר לחישוב</label><input className="input" type="number" step="0.01" value={b.usd_ils} onChange={(e) => setB({ ...b, usd_ils: Number(e.target.value) })} /></div>
            <div className="field"><label>מקסימום ניתוחי סרטונים ביום</label><input className="input" type="number" min="0" value={engine.max_analyses_per_day} onChange={(e) => setEngine({ ...engine, max_analyses_per_day: Number(e.target.value) })} /></div>
          </div>
          <h2 style={{ fontSize: 14 }}>עלויות תשתית קבועות (לחודש, בדולרים)</h2>
          <table><tbody>{b.infra.map((x, i) => (
            <tr key={i}><td>{x.name}<div className="small muted">{x.basis}</div></td>
              <td style={{ width: 120 }}><input className="input ltr" type="number" step="0.5" value={x.usd_month} onChange={(e) => { const infra = [...b.infra]; infra[i] = { ...x, usd_month: Number(e.target.value) }; setB({ ...b, infra }); }} /></td></tr>
          ))}</tbody></table>
          <button className="btn" style={{ marginTop: 10 }} onClick={async () => { await save("budget", b, `תקציב: ₪${b.monthly_ils} לחודש`); await save("engine", engine, "מכסת ניתוחים"); }}>שמור</button>
          <p className="small muted" style={{ marginBottom: 0 }}>החלק של ה-AI הוא התקציב הכולל פחות עלות התשתית. המערכת מחלקת אותו לימי הפעילות שנשארו בחודש. לפני כל פעולה היא מעריכה כמה הפעולה תעלה, ואם התקרה היומית תיחצה, המשימה ממתינה ומגיעה אליך התראה. המנוע לא מפעיל שום שירות חדש בתשלום.</p>
        </div>
      )}

      <div className="grid g2">
        <div className="card">
          <h2>הוצאות AI – 14 הימים האחרונים</h2>
          {byDay.length === 0 ? <Empty title="עדיין אין שימוש ב-AI" /> : byDay.map(([d, v]) => (
            <div key={d} className="row" style={{ marginBottom: 6, flexWrap: "nowrap" }}>
              <span className="small" style={{ width: 80 }}>{d}</span>
              <div className="progress" style={{ flex: 1, height: 10 }}><div style={{ width: `${(v / maxDay) * 100}%` }} /></div>
              <span className="small ltr" style={{ width: 70, textAlign: "left" }}>{ils(v)}</span>
            </div>
          ))}
        </div>
        <div className="card">
          <h2>לפי קו ייצור (30 יום)</h2>
          {byKey((r) => PIPE[r.pipeline] ?? r.pipeline).length === 0 ? <Empty title="אין נתונים" /> : <table><tbody>{byKey((r) => PIPE[r.pipeline] ?? r.pipeline).map(([k, v]) => <tr key={k}><td>{k}</td><td className="ltr" style={{ textAlign: "left" }}>{ils(v)}</td></tr>)}</tbody></table>}
          <h2 style={{ marginTop: 16 }}>לפי פעולה</h2>
          <table><tbody>{byKey((r) => OPS[r.operation] ?? r.operation).map(([k, v]) => <tr key={k}><td>{k}</td><td className="ltr" style={{ textAlign: "left" }}>{ils(v)}</td></tr>)}</tbody></table>
        </div>
      </div>

      <div className="card">
        <h2>פעולות אחרונות</h2>
        {usage.rows.length === 0 ? <Empty title="אין פעולות" /> : (
          <div className="table-wrap"><table><thead><tr><th>זמן</th><th>פעולה</th><th>קו</th><th>מודל</th><th>עלות</th></tr></thead>
            <tbody>{usage.rows.slice(0, 50).map((r) => (
              <tr key={r.id}><td className="small muted">{fmtDate(r.created_at)}</td><td>{OPS[r.operation] ?? r.operation}</td><td className="small">{PIPE[r.pipeline] ?? r.pipeline}</td><td className="ltr small">{r.model}</td><td className="ltr">{r.cost_usd == null ? "?" : ils(Number(r.cost_usd))}</td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
