"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { Empty, Status, fmtDate, useRows } from "@/components/ui";
import ForecastCard from "@/components/Forecast";
import PublishPlan from "@/components/PublishPlan";
import TrialCard from "@/components/Trial";

type Counts = Record<string, number | null>;

async function count(table: string, f?: (q: any) => any) {
  let q = sb().from(table).select("*", { count: "exact", head: true });
  if (f) q = f(q);
  const { count } = await q;
  return count ?? 0;
}

export default function Dashboard() {
  const [c, setC] = useState<Counts>({});
  const integ = useRows<any>("integrations", (q) => q.order("key"));
  const log = useRows<any>("activity_log", (q) => q.order("created_at", { ascending: false }).limit(8));

  useEffect(() => {
    (async () => {
      const since = new Date(Date.now() - 86400000).toISOString();
      const [media, pending, published, groups, jobsActive, failed, sources] = await Promise.all([
        count("media_items"),
        count("content_items", (q) => q.eq("status", "pending_review")),
        count("content_items", (q) => q.eq("status", "published").gte("published_at", since)),
        count("distribution_groups", (q) => q.eq("active", true)),
        count("video_jobs", (q) => q.in("status", ["queued", "running"])),
        count("video_jobs", (q) => q.eq("status", "failed")),
        count("sources", (q) => q.eq("active", true)),
      ]);
      setC({ media, pending, published, groups, jobsActive, failed, sources });
    })();
  }, []);

  const stats: [string, number | null | undefined, string, boolean?][] = [
    ["ממתינים לאישור", c.pending, "/approvals", true],
    ["פריטי מדיה בארכיון", c.media, "/archive"],
    ["פורסמו ב-24 שעות", c.published, "/newsroom"],
    ["קבוצות הפצה פעילות", c.groups, "/groups"],
    ["משימות עיבוד פעילות", c.jobsActive, "/studio"],
    ["משימות שנכשלו", c.failed, "/studio"],
    ["מקורות פעילים", c.sources, "/sources"],
  ];

  return (
    <div className="grid" style={{ gap: 20 }}>
      <div className="grid g4">
        {stats.map(([label, v, href, accent]) => (
          <Link key={label} href={href} className={`card stat ${accent ? "accent" : ""}`}>
            <div className="label">{label}</div>
            <div className="value">{v ?? "…"}</div>
          </Link>
        ))}
      </div>
      <TrialCard />
      <div className="grid g2">
        <ForecastCard compact />
        <PublishPlan />
      </div>
      <div className="grid g2">
        <div className="card">
          <h2>מצב חיבורים</h2>
          <p className="small muted" style={{ marginTop: -6 }}>חיבור מסומן כפעיל רק אחרי בדיקה אמיתית שעברה בהצלחה.</p>
          <div className="table-wrap"><table><tbody>
            {integ.rows.map((i) => (
              <tr key={i.key}><td>{i.display_name}</td><td style={{ textAlign: "left" }}><Status s={i.status} /></td></tr>
            ))}
          </tbody></table></div>
          <Link href="/settings" className="btn ghost sm" style={{ marginTop: 10 }}>לבדיקת חיבורים</Link>
        </div>
        <div className="card">
          <h2>פעילות אחרונה</h2>
          {log.rows.length === 0 ? <Empty title="עדיין אין פעילות" text="כל פעולה במערכת תירשם כאן." /> : (
            <div className="table-wrap"><table><tbody>
              {log.rows.map((l) => (
                <tr key={l.id}><td>{l.action}</td><td className="muted small">{l.details?.title ?? l.entity ?? ""}</td><td className="muted small" style={{ textAlign: "left" }}>{fmtDate(l.created_at)}</td></tr>
              ))}
            </tbody></table></div>
          )}
          <Link href="/activity" className="btn ghost sm" style={{ marginTop: 10 }}>ללוג המלא</Link>
        </div>
      </div>
    </div>
  );
}
