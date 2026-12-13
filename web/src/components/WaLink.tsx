"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty } from "./ui";

/** Link the system's own WhatsApp number and choose the Groupush control group. */
export default function WaLink({ isAdmin }: { isAdmin: boolean }) {
  const [link, setLink] = useState<any>(null);
  const [groups, setGroups] = useState<any[]>([]);
  const [dist, setDist] = useState<any>(null);
  const [phone, setPhone] = useState("");

  async function load() {
    const [{ data: l }, { data: g }, { data: d }] = await Promise.all([
      sb().from("settings").select("value").eq("key", "wa_link").single(),
      sb().from("wa_groups").select("*").order("subject"),
      sb().from("settings").select("value").eq("key", "distribution").single(),
    ]);
    setLink(l?.value); setGroups(g ?? []); setDist(d?.value);
  }
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, []);

  async function request(action: string, extra: Record<string, unknown> = {}) {
    const { error } = await sb().from("settings").update({ value: { action, ...extra }, updated_at: new Date().toISOString() }).eq("key", "wa_link_request");
    if (error) alert(error.message);
  }
  async function setControl(g: any) {
    if (!confirm(`להגדיר את "${g.subject}" כקבוצת השליטה של Groupush? כל פרסום מאושר יישלח אליה.`)) return;
    const value = { ...dist, channel: "whatsapp", control_jid: g.jid, control_title: g.subject };
    const { error } = await sb().from("settings").update({ value, updated_at: new Date().toISOString() }).eq("key", "distribution");
    if (error) return alert(error.message);
    logActivity("settings_changed", "settings", "distribution", { title: `קבוצת שליטה בוואטסאפ: ${g.subject}` }); load();
  }

  const st = link?.status ?? "disconnected";
  return (
    <div className="card">
      <h2>וואטסאפ – מספר הפרסום של המערכת</h2>
      <p className="small muted" style={{ marginTop: -6 }}>המספר הזה מפרסם רק לקבוצת השליטה, ו-Groupush מעתיק משם לקבוצות ההפצה. זה חיבור לא רשמי (מכשיר מקושר), ולכן יש סיכון שהמספר ייחסם. כדאי להשתמש במספר נפרד ולא במספר האישי.</p>
      {st === "connected" && <div className="note" style={{ marginBottom: 10 }}>✅ מחובר{link.me ? <> · <span className="ltr">+{link.me}</span></> : null}{link.name ? ` · ${link.name}` : ""}</div>}
      {st === "qr" && link.qr && (
        <div style={{ textAlign: "center", marginBottom: 10 }}>
          <img src={link.qr} alt="QR" style={{ width: 260, height: 260, background: "#fff", padding: 8, borderRadius: 12 }} />
          <p className="small">במכשיר של מספר המערכת: וואטסאפ ← הגדרות ← מכשירים מקושרים ← קישור מכשיר ← סריקת הקוד. הקוד מתחלף כל כמה שניות.</p>
        </div>
      )}
      {st === "pairing" && link.pairing_code && (
        <div style={{ textAlign: "center", marginBottom: 10 }}>
          <div className="ltr" style={{ fontSize: 34, fontWeight: 800, letterSpacing: 4 }}>{link.pairing_code}</div>
          <p className="small">במכשיר של מספר המערכת: וואטסאפ ← הגדרות ← מכשירים מקושרים ← קישור מכשיר ← "קישור באמצעות מספר טלפון" ← הקלד את הקוד.</p>
        </div>
      )}
      {st === "logged_out" && <div className="err">המספר נותק מהטלפון. אפשר לקשר אותו מחדש.</div>}
      {st === "error" && <div className="err">{link.error}</div>}
      {isAdmin && st !== "connected" && (
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn" onClick={() => request("qr")}>קישור בסריקת QR</button>
          <input className="input ltr" style={{ width: 170 }} placeholder="9725XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <button className="btn ghost" disabled={phone.replace(/\D/g, "").length < 11} onClick={() => request("pair", { phone })}>קישור בקוד צימוד</button>
          <span className="small muted">קוד צימוד נוח כשהמספר נמצא באותו טלפון.</span>
        </div>
      )}
      {st === "connected" && (
        <>
          <h2 style={{ fontSize: 14 }}>הקבוצות של המספר</h2>
          {groups.length === 0 ? <Empty title="אין קבוצות" text="צור קבוצת שליטה בוואטסאפ וצרף אליה את מספר המערכת ואת המספר שמחובר ל-Groupush." /> : (
            <div className="table-wrap"><table><tbody>{groups.map((g) => (
              <tr key={g.jid}><td style={{ fontWeight: 600 }}>{g.subject}{dist?.control_jid === g.jid && <span className="badge ok" style={{ marginInlineStart: 6 }}>קבוצת השליטה</span>}</td>
                <td className="small">{g.participants ?? "—"} משתתפים</td>
                <td>{isAdmin && dist?.control_jid !== g.jid && <button className="btn sm" onClick={() => setControl(g)}>הגדר כקבוצת השליטה</button>}</td></tr>
            ))}</tbody></table></div>
          )}
          {isAdmin && <div className="row" style={{ marginTop: 10 }}>
            <button className="btn ghost sm" onClick={() => request("refresh_groups")}>רענן קבוצות</button>
            <button className="btn ghost sm" onClick={() => { if (confirm("לנתק את מספר המערכת?")) request("logout"); }}>נתק מספר</button>
          </div>}
        </>
      )}
    </div>
  );
}
