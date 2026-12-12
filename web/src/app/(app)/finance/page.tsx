"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, ils, useRows } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

export default function Finance() {
  const me = useMe();
  const month = new Date().toISOString().slice(0, 7);
  const [m, setM] = useState(month);
  const entries = useRows<any>("finance_entries", (q) => q.gte("occurred_on", `${m}-01`).lt("occurred_on", nextMonth(m)).order("occurred_on", { ascending: false }), [m]);
  const ai = useRows<any>("ai_usage", (q) => q.gte("created_at", `${m}-01`).lt("created_at", nextMonth(m)));
  const [f, setF] = useState({ kind: "income", category: "", amount_ils: "", description: "", occurred_on: new Date().toISOString().slice(0, 10) });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const { data: u } = await sb().auth.getUser();
    const { data, error } = await sb().from("finance_entries").insert({ ...f, amount_ils: Number(f.amount_ils), created_by: u.user?.id }).select("id").single();
    if (error) return alert(error.message);
    logActivity("finance_entry", "finance_entries", data.id, { title: `${f.kind === "income" ? "הכנסה" : "הוצאה"} ${f.amount_ils}₪` });
    setF({ ...f, category: "", amount_ils: "", description: "" }); entries.reload();
  }

  const inc = entries.rows.filter((r) => r.kind === "income").reduce((s, r) => s + Number(r.amount_ils), 0);
  const exp = entries.rows.filter((r) => r.kind === "expense").reduce((s, r) => s + Number(r.amount_ils), 0);
  const aiUsd = ai.rows.reduce((s, r) => s + Number(r.cost_usd ?? 0), 0);

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="row"><label className="small muted">חודש:</label><input className="input" style={{ width: 170 }} type="month" value={m} onChange={(e) => setM(e.target.value)} /></div>
      <div className="grid g4">
        <div className="card stat"><div className="label">הכנסות</div><div className="value" style={{ color: "var(--ok)" }}>{ils(inc)}</div></div>
        <div className="card stat"><div className="label">הוצאות</div><div className="value" style={{ color: "var(--red)" }}>{ils(exp)}</div></div>
        <div className="card stat accent"><div className="label">מאזן</div><div className="value">{ils(inc - exp)}</div></div>
        <div className="card stat"><div className="label">עלות AI (נמדדה בפועל)</div><div className="value ltr">${aiUsd.toFixed(2)}</div></div>
      </div>
      {canEdit(me.role) && (
        <form className="card row" onSubmit={add}>
          <select className="input" style={{ width: 120 }} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="income">הכנסה</option><option value="expense">הוצאה</option></select>
          <input className="input grow" placeholder="קטגוריה (פרסום, שרתים, AI…)" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} required />
          <input className="input" style={{ width: 120 }} type="number" min="0" step="0.01" placeholder="סכום ₪" value={f.amount_ils} onChange={(e) => setF({ ...f, amount_ils: e.target.value })} required />
          <input className="input grow" placeholder="תיאור" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          <input className="input" type="date" value={f.occurred_on} onChange={(e) => setF({ ...f, occurred_on: e.target.value })} />
          <button className="btn red">הוסף</button>
        </form>
      )}
      <div className="card">{entries.rows.length === 0 ? <Empty title="אין רישומים בחודש הזה" /> : (
        <div className="table-wrap"><table><thead><tr><th>תאריך</th><th>סוג</th><th>קטגוריה</th><th>תיאור</th><th>סכום</th></tr></thead>
          <tbody>{entries.rows.map((r) => (
            <tr key={r.id}><td>{new Date(r.occurred_on).toLocaleDateString("he-IL")}</td><td><span className={`badge ${r.kind === "income" ? "ok" : "red"}`}>{r.kind === "income" ? "הכנסה" : "הוצאה"}</span></td><td>{r.category}</td><td>{r.description}</td><td style={{ fontWeight: 600 }}>{ils(r.amount_ils)}</td></tr>
          ))}</tbody></table></div>
      )}</div>
    </div>
  );
}

function nextMonth(m: string) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo, 1));
  return d.toISOString().slice(0, 10);
}
