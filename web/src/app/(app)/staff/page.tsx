"use client";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, useRows } from "@/components/ui";
import { useMe, roleHe } from "@/components/Shell";

const ROLES = ["pending", "viewer", "reviewer", "editor", "admin"];
const DESC: Record<string, string> = {
  viewer: "צפייה בלבד", reviewer: "מאשר ודוחה תכנים, מתקן ומסיר פרסומים", editor: "קולט חומרים, יוצר תכנים, מנהל מקורות, קבוצות ופרסומות", admin: "הכול, כולל עובדים, הגדרות ובדיקת חיבורים", pending: "אין גישה עד אישור",
};

export default function Staff() {
  const me = useMe();
  const list = useRows<any>("profiles", (q) => q.order("created_at"));
  const isAdmin = me.role === "admin";

  async function setRole(p: any, role: string) {
    if (p.id === me.id) return alert("אי אפשר לשנות את התפקיד של עצמך");
    const { error } = await sb().from("profiles").update({ role }).eq("id", p.id);
    if (error) return alert(error.message);
    logActivity("role_changed", "profiles", p.id, { title: p.email, role });
    list.reload();
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="card">
        <h2>תפקידים</h2>
        <div className="table-wrap"><table><tbody>{ROLES.filter((r) => r !== "pending").map((r) => <tr key={r}><td style={{ fontWeight: 600, width: 140 }}>{roleHe(r)}</td><td className="muted">{DESC[r]}</td></tr>)}</tbody></table></div>
        <p className="small muted" style={{ marginBottom: 0 }}>עובד חדש נרשם בעצמו במסך הכניסה ("יצירת חשבון"), ומופיע כאן כממתין עד שמנהל מגדיר לו תפקיד.</p>
      </div>
      <div className="card">
        {list.rows.length === 0 ? <Empty title="אין משתמשים" /> : (
          <div className="table-wrap"><table><thead><tr><th>שם</th><th>אימייל</th><th>תפקיד</th><th>הצטרף</th></tr></thead>
            <tbody>{list.rows.filter((p) => p.role !== "worker").map((p) => (
              <tr key={p.id}><td style={{ fontWeight: 600 }}>{p.full_name || "—"}{p.id === me.id && <span className="badge" style={{ marginInlineStart: 6 }}>אתה</span>}</td><td className="ltr">{p.email}</td>
                <td>{isAdmin && p.id !== me.id ? (
                  <select className="input" style={{ width: 150 }} value={p.role} onChange={(e) => setRole(p, e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{roleHe(r)}</option>)}</select>
                ) : <span className={`badge ${p.role === "pending" ? "warn" : ""}`}>{roleHe(p.role)}</span>}</td>
                <td className="small muted">{fmtDate(p.created_at)}</td></tr>
            ))}</tbody></table></div>
        )}
      </div>
    </div>
  );
}
