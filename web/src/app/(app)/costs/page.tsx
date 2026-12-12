"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows } from "@/components/ui";
import { useMe } from "@/components/Shell";

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const OPS: Record<string, string> = { triage: "סינון רלוונטיות", transcribe: "תמלול", transcribe_video: "תמלול מתוך יוטיוב", extract_statements: "חילוץ ציטוטים", compare: "השוואת התבטאויות", embed_statements: "חיפוש סמנטי", embed_votes: "הצבעות כנסת", embed: "חיפוש סמנטי" };

export default function Costs() {
  const me = useMe();
  const isAdmin = me.role === "admin";
  const [budget, setBudget] = useState<any>(null);
  const [engine, setEngine] = useState<any>(null);
  const [state, setState] = useState<any>(null);
  const [spend, setSpend] = useState({ today: 0, month: 0 });
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const usage = useRows<any>("ai_usage", (q) => q.gte("created_at", since).order("created_at", { ascending: false }).limit(2000));

  async function load() {
    const { data } = await sb().from("settings").select("key, value").in("key", ["ai_budget", "engine", "engine_state"]);
    const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
    setBudget(v.ai_budget); setEngine(v.engine); setState(v.engine_state);
    const { data: s } = await sb().rpc("ai_spend");
    const row = Array.isArray(s) ? s[0] : s;
    setSpend({ today: Number(row?.today_usd ?? 0), month: Number(row?.month_usd ?? 0) });
  }
  useEffect(() => { load(); }, []);

  async function save(key: string, value: any, title: string) {
    const { error } = await sb().from("settings").update({ value, updated_at: new Date().toISOString() }).eq("key", key);
    if (error) return alert(error.message);
    await logActivity("settings_changed", "settings", key, { title });
    load();
  }

  if (!budget) return <div className="card">טוען…</div>;
  const pctDay = Math.min(100, (spend.today / budget.daily_usd) * 100), pctMonth = Math.min(100, (spend.month / budget.monthly_usd) * 100);

  const byKey = (k: (r: any) => string) => {
    const m = new Map<string, number>();
    for (const r of usage.rows) m.set(k(r), (m.get(k(r)) ?? 0) + Number(r.cost_usd ?? 0));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const byDay = byKey((r) => new Date(r.created_at).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })).slice(0, 14);
  const maxDay = Math.max(0.0001, ...byDay.map((d) => d[1]));

  return (
    <div className="grid" style={{ gap: 20 }}>
      {state?.paused_reason && <div className="err"><strong>המנוע עצור:</strong> {state.paused_reason}. הוא יחזור לפעול אוטומטית כשהתקציב יתפנה (מחר או בחודש הבא), או אם תגדיל את התקרה.</div>}
      <div className="grid g4">
        <div className="card stat accent"><div className="label">היום</div><div className="value ltr">{usd(spend.today)}</div>
          <div className="progress" style={{ marginTop: 8 }}><div style={{ width: `${pctDay}%` }} /></div><div className="small muted">מתוך {usd(budget.daily_usd)}</div></div>
        <div className="card stat"><div className="label">החודש</div><div className="value ltr">{usd(spend.month)}</div>
          <div className="progress" style={{ marginTop: 8 }}><div style={{ width: `${pctMonth}%` }} /></div><div className="small muted">מתוך {usd(budget.monthly_usd)}</div></div>
        <div className="card stat"><div className="label">מצב המנוע</div><div className="value" style={{ fontSize: 22 }}>{!engine?.enabled ? "כבוי" : state?.paused_reason ? "עצור (תקציב)" : "פעיל"}</div>
          {isAdmin && <button className={`btn sm ${engine?.enabled ? "ghost" : "red"}`} style={{ marginTop: 8 }} onClick={() => save("engine", { ...engine, enabled: !engine.enabled }, engine.enabled ? "המנוע כובה" : "המנוע הופעל")}>{engine?.enabled ? "כבה מנוע" : "הפעל מנוע"}</button>}
        </div>
      </div>

      {isAdmin && (
        <div className="card">
          <h2>תקרות</h2>
          <div className="row">
            <div className="field"><label>תקרה יומית ($)</label><input className="input" type="number" min="0" step="0.5" value={budget.daily_usd} onChange={(e) => setBudget({ ...budget, daily_usd: Number(e.target.value) })} /></div>
            <div className="field"><label>תקרה חודשית ($)</label><input className="input" type="number" min="0" step="1" value={budget.monthly_usd} onChange={(e) => setBudget({ ...budget, monthly_usd: Number(e.target.value) })} /></div>
            <div className="field"><label>התראה בניצול של (%)</label><input className="input" type="number" min="10" max="100" value={budget.alert_at_pct} onChange={(e) => setBudget({ ...budget, alert_at_pct: Number(e.target.value) })} /></div>
            <div className="field"><label>מקסימום ניתוחים ביום</label><input className="input" type="number" min="0" value={engine.max_analyses_per_day} onChange={(e) => setEngine({ ...engine, max_analyses_per_day: Number(e.target.value) })} /></div>
          </div>
          <button className="btn" onClick={async () => { await save("ai_budget", budget, `תקרות: $${budget.daily_usd} ליום, $${budget.monthly_usd} לחודש`); await save("engine", engine, "מכסת ניתוחים יומית"); }}>שמור</button>
          <p className="small muted" style={{ marginBottom: 0 }}>לפני כל פעולת AI המערכת מעריכה את העלות שלה. אם הפעולה תחצה את התקרה, היא לא תתבצע: המשימה ממתינה והמנוע נעצר עם התראה. עלויות מחושבות לפי מחירון הספקים שנשמר במערכת. כדאי להגדיר בנוסף מגבלת הוצאה בחשבון של כל ספק.</p>
        </div>
      )}

      <div className="grid g2">
        <div className="card">
          <h2>14 הימים האחרונים</h2>
          {byDay.length === 0 ? <Empty title="עדיין אין שימוש ב-AI" /> : byDay.map(([d, v]) => (
            <div key={d} className="row" style={{ marginBottom: 6, flexWrap: "nowrap" }}>
              <span className="small" style={{ width: 80 }}>{d}</span>
              <div className="progress" style={{ flex: 1, height: 10 }}><div style={{ width: `${(v / maxDay) * 100}%` }} /></div>
              <span className="small ltr" style={{ width: 70, textAlign: "left" }}>{usd(v)}</span>
            </div>
          ))}
        </div>
        <div className="card">
          <h2>לפי פעולה (30 יום)</h2>
          {byKey((r) => OPS[r.operation] ?? r.operation).length === 0 ? <Empty title="אין נתונים" /> : (
            <table><tbody>{byKey((r) => OPS[r.operation] ?? r.operation).map(([k, v]) => <tr key={k}><td>{k}</td><td className="ltr" style={{ textAlign: "left" }}>{usd(v)}</td></tr>)}</tbody></table>
          )}
          <h2 style={{ marginTop: 16 }}>לפי מודל</h2>
          <table><tbody>{byKey((r) => r.model ?? r.provider).map(([k, v]) => <tr key={k}><td className="ltr">{k}</td><td className="ltr" style={{ textAlign: "left" }}>{usd(v)}</td></tr>)}</tbody></table>
        </div>
      </div>

      <div className="card">
        <h2>פעולות אחרונות</h2>
        {usage.rows.length === 0 ? <Empty title="אין פעולות" /> : (
          <div className="table-wrap"><table><thead><tr><th>זמן</th><th>פעולה</th><th>מודל</th><th>קלט</th><th>פלט</th><th>עלות</th></tr></thead>
            <tbody>{usage.rows.slice(0, 50).map((r) => (
              <tr key={r.id}><td className="small muted">{fmtDate(r.created_at)}</td><td>{OPS[r.operation] ?? r.operation}</td><td className="ltr small">{r.model}</td>
                <td className="ltr small">{Math.round(r.input_units ?? 0).toLocaleString()}</td><td className="ltr small">{Math.round(r.output_units ?? 0).toLocaleString()}</td><td className="ltr">{r.cost_usd == null ? "?" : usd(Number(r.cost_usd))}</td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
