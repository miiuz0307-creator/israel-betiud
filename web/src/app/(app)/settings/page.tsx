"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Status, fmtDate, useRows } from "@/components/ui";
import { useMe } from "@/components/Shell";

const WORKER_TESTED = ["ffmpeg"];
const NOT_BUILT = ["r2", "push", "whatsapp"];

export default function Settings() {
  const me = useMe();
  const isAdmin = me.role === "admin";
  const integ = useRows<any>("integrations", (q) => q.order("key"));
  const [busy, setBusy] = useState<string | null>(null);
  const [hours, setHours] = useState<any>(null);

  useEffect(() => {
    sb().from("settings").select("value").eq("key", "activity_hours").single().then(({ data }) => setHours(data?.value ?? null));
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
                : NOT_BUILT.includes(i.key) ? <span className="small muted">ייבנה בשלב הבא</span>
                : <button className="btn ghost sm" disabled={busy === i.key} onClick={() => test(i.key)}>{busy === i.key ? "בודק…" : "בדוק עכשיו"}</button>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      {hours && (
        <div className="card">
          <h2>שעות פעילות, שבת וחג</h2>
          <div className="row">
            <div className="field"><label>מצב</label><select className="input" disabled={!isAdmin} value={hours.mode} onChange={(e) => setHours({ ...hours, mode: e.target.value })}><option value="24/6">24/6 – עצירה בשבת ובחג</option><option value="24/7">24/7</option></select></div>
            <div className="field"><label>עיר לזמני שבת</label><select className="input" disabled={!isAdmin} value={hours.city} onChange={(e) => setHours({ ...hours, city: e.target.value })}>{["Jerusalem", "Tel Aviv", "Haifa", "Beer Sheva", "Bnei Brak"].map((c) => <option key={c}>{c}</option>)}</select></div>
            <div className="field"><label>עצירה לפני הדלקת נרות (דקות)</label><input className="input" type="number" disabled={!isAdmin} value={hours.candle_minutes_before} onChange={(e) => setHours({ ...hours, candle_minutes_before: Number(e.target.value) })} /></div>
            <div className="field"><label>חידוש אחרי צאת שבת (דקות)</label><input className="input" type="number" disabled={!isAdmin} value={hours.havdalah_minutes_after} onChange={(e) => setHours({ ...hours, havdalah_minutes_after: Number(e.target.value) })} /></div>
          </div>
          {isAdmin && <button className="btn" onClick={saveHours}>שמור</button>}
          <p className="small muted" style={{ marginBottom: 0 }}>ההגדרות נשמרות עכשיו, והן יאכפו בתור ההפצה כשהוא ייבנה.</p>
        </div>
      )}
    </div>
  );
}
