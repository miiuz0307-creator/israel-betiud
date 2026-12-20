"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { Icon, Logo } from "./ui";
import PushButton from "./Push";
import KillSwitch, { KillBanner } from "./KillSwitch";

export type Me = { id: string; email: string; full_name: string; role: string };
const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;
export const canEdit = (r?: string) => r === "editor" || r === "admin";
export const canReview = (r?: string) => r === "reviewer" || r === "admin";

export const NAV: { href: string; label: string; icon: string; sub: string }[] = [
  { href: "/", label: "דשבורד ראשי", icon: "home", sub: "תמונת מצב של המערכת" },
  { href: "/newsroom", label: "חדר חדשות", icon: "news", sub: "יצירת תכנים ומעקב אחרי הסטטוס שלהם" },
  { href: "/approvals", label: "מרכז אישורים", icon: "check", sub: "תכנים שממתינים לאישור אנושי" },
  { href: "/protests", label: "הפגנות הימין · טיקטוק", icon: "play", sub: "סרטונים ממותגים להעלאה ידנית לטיקטוק" },
  { href: "/studio", label: "סטודיו וידאו", icon: "video", sub: "קליטה ועיבוד של סרטונים" },
  { href: "/archive", label: "ארכיון חכם", icon: "search", sub: "חיפוש בכל החומרים שנקלטו" },
  { href: "/sources", label: "ניהול מקורות", icon: "link", sub: "מקורות מורשים לאיסוף" },
  { href: "/groups", label: "ניהול קבוצות", icon: "users", sub: "קבוצות הפצה בוואטסאפ ובטלגרם" },
  { href: "/audience", label: "קהל וצמיחה", icon: "pulse", sub: "צמיחה, הצטרפויות, עזיבות ועלות ייצור" },
  { href: "/ads", label: "ניהול פרסומות", icon: "megaphone", sub: "מפרסמים, מחירון וקמפיינים" },
  { href: "/finance", label: "הכנסות והוצאות", icon: "money", sub: "רישום כספי" },
  { href: "/costs", label: "מרכז עלויות AI", icon: "gauge", sub: "תקרות יומיות וחודשיות ומעקב הוצאות" },
  { href: "/staff", label: "עובדים והרשאות", icon: "shield", sub: "ניהול משתמשים ותפקידים" },
  { href: "/activity", label: "לוג פעילות", icon: "pulse", sub: "כל פעולה במערכת, בזמן אמת" },
  { href: "/settings", label: "הגדרות מערכת", icon: "gear", sub: "חיבורים, שעות פעילות ושבת" },
];

const ROLE_HE: Record<string, string> = { admin: "מנהל", editor: "עורך", reviewer: "מאשר תוכן", viewer: "צופה", pending: "ממתין לאישור", worker: "שרת עיבוד" };
export const roleHe = (r: string) => ROLE_HE[r] ?? r;

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "pending">("loading");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    (async () => {
      const { data } = await sb().auth.getUser();
      if (!data.user) { router.replace("/login"); return; }
      const { data: p } = await sb().from("profiles").select("*").eq("id", data.user.id).single();
      if (!p || p.role === "pending") { setState("pending"); setMe(p as Me); return; }
      setMe(p as Me); setState("ok");
    })();
  }, [router]);

  useEffect(() => setOpen(false), [path]);

  if (state === "loading") return <div className="auth"><div className="auth-card" style={{ textAlign: "center" }}><Logo size={46} /><p className="muted">טוען…</p></div></div>;
  if (state === "pending") return (
    <div className="auth"><div className="auth-card">
      <Logo size={46} />
      <h1>החשבון ממתין לאישור</h1>
      <p className="muted">מנהל המערכת צריך לאשר את החשבון שלך ולהגדיר לך תפקיד. אחרי האישור, רענן את הדף.</p>
      <button className="btn ghost" onClick={async () => { await sb().auth.signOut(); router.replace("/login"); }}>יציאה</button>
    </div></div>
  );

  const current = NAV.find((n) => (n.href === "/" ? path === "/" : path.startsWith(n.href))) ?? NAV[0];
  return (
    <MeCtx.Provider value={me}>
      <div className="shell">
        <aside className={`side ${open ? "open" : ""}`}>
          <div className="brand">
            <div className="brand-mark"><Logo size={30} /></div>
            <div><div className="brand-name">ישראל בתיעוד</div><div className="brand-slogan">כי לתיעוד יש זיכרון.</div></div>
          </div>
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className={`nav-item ${current.href === n.href ? "active" : ""}`}>
              <Icon name={n.icon} /> {n.label}
            </Link>
          ))}
          <div className="side-foot">
            <div style={{ color: "#fff", fontWeight: 600 }}>{me?.full_name || me?.email}</div>
            <div>{roleHe(me?.role ?? "")}</div>
            <button className="btn ghost sm" style={{ color: "#c9d5ea", borderColor: "rgba(255,255,255,.15)", marginTop: 8 }}
              onClick={async () => { await sb().auth.signOut(); router.replace("/login"); }}>יציאה</button>
          </div>
        </aside>
        <div className={`scrim ${open ? "open" : ""}`} onClick={() => setOpen(false)} />
        <main className="main">
          <div className="topbar">
            <button className="menu-btn" aria-label="תפריט" onClick={() => setOpen(true)}><Icon name="menu" /></button>
            <div><h1>{current.label}</h1><div className="sub">{current.sub}</div></div>
            {(me?.role === "admin" || me?.role === "reviewer") && <PushButton />}
            {me?.role === "admin" && <KillSwitch />}
          </div>
          <KillBanner />
          <div className="content" key={path}>{children}</div>
        </main>
      </div>
    </MeCtx.Provider>
  );
}
