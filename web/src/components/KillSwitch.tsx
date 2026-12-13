"use client";
import { useEffect, useState } from "react";
import { sb, logActivity } from "@/lib/supabase";

/** Emergency stop: halts processing and publishing within seconds. */
export default function KillSwitch() {
  const [active, setActive] = useState<boolean | null>(null);
  const load = () => sb().from("settings").select("value").eq("key", "kill_switch").single().then(({ data }) => setActive(!!(data?.value as any)?.active));
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, []);
  async function toggle() {
    const next = !active;
    if (next && !confirm("לעצור מיד את כל העיבוד והפרסום?")) return;
    if (!next && !confirm("לחדש את הפעילות?")) return;
    const { data: u } = await sb().auth.getUser();
    const { error } = await sb().from("settings").update({ value: { active: next, at: new Date().toISOString(), by: u.user?.email }, updated_at: new Date().toISOString() }).eq("key", "kill_switch");
    if (error) return alert(error.message);
    await logActivity(next ? "kill_switch" : "kill_switch_off", "settings", "kill_switch", { title: next ? "עצירה מיידית" : "חידוש פעילות" });
    setActive(next);
  }
  if (active === null) return null;
  return active
    ? <button className="btn sm" style={{ background: "var(--ok)" }} onClick={toggle}>▶ חידוש פעילות</button>
    : <button className="btn red sm" onClick={toggle}>⏹ עצירה מיידית</button>;
}

export function KillBanner() {
  const [k, setK] = useState<any>(null);
  useEffect(() => { sb().from("settings").select("value").eq("key", "kill_switch").single().then(({ data }) => setK(data?.value)); }, []);
  if (!k?.active) return null;
  return <div className="err" style={{ margin: "12px 28px 0" }}><strong>המערכת עצורה.</strong> שום עיבוד ושום פרסום לא מתבצעים עד שתלחץ "חידוש פעילות".</div>;
}
