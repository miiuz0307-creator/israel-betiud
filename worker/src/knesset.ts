import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mammoth from "mammoth";
import { sb, setting, saveSetting, log, setIntegration } from "./sb.js";
import { run } from "./ffmpeg.js";
import type { Segment } from "./ai.js";

export async function odata(path: string) {
  const cfg = await setting<any>("knesset", 60_000);
  const r = await fetch(`${cfg.odata_base}/${path}`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`Knesset OData HTTP ${r.status}: ${path.slice(0, 80)}`);
  return (await r.json()) as any;
}
const enc = encodeURIComponent;

// ---------------------------------------------------------------- factions
export async function syncFactions() {
  const st = await setting<any>("knesset_factions_state", 0) ?? {};
  if (st.synced_at && Date.now() - new Date(st.synced_at).getTime() < 24 * 3600_000) return 0;
  let cursor = 0, total = 0;
  for (let i = 0; i < 80; i++) {
    const j = await odata(`KNS_PersonToPosition?$filter=${enc(`FactionID ne null and KnessetNum ge 20 and Id gt ${cursor}`)}&$orderby=Id&$top=100`);
    const rows = (j.value ?? []).filter((v: any) => v.FactionName).map((v: any) => ({
      id: v.Id, person_id: v.PersonID, faction_id: v.FactionID, faction_name: v.FactionName, knesset_num: v.KnessetNum, start_date: v.StartDate, finish_date: v.FinishDate,
    }));
    if (rows.length) await sb.from("mk_factions").upsert(rows, { onConflict: "id" });
    total += rows.length;
    if (!(j.value ?? []).length || (j.value ?? []).length < 100) break;
    cursor = Math.max(...j.value.map((v: any) => v.Id));
  }
  await saveSetting("knesset_factions_state", { synced_at: new Date().toISOString(), rows: total });
  return total;
}

export async function factionAt(personId: number, date: string): Promise<string | null> {
  const { data } = await sb.from("mk_factions").select("faction_name, start_date, finish_date").eq("person_id", personId);
  const t = new Date(date).getTime();
  const hit = (data ?? []).find((f) => (!f.start_date || new Date(f.start_date).getTime() <= t + 86400_000) && (!f.finish_date || new Date(f.finish_date).getTime() >= t - 86400_000));
  return hit?.faction_name ?? null;
}

/** All MK results for one plenum vote. */
export async function voteResults(voteId: number) {
  const out: { mk: number; name: string; result: string }[] = [];
  for (let skip = 0; skip < 400; skip += 100) {
    const j = await odata(`KNS_PlenumVoteResult?$filter=${enc(`VoteID eq ${voteId}`)}&$top=100&$skip=${skip}`);
    for (const v of j.value ?? []) out.push({ mk: v.MkId, name: `${v.FirstName ?? ""} ${v.LastName ?? ""}`.trim(), result: v.ResultDesc ?? "" });
    if ((j.value ?? []).length < 100) break;
  }
  return out;
}

// ---------------------------------------------------------------- protocols (official transcripts with named speakers)
const dateFromName = (s: string) => {
  const m = s?.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], 9)).toISOString() : null;
};

async function insertProtocols(rows: any[], prio: number, enqueue: (id: string, p: number) => Promise<void>) {
  if (!rows.length) return 0;
  const { data, error } = await sb.from("media_items").upsert(rows, { onConflict: "url_hash", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  for (const d of data ?? []) await enqueue(d.id, prio);
  return data?.length ?? 0;
}

/** New committee + plenum protocols (newest first) and a paced backfill from the configured date. */
export async function protocolsRound(enqueue: (id: string, p: number) => Promise<void>) {
  const cfg = await setting<any>("knesset_protocols", 0);
  if (!cfg?.enabled) return 0;
  let added = 0;
  const committeeRow = (v: any) => ({
    title: v.DocumentName ?? "פרוטוקול ועדה", original_url: v.FilePath, kind: "article", status: "ready", editable: false,
    rights: "public_domain", rights_notes: "פרוטוקול רשמי של הכנסת", published_at: dateFromName(v.DocumentName),
    analysis_status: "queued", metadata: { knesset_doc: true, doc_type: "committee", doc_id: v.Id, session_id: v.CommitteeSessionID, format: v.ApplicationDesc },
  });
  // fresh committee protocols
  const fresh = await odata(`KNS_DocumentCommitteeSession?$filter=${enc("GroupTypeID eq 23")}&$orderby=Id desc&$top=${cfg.per_round ?? 15}`);
  added += await insertProtocols((fresh.value ?? []).filter((v: any) => /DOC/i.test(v.ApplicationDesc ?? "")).map(committeeRow), 4, enqueue);

  // backfill committee protocols from `since`
  const filter = cfg.committee_cursor ? `GroupTypeID eq 23 and Id gt ${cfg.committee_cursor}` : `GroupTypeID eq 23 and LastUpdatedDate ge ${cfg.since}T00:00:00Z`;
  const back = await odata(`KNS_DocumentCommitteeSession?$filter=${enc(filter)}&$orderby=Id&$top=${cfg.per_round ?? 15}`);
  const bv = (back.value ?? []) as any[];
  added += await insertProtocols(bv.filter((v) => /DOC/i.test(v.ApplicationDesc ?? "")).map(committeeRow), 9, enqueue);
  if (bv.length) cfg.committee_cursor = Math.max(...bv.map((v) => v.Id));

  // plenum protocols
  const pf = cfg.plenum_cursor ? `Id gt ${cfg.plenum_cursor}` : `LastUpdatedDate ge ${cfg.since}T00:00:00Z`;
  const pl = await odata(`KNS_DocumentPlenumSession?$filter=${enc(`${pf} and (contains(GroupTypeDesc,'פרוטוקול') or contains(GroupTypeDesc,'דברי הכנסת'))`)}&$orderby=Id&$top=10`);
  const pv = (pl.value ?? []) as any[];
  const plRows: any[] = [];
  for (const v of pv.filter((x) => /DOC/i.test(x.ApplicationDesc ?? ""))) {
    let date: string | null = null;
    try { const s = await odata(`KNS_PlenumSession(${v.PlenumSessionID})`); date = s.StartDate ?? null; } catch { /* keep null */ }
    plRows.push({
      title: `${v.GroupTypeDesc} – ישיבת מליאה${date ? " " + new Date(date).toLocaleDateString("he-IL") : ""}`, original_url: v.FilePath, kind: "article", status: "ready",
      editable: false, rights: "public_domain", rights_notes: "פרוטוקול רשמי של הכנסת", published_at: date, analysis_status: "queued",
      metadata: { knesset_doc: true, doc_type: "plenum", doc_id: v.Id, session_id: v.PlenumSessionID, format: v.ApplicationDesc },
    });
  }
  added += await insertProtocols(plRows, 5, enqueue);
  if (pv.length) cfg.plenum_cursor = Math.max(...pv.map((v) => v.Id));
  await saveSetting("knesset_protocols", cfg);
  if (added) await log("protocols_found", "media_items", null, { title: `${added} פרוטוקולים חדשים מהכנסת` });
  return added;
}

const ROLE_RE = /^(?:היו"ר|היו״ר|יו"ר הוועדה|יו״ר הוועדה|יו"ר|יו״ר|השר|השרה|סגן השר|סגנית השר|סגן יו"ר הכנסת|ח"כ|ח״כ|חבר הכנסת|חברת הכנסת|ראש הממשלה|מ"מ היו"ר)\s+/;
const NOT_SPEAKER = /^(סדר[- ]היום|נכחו|חברי הוועדה|חברי הכנסת|מוזמנים|ייעוץ משפטי|מנהל[ת]? הוועדה|רישום פרלמנטרי|רשמ[הת] פרלמנטרי|קצרנ|הישיבה נפתחה|הישיבה ננעלה|נושא|הצבעה|בעד|נגד|נמנעים|תוצאות|מסקנות|החלטה|פרוטוקול)/;

export function cleanSpeaker(raw: string) {
  let s = raw.replace(/<<[^>]*>>/g, "").replace(/\s+/g, " ").trim().replace(/:$/, "").trim();
  const party = s.match(/\(([^)]+)\)\s*$/)?.[1] ?? null;
  s = s.replace(/\([^)]*\)\s*$/, "").trim();
  for (let i = 0; i < 3; i++) s = s.replace(ROLE_RE, "").trim();
  return { name: s, party };
}

/** Turn protocol text into speaker-labelled segments. Speaker labels come from the protocol itself, not from a model. */
export function parseProtocol(text: string): Segment[] {
  // the speeches start after the attendance lists; skip the header block when its end can be found
  const body = text.replace(/\r/g, "");
  const startIdx = body.search(/\n\s*(?:<<\s*יור\s*>>|היו"ר|היו״ר)[^\n]{0,80}:\s*(?:<<\s*יור\s*>>)?\s*\n/);
  const lines = (startIdx > 0 ? body.slice(startIdx) : body).split("\n").map((l) => l.trim());
  const segs: Segment[] = [];
  let speaker: string | null = null, buf: string[] = [];
  const flush = () => {
    const t = buf.join(" ").replace(/\s+/g, " ").trim();
    if (speaker && t.length > 40) {
      for (let i = 0; i < t.length; i += 1100) segs.push({ id: segs.length, start: 0, end: 0, speaker, text: t.slice(i, i + 1100) });
    }
    buf = [];
  };
  for (const l of lines) {
    if (!l) continue;
    const tagged = /<<\s*(דובר|יור|דובר_המשך|אורח|קריאה)\s*>>/.test(l);
    const plain = !tagged && l.length <= 90 && /:$/.test(l) && /[א-ת]/.test(l) && l.split(/\s+/).length <= 9 && !NOT_SPEAKER.test(l);
    if (tagged || plain) {
      if (/<<\s*קריאה\s*>>/.test(l)) { flush(); speaker = null; continue; } // heckling – not a speech
      const { name } = cleanSpeaker(l);
      if (name && name.length >= 4 && !NOT_SPEAKER.test(name)) { flush(); speaker = name; continue; }
    }
    if (speaker) buf.push(l);
  }
  flush();
  return segs;
}

export async function protocolText(url: string): Promise<string> {
  const r = await fetch(url, { headers: { "user-agent": "IsraelBetiud/1.0 (+archive)" } });
  if (!r.ok) throw new Error(`הורדת פרוטוקול נכשלה: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const head = buf.subarray(0, 8);
  if (head[0] === 0x50 && head[1] === 0x4b) return (await mammoth.extractRawText({ buffer: buf })).value; // docx
  const dir = await mkdtemp(join(tmpdir(), "pr-"));
  try {
    const f = join(dir, "doc");
    await writeFile(f, buf);
    if (head[0] === 0xd0 && head[1] === 0xcf) { // legacy .doc (OLE)
      try { return (await run("catdoc", ["-d", "utf-8", "-w", f], 120_000)).stdout; }
      catch { return (await run("antiword", ["-m", "UTF-8.txt", "-w", "0", f], 120_000)).stdout; }
    }
    const asText = buf.toString("utf8");
    if (asText.startsWith("{\\rtf")) return (await run("unrtf", ["--text", f], 120_000)).stdout;
    if (/<html|<body/i.test(asText.slice(0, 2000))) return asText.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, " ");
    return asText;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function protocolSegments(m: any): Promise<Segment[]> {
  const text = await protocolText(m.original_url);
  const segs = parseProtocol(text);
  if (!segs.length) throw new Error(`לא זוהו דוברים בפרוטוקול (${text.length} תווים)`);
  await setIntegration("knesset", true);
  return segs;
}
