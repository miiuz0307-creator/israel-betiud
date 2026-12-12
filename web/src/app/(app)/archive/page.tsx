"use client";
import { useState } from "react";
import { sb } from "@/lib/supabase";
import { Empty, Status, fmtDate, fmtDur, Relation, RELATIONS, useRows } from "@/components/ui";

export default function Archive() {
  const [tab, setTab] = useState<"search" | "findings" | "votes">("search");
  return (
    <div>
      <div className="tabs">
        <button className={`tab ${tab === "search" ? "on" : ""}`} onClick={() => setTab("search")}>חיפוש</button>
        <button className={`tab ${tab === "findings" ? "on" : ""}`} onClick={() => setTab("findings")}>ממצאי השוואה</button>
        <button className={`tab ${tab === "votes" ? "on" : ""}`} onClick={() => setTab("votes")}>הצבעות בכנסת</button>
      </div>
      {tab === "search" ? <Search /> : tab === "findings" ? <Findings /> : <Votes />}
    </div>
  );
}

function Findings() {
  const [rel, setRel] = useState("");
  const rows = useRows<any>("comparisons", (q) => {
    q = q.select("*, statements!comparisons_statement_id_fkey(quote_text, said_at, speakers(name)), prior:statements!comparisons_prior_statement_id_fkey(quote_text, said_at)").order("created_at", { ascending: false }).limit(100);
    return rel ? q.eq("relation", rel) : q;
  }, [rel]);
  return (
    <div className="card">
      <div className="row" style={{ marginBottom: 12 }}>
        <select className="input" style={{ width: 220 }} value={rel} onChange={(e) => setRel(e.target.value)}><option value="">כל סוגי הממצאים</option>{Object.entries(RELATIONS).map(([k, [v]]) => <option key={k} value={k}>{v}</option>)}</select>
        <span className="small muted">ממצאים כאן הם תוצאות ניתוח אוטומטי. רק מה שעבר אישור אנושי מתפרסם.</span>
      </div>
      {rows.error && <div className="err">{rows.error}</div>}
      {rows.rows.length === 0 ? <Empty title="אין ממצאים עדיין" text="הממצאים יופיעו כאן אחרי שהמנוע ינתח סרטונים." /> : rows.rows.map((c) => (
        <div key={c.id} style={{ borderBottom: "1px solid var(--line)", padding: "12px 0" }}>
          <div className="row" style={{ gap: 6 }}><Relation r={c.relation} /><span className="badge">ודאות {Math.round(c.confidence * 100)}%</span><strong>{c.statements?.speakers?.name}</strong></div>
          <div className="small" style={{ marginTop: 6 }}>{c.prior ? <>{fmtDate(c.prior.said_at)}: ״{c.prior.quote_text}״</> : "מול הצבעה במליאת הכנסת"}</div>
          <div className="small">{fmtDate(c.statements?.said_at)}: ״{c.statements?.quote_text}״</div>
          <div className="small muted" style={{ marginTop: 4 }}>{c.explanation}</div>
        </div>
      ))}
    </div>
  );
}

function Votes() {
  const [q, setQ] = useState("");
  const rows = useRows<any>("knesset_votes", (b) => {
    b = b.select("id, knesset_num, vote_date, title, subject, for_count, against_count, abstain_count, is_accepted").order("vote_date", { ascending: false }).limit(100);
    return q.trim() ? b.ilike("title", `%${q.trim()}%`) : b;
  }, [q]);
  return (
    <div className="card">
      <input className="input" placeholder="חיפוש בנושאי ההצבעות…" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 12 }} />
      {rows.rows.length === 0 ? <Empty title="אין הצבעות" text="נתוני הכנסת נקלטים אוטומטית מהמאגר הפתוח של הכנסת." /> : (
        <div className="table-wrap"><table><thead><tr><th>תאריך</th><th>כנסת</th><th>נושא</th><th>בעד</th><th>נגד</th><th>נמנעים</th><th>תוצאה</th></tr></thead>
          <tbody>{rows.rows.map((v) => (
            <tr key={v.id}><td className="small">{fmtDate(v.vote_date)}</td><td>{v.knesset_num ?? "—"}</td><td>{v.title}{v.subject && <div className="small muted">{v.subject}</div>}</td>
              <td>{v.for_count ?? "—"}</td><td>{v.against_count ?? "—"}</td><td>{v.abstain_count ?? "—"}</td>
              <td>{v.is_accepted == null ? "—" : <span className={`badge ${v.is_accepted ? "ok" : "red"}`}>{v.is_accepted ? "התקבל" : "נדחה"}</span>}</td></tr>
          ))}</tbody></table></div>
      )}
    </div>
  );
}

function Search() {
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
        <p className="small muted" style={{ marginBottom: 0 }}>חיפוש בכותרות, בקישורים ובציטוטים שחולצו מהתמלולים.</p>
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
