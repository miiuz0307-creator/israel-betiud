"use client";
import { useState } from "react";
import { sb } from "@/lib/supabase";
import { Empty, Status, fmtDate, fmtDur } from "@/components/ui";

export default function Archive() {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [media, setMedia] = useState<any[] | null>(null);
  const [stmts, setStmts] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  async function search(e?: React.FormEvent) {
    e?.preventDefault(); setBusy(true);
    const term = q.trim().replace(/[%,()]/g, " ");
    let mq = sb().from("media_items").select("*").order("published_at", { ascending: false, nullsFirst: false }).limit(100);
    if (term) mq = mq.or(`title.ilike.%${term}%,original_url.ilike.%${term}%`);
    if (from) mq = mq.gte("published_at", new Date(from).toISOString());
    if (to) mq = mq.lte("published_at", new Date(to + "T23:59:59").toISOString());
    let sq = sb().from("statements").select("*, speakers(name), media_items(title, original_url)").limit(100);
    if (term) sq = sq.ilike("quote_text", `%${term}%`);
    const [m, s] = await Promise.all([mq, sq]);
    setMedia(m.data ?? []); setStmts(s.data ?? []); setBusy(false);
  }

  return (
    <div className="grid" style={{ gap: 20 }}>
      <form className="card" onSubmit={search}>
        <div className="row">
          <input className="input grow" placeholder="חיפוש בכותרות, מקורות וציטוטים…" value={q} onChange={(e) => setQ(e.target.value)} />
          <input className="input" style={{ width: 160 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} title="מתאריך" />
          <input className="input" style={{ width: 160 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} title="עד תאריך" />
          <button className="btn" disabled={busy}>חיפוש</button>
        </div>
        <p className="small muted" style={{ marginBottom: 0 }}>כרגע החיפוש הוא לפי טקסט. חיפוש לפי משמעות (סמנטי) יופעל אחרי חיבור מנוע התמלול וה-AI.</p>
      </form>
      {media && (
        <>
          <div className="card">
            <h2>סרטונים ({media.length})</h2>
            {media.length === 0 ? <Empty title="לא נמצאו תוצאות" /> : (
              <div className="table-wrap"><table><thead><tr><th>כותרת</th><th>תאריך מקור</th><th>משך</th><th>סטטוס</th><th>מקור</th></tr></thead>
                <tbody>{media.map((m) => (
                  <tr key={m.id}><td style={{ fontWeight: 600 }}>{m.title}</td><td>{fmtDate(m.published_at)}</td><td>{fmtDur(m.duration_sec)}</td><td><Status s={m.status} /></td>
                    <td>{m.original_url ? <a className="ltr small" href={m.original_url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>קישור ↗</a> : <span className="muted small">העלאה ידנית</span>}</td></tr>
                ))}</tbody></table></div>
            )}
          </div>
          <div className="card">
            <h2>ציטוטים ({stmts.length})</h2>
            {stmts.length === 0 ? <Empty title="אין ציטוטים" text="ציטוטים יופיעו כאן אחרי שהתמלול והניתוח יחוברו." /> : stmts.map((s) => (
              <div key={s.id} style={{ borderBottom: "1px solid var(--line)", padding: "10px 0" }}>
                <div>״{s.quote_text}״</div>
                <div className="small muted">{s.speakers?.name ?? "דובר לא מזוהה"}{s.speaker_uncertain && <span className="badge warn" style={{ marginInlineStart: 6 }}>זיהוי לא ודאי</span>} · {fmtDate(s.said_at)} · {s.media_items?.title}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
