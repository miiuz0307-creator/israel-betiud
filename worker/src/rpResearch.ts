import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sb, setting, log, setIntegration } from "./sb.js";
import { key, record, tokenCost, budgetCheck, parseJSON, BudgetError, caps } from "./ai.js";
import { uploadFile } from "./ingest.js";
import { notify, alert } from "./notify.js";
import { processRp } from "./rp.js";

/**
 * "הפגנות הימין" production line, step 1–3 of 5:
 * research (Claude + official web search) → fact check (sources must be real search results; facts need 2 independent
 * outlets or 1 official source; anything else is labelled as a claim) → suggested headline. Steps 4–5 (design, Michael's
 * approval) run when footage is attached or an AI illustration is requested. Nothing is ever published automatically.
 */

type Cfg = { enabled: boolean; month_cap_ils: number; research_per_day: number; max_searches: number; research_model: string;
  image_model: string; image_quality: string; image_size: string; topics?: string; telegram_channels?: string[] };

const OFFICIAL = /(\.gov\.il|knesset\.gov\.il|police\.gov\.il|gpo\.gov\.il|idf\.il|court\.gov\.il)$/i;
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** Everything this line has cost this month (research + illustrations), in USD. */
export async function rpMonthSpend() {
  const from = new Date(); from.setDate(1); from.setHours(0, 0, 0, 0);
  const { data } = await sb.from("ai_usage").select("cost_usd").like("operation", "rp_%").gte("created_at", from.toISOString());
  return (data ?? []).reduce((a, r: any) => a + Number(r.cost_usd ?? 0), 0);
}
async function rpBudget(estimateUsd: number) {
  const cfg = await setting<Cfg>("rp_engine", 0);
  const c = await caps();
  const spent = await rpMonthSpend();
  const capUsd = (cfg?.month_cap_ils ?? 0) / c.usdIls;
  if (spent + estimateUsd > capUsd) throw new BudgetError(`תקרת "הפגנות הימין": הוצאו ₪${(spent * c.usdIls).toFixed(2)} מתוך ₪${cfg?.month_cap_ils ?? 0} החודש`);
  await budgetCheck(estimateUsd); // and the system-wide ₪500 caps
  return cfg!;
}

const SYSTEM = `אתה עורך חדשות ובודק עובדות של עמוד הטיקטוק "הפגנות הימין — עדכונים".
נושאי העמוד: הפגנות ומחאות של מחנה הימין בישראל, התנהלות המשטרה והרשויות מול מפגינים, חופש הביטוי וזכות ההפגנה, והתבטאויות או התנהלות של אישי ציבור בנושאים האלה.
כללי ברזל:
- רק אירועים אמיתיים שמצאת בחיפוש עכשיו. אסור להמציא עובדה, תאריך, מספר, ציטוט או מקור.
- כל עובדה ("fact") צריכה שני מקורות חדשותיים בלתי תלויים, או מקור רשמי אחד (gov.il, הכנסת, המשטרה, בית משפט). אחרת היא "claim" ויש לציין מי טוען ("by").
- ציטוט מילולי רק אם הוא מופיע כך בדיוק בטקסט שמצאת. אחרת – לנסח כ"לפי הדיווח".
- לא לייחס כוונה, שקר או פשע בלי ראיה ישירה. להבחין בין עובדה, טענה ודעה.
- ציין תאריך אירוע מדויק (YYYY-MM-DD) כפי שמופיע במקורות. אם המקורות סותרים – ציין זאת ב-checks.
- העדף אירועים מ-72 השעות האחרונות. חפש בכל מקור: אתרי חדשות, טלגרם, טיקטוק, X, יוטיוב. פוסט ברשת חברתית הוא \"claim\" של מי שפרסם אותו, עד שמקור נוסף מאשר.
- כל מקור מקבל קרדיט מלא בשמו.
- כותרת: headline עד 22 תווים (שורה לבנה), headline_red עד 16 תווים (פס אדום), subtitle עד 60 תווים, מתחיל ב"לפי הדיווח:" או ב"לפי [מקור]:" כשזו טענה.
- caption לטיקטוק: 2–4 שורות, עובדות בלבד, בלי הבטחות צפייה, בלי "צפו בתיעוד" אם אין תיעוד.
- visual: מה אפשר להציג באופן חוקי. "official_free" רק אם מצאת מקור רשמי שמתיר שימוש חופשי (למשל לשכת העיתונות הממשלתית – לע"מ, עם קרדיט). אחרת "user_footage" (המשתמש יצרף תיעוד שיש לו זכויות עליו). תמונה/סרטון מאתר חדשות אינם מותרים לשימוש.
החזר JSON בלבד:
{"stories":[{"title":"...","event_date":"YYYY-MM-DD","location":"...","facts":[{"text":"...","kind":"fact|claim","by":"...","sources":["url"]}],"quote":{"text":"...","by":"...","url":"..."}|null,"headline":"...","headline_red":"...","subtitle":"...","caption":"...","visual":{"kind":"user_footage|official_free","note":"...","url":null},"checks":{"conflicts":"...","missing":"..."}}]}
מקסימום 2 סיפורים. אם אין סיפור שעומד בכללים – {"stories":[]}.`;

/** Recent public posts of Telegram channels (text only, via the public t.me/s preview). Used as leads, never as proof. */
async function telegramLeads(channels: string[]) {
  const out: { url: string; text: string; date: string; channel: string }[] = [];
  const since = Date.now() - 36 * 3600_000;
  for (const raw of channels.slice(0, 15)) {
    const ch = raw.trim().replace(/^@|^https?:\/\/t\.me\/(s\/)?/g, "").split(/[/?]/)[0];
    if (!/^[A-Za-z0-9_]{4,64}$/.test(ch)) continue;
    try {
      const html = await (await fetch(`https://t.me/s/${ch}`, { headers: { "user-agent": "Mozilla/5.0" } })).text();
      const parts = html.split('class="tgme_widget_message_wrap').slice(1);
      for (const p of parts.slice(-15)) {
        const post = p.match(/data-post="([^"]+)"/)?.[1];
        const date = p.match(/<time[^>]*datetime="([^"]+)"/)?.[1];
        const body = p.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/)?.[1];
        if (!post || !date || !body || new Date(date).getTime() < since) continue;
        const text = body.replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
        if (text.length > 30) out.push({ url: `https://t.me/${post}`, text: text.slice(0, 700), date, channel: ch });
      }
    } catch { /* channel unavailable – skip */ }
  }
  return out.slice(-40);
}

/** One research run. Returns how many stories were saved for review. */
export async function rpResearchRound(force = false) {
  const cfg = await setting<Cfg>("rp_engine", 0);
  if (!cfg?.enabled && !force) return 0;
  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const { count } = await sb.from("ai_usage").select("*", { count: "exact", head: true }).eq("operation", "rp_research").gte("created_at", dayStart.toISOString());
  if (!force && (count ?? 0) >= (cfg.research_per_day ?? 2)) return 0;

  const model = cfg.research_model;
  // estimate: searches + ~60k input tokens (search results) + 4k output
  const est = (cfg.max_searches ?? 6) * 0.01 + ((await tokenCost(model, 60_000, 4_000)) ?? 0.2);
  await rpBudget(est);

  const { data: recent } = await sb.from("rp_stories").select("title").order("created_at", { ascending: false }).limit(30);
  const today = new Date().toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });
  const prompt = `היום ${today}. חפש עכשיו את העדכונים האחרונים בנושאי העמוד והחזר עד 2 סיפורים שעומדים בכללים.
${cfg.topics ? `דגשים: ${cfg.topics}\n` : ""}אל תחזור על סיפורים שכבר הוכנו: ${(recent ?? []).map((r) => r.title).join(" | ") || "אין"}`;

  const leads = await telegramLeads(cfg.telegram_channels ?? []);
  const found = new Map<string, { title: string; page_age?: string }>();
  for (const l of leads) found.set(l.url, { title: `טלגרם @${l.channel}`, page_age: l.date });
  const leadText = leads.length ? `\n\nפוסטים אחרונים מערוצי טלגרם ציבוריים (רמזים בלבד – טענה עד שמאומת בחיפוש; מותר לצטט כמקור עם הקישור שלהם):\n${leads.map((l) => `[${l.url} · ${l.date}] ${l.text}`).join("\n---\n")}` : "";
  const messages: any[] = [{ role: "user", content: prompt + leadText }];
  const cited: string[] = [];
  let inT = 0, outT = 0, searches = 0, text = "";
  for (let turn = 0; turn < 3; turn++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 4000, system: SYSTEM, messages,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: cfg.max_searches ?? 6, user_location: { type: "approximate", country: "IL", timezone: "Asia/Jerusalem" } }],
      }),
    });
    const j: any = await r.json();
    if (!r.ok) { await setIntegration("claude", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`Claude: ${j?.error?.message ?? r.status}`); }
    await setIntegration("claude", true);
    inT += j.usage?.input_tokens ?? 0; outT += j.usage?.output_tokens ?? 0; searches += j.usage?.server_tool_use?.web_search_requests ?? 0;
    for (const b of j.content ?? []) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const x of b.content) if (x.url) found.set(x.url, { title: x.title, page_age: x.page_age });
      if (b.type === "text") { text += b.text; for (const c of b.citations ?? []) if (c.cited_text) cited.push(c.cited_text); }
    }
    if (j.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: j.content });
  }
  const cost = ((await tokenCost(model, inT, outT)) ?? 0) + searches * 0.01;
  await record("anthropic", model, "rp_research", inT, outT, cost);

  let out: { stories: any[] };
  try { out = parseJSON(text.slice(text.lastIndexOf('{"stories"') >= 0 ? text.lastIndexOf('{"stories"') : 0)); } catch { await log("rp_research_bad", "rp_stories", null, { title: "המחקר החזיר תשובה לא תקינה – לא נשמר דבר" }); return 0; }

  let saved = 0;
  for (const st of (out.stories ?? []).slice(0, 2)) {
    // fact check against what the search really returned
    const facts: any[] = [];
    for (const f of st.facts ?? []) {
      const srcs = (f.sources ?? []).filter((u: string) => found.has(u));
      if (!srcs.length) continue; // a source the search never returned = invented → dropped
      const outlets = new Set(srcs.map(host));
      const official = srcs.some((u: string) => OFFICIAL.test(host(u)));
      const isFact = f.kind === "fact" && (outlets.size >= 2 || official);
      facts.push({ text: String(f.text), kind: isFact ? "fact" : "claim", by: f.by ?? (isFact ? null : [...outlets].join(", ")), sources: srcs });
    }
    if (!facts.length) continue;
    const quoteOk = st.quote?.text && cited.some((c) => c.includes(String(st.quote.text).slice(0, 40)));
    const urls = [...new Set(facts.flatMap((f) => f.sources))];
    const sources = urls.map((u) => ({ url: u, outlet: host(u), title: found.get(u)?.title ?? "", page_age: found.get(u)?.page_age ?? null }));
    const allClaims = facts.every((f) => f.kind === "claim");
    let subtitle = String(st.subtitle ?? "").slice(0, 70);
    if (allClaims && !/^לפי/.test(subtitle)) subtitle = `לפי הדיווח: ${subtitle}`.slice(0, 70);
    const visual = st.visual?.kind === "official_free" && st.visual.url && found.has(st.visual.url) && OFFICIAL.test(host(st.visual.url))
      ? st.visual : { kind: "user_footage", note: st.visual?.note ?? "צריך תיעוד שיש לך זכות להשתמש בו" };
    const { error } = await sb.from("rp_stories").insert({
      title: String(st.title).slice(0, 200), event_date: /^\d{4}-\d{2}-\d{2}$/.test(st.event_date ?? "") ? st.event_date : null, location: st.location ?? null,
      facts, sources, headline: String(st.headline ?? "").slice(0, 44), headline_red: st.headline_red ? String(st.headline_red).slice(0, 22) : null, subtitle,
      caption: st.caption ?? null, visual,
      checks: { ...(st.checks ?? {}), quote: quoteOk ? st.quote : null, quote_dropped: !!st.quote?.text && !quoteOk, all_claims: allClaims },
      cost_usd: cost / Math.max(1, (out.stories ?? []).length),
    });
    if (!error) saved++;
  }
  await log("rp_research", "rp_stories", null, { title: `מחקר "הפגנות הימין": ${saved} סיפורים לבדיקה · ${searches} חיפושים · $${cost.toFixed(3)}` });
  if (saved) await notify("הפגנות הימין: סיפור חדש לבדיקה", `${saved} סיפורים עם מקורות מחכים לך`, "/protests");
  return saved;
}

/** Abstract editorial illustration (never a real person, never a fake "photo" of an event) for a post without footage. */
export async function rpIllustrate(mediaId: string) {
  const { data: m } = await sb.from("media_items").select("*").eq("id", mediaId).single();
  const req = m?.brand_request;
  if (!m || !req?.ai_prompt) throw new Error("חסר תיאור לאיור");
  const cfg = await setting<Cfg>("rp_engine", 0);
  const p = (await setting<any>("ai_prices", 0))?.[cfg!.image_model] ?? { in: 5, out: 30 };
  // gpt-image-2 medium 1024x1536 ≈ $0.041 (OpenAI guide); estimate high side
  await rpBudget(cfg!.image_quality === "high" ? 0.17 : 0.05);
  const prompt = `Editorial background illustration for a news graphic, flat graphic style, dark black and deep red palette, dramatic lighting.
Subject (symbolic only): ${String(req.ai_prompt).slice(0, 400)}.
Strict rules: no real or identifiable people, no faces, no photorealism, must not look like a photograph or documentation of a real event, no text, no letters, no logos, no flags of real organisations.`;
  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${key("OPENAI_API_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({ model: cfg!.image_model, prompt, size: cfg!.image_size, quality: cfg!.image_quality, n: 1 }),
  });
  const j: any = await r.json();
  if (!r.ok) { await setIntegration("openai", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`OpenAI: ${j?.error?.message ?? r.status}`); }
  await setIntegration("openai", true);
  const u = j.usage ?? {};
  const cost = ((u.input_tokens ?? 0) * (p.in ?? 5) + (u.output_tokens ?? 0) * (p.out ?? 30)) / 1_000_000;
  await record("openai", cfg!.image_model, "rp_image", u.input_tokens ?? 0, u.output_tokens ?? 0, cost, mediaId);
  const b64 = j.data?.[0]?.b64_json;
  if (!b64) throw new Error("OpenAI לא החזיר תמונה");
  const dir = await mkdtemp(join(tmpdir(), "ill-"));
  try {
    const f = join(dir, "ill.png");
    await writeFile(f, Buffer.from(b64, "base64"));
    const path = `uploads/${mediaId}/ai-illustration.png`;
    await uploadFile(path, f, "image/png");
    await sb.from("media_items").update({
      storage_path: path, mime: "image/png", status: "ready", kind: "image", editable: true, rights: "authorized",
      rights_notes: `איור שנוצר ב-${cfg!.image_model} (לא תיעוד)`, brand_request: { ...req, ai_illustration: true },
    }).eq("id", mediaId);
  } finally { await rm(dir, { recursive: true, force: true }); }
  await processRp(mediaId);
}

/** Daily cap notice when the line is blocked by its own monthly cap. */
export async function rpGuard(e: unknown) {
  if (e instanceof BudgetError) { await alert("rp-cap", "הפגנות הימין נעצר", (e as Error).message, "/protests"); return; }
  throw e;
}
