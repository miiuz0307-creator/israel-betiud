"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, useRows } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";
import WaLink from "@/components/WaLink";

export default function Groups() {
  const me = useMe();
  const list = useRows<any>("distribution_groups", (q) => q.order("created_at", { ascending: true }));
  const chats = useRows<any>("tg_chats", (q) => q.order("updated_at", { ascending: false }));
  const [dist, setDist] = useState<any>(null);
  useEffect(() => { sb().from("settings").select("value").eq("key", "distribution").single().then(({ data }) => setDist(data?.value)); }, []);
  async function useAsControl(c: any) {
    if (!confirm(`להגדיר את "${c.title}" כערוץ השליטה של Groupush?`)) return;
    const value = { ...dist, control_chat_id: c.chat_id, control_title: c.title };
    const { error } = await sb().from("settings").update({ value, updated_at: new Date().toISOString() }).eq("key", "distribution");
    if (error) return alert(error.message);
    setDist(value); logActivity("settings_changed", "settings", "distribution", { title: `ערוץ שליטה: ${c.title}` });
  }
  async function addDirect(c: any) {
    const { error } = await sb().from("distribution_groups").upsert({ platform: "telegram", external_id: c.chat_id, name: c.title ?? c.chat_id, mode: "telegram_direct", active: true }, { onConflict: "platform,external_id" });
    if (error) return alert(error.message);
    logActivity("group_added", "distribution_groups", c.chat_id, { title: `${c.title} (טלגרם ישיר)` }); list.reload();
  }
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
      <WaLink isAdmin={me.role === "admin"} />
      <div className="card">
        <h2>טלגרם – צ'אטים שבוט הפרסום צורף אליהם</h2>
        <p className="small muted" style={{ marginTop: -6 }}>כל ערוץ או קבוצה שמוסיפים אליהם את הבוט מופיעים כאן לבד תוך כחצי דקה. אין צורך להעתיק מזהים.</p>
        {chats.rows.length === 0 ? <Empty title="הבוט עדיין לא צורף לאף ערוץ או קבוצה" text="הוסף את הבוט כמנהל בערוץ השליטה או בקבוצה, והם יופיעו כאן." /> : (
          <div className="table-wrap"><table><thead><tr><th>שם</th><th>סוג</th><th>מצב הבוט</th><th></th></tr></thead>
            <tbody>{chats.rows.map((c) => {
              const isControl = dist?.control_chat_id === c.chat_id;
              const isDirect = list.rows.some((g) => g.external_id === c.chat_id && g.mode === "telegram_direct");
              return (
                <tr key={c.chat_id}><td style={{ fontWeight: 600 }}>{c.title}{isControl && <span className="badge ok" style={{ marginInlineStart: 6 }}>ערוץ השליטה</span>}{isDirect && <span className="badge ok" style={{ marginInlineStart: 6 }}>הפצה ישירה</span>}</td>
                  <td>{c.type === "channel" ? "ערוץ" : "קבוצה"}</td>
                  <td><span className={`badge ${c.bot_status === "administrator" ? "ok" : "warn"}`}>{c.bot_status === "administrator" ? "מנהל" : c.bot_status === "left" || c.bot_status === "kicked" ? "הוסר" : "חבר – צריך הרשאת מנהל"}</span></td>
                  <td className="row" style={{ flexWrap: "nowrap" }}>{me.role === "admin" && c.bot_status === "administrator" && <>
                    {!isControl && <button className="btn sm" onClick={() => useAsControl(c)}>הגדר כערוץ שליטה</button>}
                    {!isDirect && !isControl && <button className="btn ghost sm" onClick={() => addDirect(c)}>הוסף כקבוצת הפצה ישירה</button>}
                  </>}</td></tr>
              );
            })}</tbody></table></div>
        )}
        <p className="small muted" style={{ marginBottom: 0 }}>קבוצות וואטסאפ מצרפים ב-Groupush: מוסיפים אותן כיעד במסלול שיוצא מערוץ השליטה, ומה שמתפרסם בערוץ מועתק אליהן. קבוצת טלגרם אפשר לחבר גם ישירות: מוסיפים את הבוט כמנהל ולוחצים "הוסף כקבוצת הפצה ישירה".</p>
      </div>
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
          <div className="table-wrap"><table><thead><tr><th>#</th><th>שם</th><th>פלטפורמה</th><th>אופן הפצה</th><th>קישור הצטרפות</th><th>סטטוס</th></tr></thead>
            <tbody>{list.rows.map((g, i) => (
              <tr key={g.id}><td className="muted">{i + 1}</td><td style={{ fontWeight: 600 }}>{g.name}</td><td>{g.platform === "whatsapp" ? "וואטסאפ" : "טלגרם"}</td>
                <td className="small">{g.mode === "control" ? "ערוץ שליטה (Groupush)" : g.mode === "telegram_direct" ? "טלגרם – ישיר" : "דרך Groupush"}</td>
                <td>{g.invite_link ? <a className="ltr small" href={g.invite_link} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>קישור ↗</a> : "—"}</td>
                <td><button className={`badge ${g.active ? "ok" : ""}`} style={{ border: 0, cursor: "pointer" }} disabled={!canEdit(me.role)} onClick={() => toggle(g)}>{g.active ? "פעילה" : "מושבתת"}</button></td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
