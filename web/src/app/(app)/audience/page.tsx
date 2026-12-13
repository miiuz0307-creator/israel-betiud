"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

type Day = { day: string; ai_usd: number; created: number; videos: number; approved: number; rejected: number; scheduled: number; members: number | null };

export default function Audience() {
  const me = useMe();
  const [days, setDays] = useState<Day[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [latest, setLatest] = useState<Record<string, number>>({});
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [events, setEvents] = useState<{ join: number; leave: number } | null>(null);
  const [rate, setRate] = useState(3.35);
  const [infra, setInfra] = useState(0);

  async function load() {
    const [{ data: rep }, { data: g }, { data: snaps }, { data: ev }, { data: b }] = await Promise.all([
      sb().rpc("daily_report", { p_days: 30 }),
      sb().from("distribution_groups").select("id, name, platform, active").eq("active", true).order("created_at"),
      sb().from("audience_snapshots").select("group_id, members, taken_at").order("taken_at", { ascending: false }).limit(2000),
      sb().from("audience_events").select("kind, count").gte("at", new Date(Date.now() - 7 * 86400_000).toISOString()),
      sb().from("settings").select("value").eq("key", "budget").single(),
    ]);
    setDays((rep ?? []) as Day[]);
    setGroups(g ?? []);
    const l: Record<string, number> = {};
    for (const s of snaps ?? []) if (l[s.group_id] == null) l[s.group_id] = s.members;
    setLatest(l);
    setEvents((ev ?? []).length ? { join: ev!.filter((e) => e.kind === "join").reduce((a, e) => a + e.count, 0), leave: ev!.filter((e) => e.kind === "leave").reduce((a, e) => a + e.count, 0) } : null);
    const bv: any = b?.value; setRate(bv?.usd_ils ?? 3.35); setInfra((bv?.infra ?? []).reduce((a: number, x: any) => a + Number(x.usd_month || 0), 0));
  }
  useEffect(() => { load(); }, []);

  async function saveCounts() {
    const rows = Object.entries(edit).filter(([, v]) => v !== "" && !isNaN(Number(v))).map(([group_id, v]) => ({ group_id, members: Number(v), source: "manual" }));
    if (!rows.length) return;
    const { error } = await sb().from("audience_snapshots").insert(rows);
    if (error) return alert(error.message);
    await logActivity("audience_updated", "audience_snapshots", undefined, { title: `עודכנו מספרי חברים ב-${rows.length} קבוצות` });
    setEdit({}); load();
  }

  const total = Object.values(latest).reduce((a, b) => a + b, 0);
  const withM = days.filter((d) => d.members != null);
  const weekAgo = withM.length ? withM[Math.max(0, withM.length - 8)].members ?? 0 : 0;
  const net7 = withM.length ? (withM[withM.length - 1].members ?? 0) - weekAgo : 0;
  const last7 = days.slice(-7);
  const ai7 = last7.reduce((a, d) => a + Number(d.ai_usd), 0);
  const pub7 = last7.reduce((a, d) => a + d.scheduled, 0);
  const cost7 = ai7 + (infra * 7) / 30;
  const ils = (u: number) => `₪${(u * rate).toFixed(u * rate < 10 ? 2 : 0)}`;

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="grid g4">
        <div className="card stat accent"><div className="label">חברים בכל הקבוצות</div><div className="value">{total.toLocaleString()}</div><div className="small muted">יעד: 100,000</div></div>
        <div className="card stat"><div className="label">שינוי נטו ב-7 ימים</div><div className="value" style={{ color: net7 >= 0 ? "var(--ok)" : "var(--red)" }}>{withM.length > 1 ? `${net7 >= 0 ? "+" : ""}${net7.toLocaleString()}` : "—"}</div><div className="small muted">{weekAgo ? `${((net7 / weekAgo) * 100).toFixed(1)}%` : "צריך לפחות שתי מדידות"}</div></div>
        <div className="card stat"><div className="label">הצטרפו / עזבו (7 ימים)</div><div className="value" style={{ fontSize: 22 }}>{events ? `+${events.join} / −${events.leave}` : "אין נתוני אירועים"}</div><div className="small muted">{events ? "מ-Groupush" : "יגיע עם חיבור Groupush"}</div></div>
        <div className="card stat"><div className="label">עלות לפריט שפורסם (7 ימים)</div><div className="value" style={{ fontSize: 22 }}>{pub7 ? ils(cost7 / pub7) : "—"}</div><div className="small muted">{total ? `לכל 1,000 חברים: ${ils((cost7 / Math.max(1, total)) * 1000)}` : "כולל חלק התשתית"}</div></div>
      </div>

      <div className="card">
        <h2>מספר חברים לפי קבוצה</h2>
        <p className="small muted" style={{ marginTop: -6 }}>עד שנחבר את Groupush, מעדכנים כאן ידנית את מספר החברים. כל עדכון נשמר כמדידה, ומהמדידות מחושבת הצמיחה. הצטרפויות ועזיבות בנפרד יופיעו רק כשיהיו נתוני אירועים מ-Groupush.</p>
        {groups.length === 0 ? <Empty title="אין קבוצות פעילות" text="הוסף קבוצות במסך ניהול קבוצות." /> : (
          <>
            <div className="table-wrap"><table><thead><tr><th>קבוצה</th><th>מדידה אחרונה</th><th>עדכון</th></tr></thead>
              <tbody>{groups.map((g) => (
                <tr key={g.id}><td style={{ fontWeight: 600 }}>{g.name}</td><td>{latest[g.id]?.toLocaleString() ?? "—"}</td>
                  <td>{canEdit(me.role) && <input className="input" style={{ width: 120 }} type="number" min="0" placeholder="מספר חברים" value={edit[g.id] ?? ""} onChange={(e) => setEdit({ ...edit, [g.id]: e.target.value })} />}</td></tr>
              ))}</tbody></table></div>
            {canEdit(me.role) && <button className="btn" style={{ marginTop: 10 }} onClick={saveCounts}>שמור מדידה</button>}
          </>
        )}
      </div>

      <div className="card">
        <h2>יום אחר יום (30 ימים)</h2>
        <div className="table-wrap"><table><thead><tr><th>יום</th><th>חברים</th><th>נוצרו</th><th>מתוכם סרטונים</th><th>אושרו</th><th>נדחו</th><th>שובצו לפרסום</th><th>עלות AI</th></tr></thead>
          <tbody>{[...days].reverse().map((d) => (
            <tr key={d.day}><td className="small">{new Date(d.day).toLocaleDateString("he-IL")}</td><td>{d.members?.toLocaleString() ?? "—"}</td><td>{d.created}</td><td>{d.videos}</td><td>{d.approved}</td><td>{d.rejected}</td><td>{d.scheduled}</td><td className="ltr">{ils(Number(d.ai_usd))}</td></tr>
          ))}</tbody></table></div>
      </div>
    </div>
  );
}
