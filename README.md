# ישראל בתיעוד – מערכת ניהול

כי לתיעוד יש זיכרון.

## מבנה
- `web/` – ממשק הניהול (Next.js, עברית RTL, PWA) + API פנימי (`/api/ingest`, `/api/health`, `/api/integrations/test`)
- `worker/` – שרת עיבוד וידאו (FFmpeg + BullMQ), רץ בנפרד
- מסד נתונים: Supabase (פרויקט `israel-betiud`, פרנקפורט) עם pgvector, RLS ואחסון פרטי `media`

## משתני סביבה
web: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `REDIS_URL`, ובהמשך `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `YOUTUBE_API_KEY`
worker: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `WORKER_EMAIL`, `WORKER_PASSWORD`, `REDIS_URL`

## עקרונות
- אין נתונים פיקטיביים. חיבור מסומן "נבדק ופעיל" רק אחרי בדיקה אמיתית.
- תוכן פוליטי, רגיש או השוואתי חסום לפרסום בלי אישור אנושי (נאכף במסד הנתונים).
- תוכן ממומן חייב קמפיין ומסומן בבירור.
- כל שינוי סטטוס נרשם בלוג.
