"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { sb } from "@/lib/supabase";
import { Logo } from "@/components/ui";

export default function Login() {
  const router = useRouter();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setMsg(null);
    if (mode === "in") {
      const { error } = await sb().auth.signInWithPassword({ email, password });
      if (error) setErr(error.message === "Invalid login credentials" ? "אימייל או סיסמה שגויים" : error.message === "Email not confirmed" ? "יש לאשר את כתובת האימייל (נשלח אליך מייל)" : error.message);
      else router.replace("/");
    } else {
      const { data, error } = await sb().auth.signUp({ email, password, options: { data: { full_name: name }, emailRedirectTo: window.location.origin } });
      if (error) setErr(error.message);
      else if (data.session) router.replace("/");
      else setMsg("החשבון נוצר. אשר את כתובת האימייל דרך המייל שנשלח אליך, ואז התחבר.");
    }
    setBusy(false);
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <Logo size={52} />
        <h1>ישראל בתיעוד</h1>
        <p className="muted" style={{ marginTop: 0 }}>כי לתיעוד יש זיכרון. · מערכת ניהול</p>
        {err && <div className="err">{err}</div>}
        {msg && <div className="note" style={{ marginBottom: 12 }}>{msg}</div>}
        {mode === "up" && (
          <div className="field"><label>שם מלא</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></div>
        )}
        <div className="field"><label>אימייל</label><input className="input ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></div>
        <div className="field"><label>סיסמה</label><input className="input ltr" type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={mode === "in" ? "current-password" : "new-password"} /></div>
        <button className="btn red" style={{ width: "100%", justifyContent: "center", padding: 12 }} disabled={busy}>
          {busy ? "רגע…" : mode === "in" ? "כניסה" : "יצירת חשבון"}
        </button>
        <p className="small muted" style={{ textAlign: "center", marginBottom: 0 }}>
          {mode === "in" ? "עובד חדש? " : "כבר יש לך חשבון? "}
          <a href="#" style={{ color: "var(--red)", fontWeight: 600 }} onClick={(e) => { e.preventDefault(); setMode(mode === "in" ? "up" : "in"); }}>
            {mode === "in" ? "יצירת חשבון" : "כניסה"}
          </a>
        </p>
        {mode === "up" && <p className="small muted">חשבון חדש ממתין לאישור של מנהל המערכת לפני שאפשר לעבוד בו.</p>}
      </form>
    </div>
  );
}
