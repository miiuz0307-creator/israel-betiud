"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, useRows } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

export default function Groups() {
  const me = useMe();
  const list = useRows<any>("distribution_groups", (q) => q.order("created_at", { ascending: true }));
  const [f, setF] = useState({ platform: "whatsapp", name: "", external_id: "", invite_link: "" });
  const [err, setErr] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault(); setErr(null);
    const { data, error } = await sb().from("distribution_groups").insert({ ...f, external_id: f.external_id || null, invite_link: f.invite_link || null }).select("id").single();
    if (error) return setErr(error.message.includes("duplicate") ? "הקבוצה הזו כבר קיימת" : error.message);
    logActivity("group_added", "distribution_groups", data.id, { title: f.name });
    setF({ ...f, name: "", external_id: "", invite_link: "" }); list.reload();
  }
  async function toggle(g: any) { await sb().from("distribution_groups").update({ active: !g.active }).eq("id", g.id); list.reload(); }

  const active = list.rows.filter((g) => g.active).length;
  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="grid g4">
        <div className="card stat accent"><div className="label">קבוצות פעילות</div><div className="value">{active} / 100</div></div>
        <div className="card stat"><div className="label">וואטסאפ</div><div className="value">{list.rows.filter((g) => g.platform === "whatsapp").length}</div></div>
        <div className="card stat"><div className="label">טלגרם</div><div className="value">{list.rows.filter((g) => g.platform === "telegram").length}</div></div>
      </div>
      <div className="note">ההפצה בפועל תופעל אחרי חיבור ובדיקה של מערכת ה-PUSH (Groupush) ובוט הטלגרם. עד אז הקבוצות נשמרות כאן ולא נשלח אליהן כלום.</div>
      {canEdit(me.role) && (
        <form className="card" onSubmit={add}>
          <h2>קבוצה חדשה</h2>
          {err && <div className="err">{err}</div>}
          <div className="row">
            <select className="input" style={{ width: 140 }} value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}><option value="whatsapp">וואטסאפ</option><option value="telegram">טלגרם</option></select>
            <input className="input grow" placeholder="שם הקבוצה" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
            <input className="input grow ltr" placeholder="מזהה במערכת ההפצה" value={f.external_id} onChange={(e) => setF({ ...f, external_id: e.target.value })} />
            <input className="input grow ltr" placeholder="קישור הצטרפות" value={f.invite_link} onChange={(e) => setF({ ...f, invite_link: e.target.value })} />
            <button className="btn red">הוסף</button>
          </div>
        </form>
      )}
      <div className="card">
        {list.rows.length === 0 ? <Empty title="עדיין אין קבוצות" /> : (
          <div className="table-wrap"><table><thead><tr><th>#</th><th>שם</th><th>פלטפורמה</th><th>מזהה</th><th>קישור הצטרפות</th><th>סטטוס</th></tr></thead>
            <tbody>{list.rows.map((g, i) => (
              <tr key={g.id}><td className="muted">{i + 1}</td><td style={{ fontWeight: 600 }}>{g.name}</td><td>{g.platform === "whatsapp" ? "וואטסאפ" : "טלגרם"}</td>
                <td className="ltr small">{g.external_id ?? "—"}</td>
                <td>{g.invite_link ? <a className="ltr small" href={g.invite_link} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>קישור ↗</a> : "—"}</td>
                <td><button className={`badge ${g.active ? "ok" : ""}`} style={{ border: 0, cursor: "pointer" }} disabled={!canEdit(me.role)} onClick={() => toggle(g)}>{g.active ? "פעילה" : "מושבתת"}</button></td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
