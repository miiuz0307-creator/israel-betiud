"use client";
import { useState } from "react";
import { sb, logActivity } from "@/lib/supabase";
import { Empty, fmtDate, ils, useRows } from "@/components/ui";
import { useMe, canEdit } from "@/components/Shell";

export default function Ads() {
  const me = useMe();
  const [tab, setTab] = useState<"adv" | "prices" | "camp">("camp");
  return (
    <div>
      <div className="tabs">
        <button className={`tab ${tab === "camp" ? "on" : ""}`} onClick={() => setTab("camp")}>קמפיינים</button>
        <button className={`tab ${tab === "adv" ? "on" : ""}`} onClick={() => setTab("adv")}>מפרסמים</button>
        <button className={`tab ${tab === "prices" ? "on" : ""}`} onClick={() => setTab("prices")}>מחירון</button>
      </div>
      {tab === "adv" && <Advertisers edit={canEdit(me.role)} />}
      {tab === "prices" && <Prices edit={canEdit(me.role)} />}
      {tab === "camp" && <Campaigns edit={canEdit(me.role)} />}
      <p className="small muted">כל תוכן ממומן מסומן בבירור כ"ממומן" ומשויך לקמפיין – המערכת לא מאפשרת אחרת.</p>
    </div>
  );
}

function Advertisers({ edit }: { edit: boolean }) {
  const list = useRows<any>("advertisers", (q) => q.order("name"));
  const [f, setF] = useState({ name: "", contact_name: "", phone: "", email: "" });
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const { data, error } = await sb().from("advertisers").insert(f).select("id").single();
    if (error) return alert(error.message);
    logActivity("advertiser_added", "advertisers", data.id, { title: f.name });
    setF({ name: "", contact_name: "", phone: "", email: "" }); list.reload();
  }
  return (
    <div className="grid" style={{ gap: 16 }}>
      {edit && <form className="card row" onSubmit={add}>
        <input className="input grow" placeholder="שם העסק" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input className="input grow" placeholder="איש קשר" value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} />
        <input className="input grow ltr" placeholder="טלפון" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <input className="input grow ltr" type="email" placeholder="אימייל" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <button className="btn red">הוסף מפרסם</button>
      </form>}
      <div className="card">{list.rows.length === 0 ? <Empty title="אין מפרסמים" /> : (
        <div className="table-wrap"><table><thead><tr><th>שם</th><th>איש קשר</th><th>טלפון</th><th>אימייל</th></tr></thead>
          <tbody>{list.rows.map((a) => <tr key={a.id}><td style={{ fontWeight: 600 }}>{a.name}</td><td>{a.contact_name}</td><td className="ltr">{a.phone}</td><td className="ltr">{a.email}</td></tr>)}</tbody></table></div>
      )}</div>
    </div>
  );
}

function Prices({ edit }: { edit: boolean }) {
  const list = useRows<any>("ad_prices", (q) => q.order("price_ils"));
  const [f, setF] = useState({ name: "", description: "", price_ils: "", unit: "לפרסום" });
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const { error } = await sb().from("ad_prices").insert({ ...f, price_ils: Number(f.price_ils) });
    if (error) return alert(error.message);
    setF({ name: "", description: "", price_ils: "", unit: "לפרסום" }); list.reload();
  }
  return (
    <div className="grid" style={{ gap: 16 }}>
      {edit && <form className="card row" onSubmit={add}>
        <input className="input grow" placeholder="שם החבילה" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input className="input grow" placeholder="תיאור" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <input className="input" style={{ width: 120 }} type="number" min="0" placeholder="מחיר ₪" value={f.price_ils} onChange={(e) => setF({ ...f, price_ils: e.target.value })} required />
        <input className="input" style={{ width: 130 }} placeholder="יחידה" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} />
        <button className="btn red">הוסף</button>
      </form>}
      <div className="card">{list.rows.length === 0 ? <Empty title="המחירון ריק" /> : (
        <div className="table-wrap"><table><thead><tr><th>חבילה</th><th>תיאור</th><th>מחיר</th><th>יחידה</th></tr></thead>
          <tbody>{list.rows.map((p) => <tr key={p.id}><td style={{ fontWeight: 600 }}>{p.name}</td><td>{p.description}</td><td>{ils(p.price_ils)}</td><td>{p.unit}</td></tr>)}</tbody></table></div>
      )}</div>
    </div>
  );
}

function Campaigns({ edit }: { edit: boolean }) {
  const list = useRows<any>("campaigns", (q) => q.select("*, advertisers(name)").order("created_at", { ascending: false }));
  const advs = useRows<any>("advertisers", (q) => q.order("name"));
  const [f, setF] = useState({ advertiser_id: "", name: "", start_at: "", end_at: "", price_ils: "" });
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const { data, error } = await sb().from("campaigns").insert({
      advertiser_id: f.advertiser_id, name: f.name, price_ils: f.price_ils ? Number(f.price_ils) : null,
      start_at: f.start_at ? new Date(f.start_at).toISOString() : null, end_at: f.end_at ? new Date(f.end_at).toISOString() : null,
    }).select("id").single();
    if (error) return alert(error.message);
    logActivity("campaign_added", "campaigns", data.id, { title: f.name });
    setF({ advertiser_id: "", name: "", start_at: "", end_at: "", price_ils: "" }); list.reload();
  }
  return (
    <div className="grid" style={{ gap: 16 }}>
      {edit && <form className="card row" onSubmit={add}>
        <select className="input grow" value={f.advertiser_id} onChange={(e) => setF({ ...f, advertiser_id: e.target.value })} required><option value="">בחר מפרסם…</option>{advs.rows.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <input className="input grow" placeholder="שם הקמפיין" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <input className="input" type="date" value={f.start_at} onChange={(e) => setF({ ...f, start_at: e.target.value })} title="התחלה" />
        <input className="input" type="date" value={f.end_at} onChange={(e) => setF({ ...f, end_at: e.target.value })} title="סיום" />
        <input className="input" style={{ width: 120 }} type="number" min="0" placeholder="מחיר ₪" value={f.price_ils} onChange={(e) => setF({ ...f, price_ils: e.target.value })} />
        <button className="btn red">צור קמפיין</button>
      </form>}
      <div className="card">{list.rows.length === 0 ? <Empty title="אין קמפיינים" text="הוסף קודם מפרסם בלשונית 'מפרסמים'." /> : (
        <div className="table-wrap"><table><thead><tr><th>קמפיין</th><th>מפרסם</th><th>התחלה</th><th>סיום</th><th>מחיר</th></tr></thead>
          <tbody>{list.rows.map((c) => <tr key={c.id}><td style={{ fontWeight: 600 }}>{c.name}</td><td>{c.advertisers?.name}</td><td>{fmtDate(c.start_at)}</td><td>{fmtDate(c.end_at)}</td><td>{ils(c.price_ils)}</td></tr>)}</tbody></table></div>
      )}</div>
    </div>
  );
}
