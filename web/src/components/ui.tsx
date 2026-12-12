"use client";
import { useEffect, useState, useCallback } from "react";
import { sb } from "@/lib/supabase";

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-label="ישראל בתיעוד">
      <rect width="64" height="64" rx="14" fill="#0b1f3a" />
      <rect x="14" y="20" width="28" height="24" rx="4" fill="none" stroke="#fff" strokeWidth="4" />
      <path d="M42 28l10-6v20l-10-6z" fill="#fff" />
      <circle cx="22" cy="27" r="4" fill="#d62839" />
    </svg>
  );
}

const P: Record<string, string> = {
  home: "M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z",
  news: "M4 5h13v14H5a1 1 0 01-1-1zM17 9h3v9a1 1 0 01-1 1h-2M7 9h7M7 13h7M7 16h4",
  check: "M5 12l4 4 10-10",
  video: "M3 7a2 2 0 012-2h9a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2zM16 10l5-3v10l-5-3",
  search: "M11 4a7 7 0 110 14 7 7 0 010-14zM20 20l-4-4",
  link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1",
  users: "M9 11a4 4 0 100-8 4 4 0 000 8zM2 21a7 7 0 0114 0M17 3.5a4 4 0 010 7M22 21a7 7 0 00-4-6.3",
  megaphone: "M3 10v4h4l8 5V5L7 10zM18 9a3 3 0 010 6",
  money: "M3 6h18v12H3zM12 9a3 3 0 100 6 3 3 0 000-6zM6 9v.01M18 15v.01",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  gauge: "M12 14l4-4M3.5 17a9 9 0 1117 0M12 14a1 1 0 100 .01",
  gear: "M12 9a3 3 0 100 6 3 3 0 000-6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2l-1-2-3 1 .5 2L6 7.5 4 7 3 10l2 1v2l-2 1 1 3 2-.5 1.5 1.5-.5 2 3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z",
  menu: "M4 6h16M4 12h16M4 18h16",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  x: "M6 6l12 12M18 6L6 18",
  play: "M8 5v14l11-7z",
};
export function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] ?? ""} />
    </svg>
  );
}

export function Empty({ title, text }: { title: string; text?: string }) {
  return <div className="empty"><strong>{title}</strong>{text}</div>;
}

export function fmtDate(s?: string | null) {
  if (!s) return "—";
  return new Date(s).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Jerusalem" });
}
export function fmtBytes(n?: number | null) {
  if (!n) return "—";
  const u = ["B", "KB", "MB", "GB"]; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i ? 1 : 0)} ${u[i]}`;
}
export function fmtDur(s?: number | null) {
  if (s == null) return "—";
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}
export const ils = (n?: number | null) => (n == null ? "—" : `₪${Number(n).toLocaleString("he-IL")}`);

/** Simple live query hook: loads rows from a table and reloads on demand */
export function useRows<T = Record<string, unknown>>(table: string, build?: (q: any) => any, deps: unknown[] = []) {
  const [rows, setRows] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    let q = sb().from(table).select("*");
    if (build) q = build(q);
    const { data, error } = await q;
    setError(error?.message ?? null);
    setRows((data as T[]) ?? []);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, ...deps]);
  useEffect(() => { load(); }, [load]);
  return { rows, loading, error, reload: load };
}

const STATUS_HE: Record<string, [string, string]> = {
  draft: ["טיוטה", ""], pending_review: ["ממתין לאישור", "warn"], approved: ["אושר", "ok"], scheduled: ["מתוזמן", "ok"],
  published: ["פורסם", "ok"], rejected: ["נדחה", "red"], retracted: ["הוסר / תוקן", "red"],
  received: ["התקבל", ""], processing: ["בעיבוד", "warn"], ready: ["מוכן", "ok"], failed: ["נכשל", "red"],
  queued: ["בתור", ""], running: ["רץ", "warn"], done: ["הושלם", "ok"], cancelled: ["בוטל", ""],
  sending: ["נשלח כעת", "warn"], sent: ["נשלח", "ok"],
  not_configured: ["לא מוגדר", ""], configured: ["מוגדר – לא נבדק", "warn"], tested_ok: ["נבדק ופעיל", "ok"],
  new: ["חדש", "warn"], reviewing: ["בבדיקה", "warn"], accepted: ["התקבל", "ok"],
  none: ["לא נותח", ""], triage: ["סינון", "warn"], transcribing: ["מתמלל", "warn"], extracting: ["מחלץ ציטוטים", "warn"], comparing: ["משווה", "warn"],
  skipped: ["לא רלוונטי", ""], budget_wait: ["ממתין לתקציב", "warn"], not_allowed: ["ניתוח בלבד", ""], rendering: ["עורך וידאו", "warn"],
};
export function Status({ s }: { s: string }) {
  const [label, cls] = STATUS_HE[s] ?? [s, ""];
  return <span className={`badge ${cls}`}><span className={`dot ${["running", "processing", "triage", "transcribing", "extracting", "comparing", "rendering"].includes(s) ? "live" : ""}`} />{label}</span>;
}

export const SECTIONS: Record<string, string> = {
  national_memory: "הזיכרון הלאומי", then_and_now: "אז והיום", promised_vs_done: "הבטיחו מול ביצעו",
  edition_vs_edition: "מהדורה מול מהדורה", true_or_fake: "אמת או פייק", field_footage: "תיעודים מהשטח",
  breaking: "חדשות מתפרצות", daily_summary: "סיכום חדשות יומי", archive: "ארכיון היסטורי",
};

export const RELATIONS: Record<string, [string, string]> = {
  consistent: ["עקביות בעמדה", ""], position_change: ["שינוי עמדה", "warn"], contradiction: ["סתירה", "red"],
  promise_fulfilled: ["הבטחה שקוימה", "ok"], promise_unfulfilled: ["הבטחה שלא קוימה", "red"], promise_in_progress: ["הבטחה בתהליך", "warn"],
  public_work: ["עשייה ציבורית", "ok"], insufficient_context: ["אין מספיק הקשר", ""], unrelated: ["לא קשור", ""],
  vote_matches: ["תואם הצבעה", "ok"], vote_contradicts: ["סותר הצבעה", "red"],
};
export function Relation({ r }: { r: string }) {
  const [label, cls] = RELATIONS[r] ?? [r, ""];
  return <span className={`badge ${cls}`}>{label}</span>;
}
