/**
 * The system's own WhatsApp number (linked device). It only posts into the Groupush control group;
 * Groupush copies from there to the distribution groups. Low volume, no bulk sending.
 */
import makeWASocket, { BufferJSON, DisconnectReason, initAuthCreds, proto, makeCacheableSignalKeyStore, Browsers, type WASocket, type AuthenticationCreds, type SignalDataTypeMap } from "baileys";
import pino from "pino";
import QRCode from "qrcode";
import { readFile } from "node:fs/promises";
import { sb, setting, saveSetting, log, setIntegration } from "./sb.js";

const silent = pino({ level: "silent" }) as any;
let sock: WASocket | null = null;
let connected = false;
let starting = false;

// ---------------------------------------------------------------- auth state stored in the database (worker-only table)
async function readKey(id: string) {
  const { data } = await sb.from("wa_auth").select("value").eq("id", id).maybeSingle();
  return data ? JSON.parse(data.value, BufferJSON.reviver) : null;
}
async function writeKey(id: string, value: unknown) {
  if (value == null) await sb.from("wa_auth").delete().eq("id", id);
  else await sb.from("wa_auth").upsert({ id, value: JSON.stringify(value, BufferJSON.replacer), updated_at: new Date().toISOString() });
}
async function dbAuthState() {
  const creds: AuthenticationCreds = (await readKey("creds")) ?? initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          await Promise.all(ids.map(async (id) => {
            let v = await readKey(`${type}-${id}`);
            if (type === "app-state-sync-key" && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            if (v) out[id] = v;
          }));
          return out;
        },
        set: async (data: any) => {
          for (const type of Object.keys(data)) for (const id of Object.keys(data[type])) await writeKey(`${type}-${id}`, data[type][id]);
        },
      },
    },
    saveCreds: () => writeKey("creds", creds),
  };
}

async function setLink(v: Record<string, unknown>) {
  await saveSetting("wa_link", { ...v, updated_at: new Date().toISOString() });
}

async function syncGroups() {
  if (!sock) return;
  const all = await sock.groupFetchAllParticipating();
  const me = sock.user?.id?.split(":")[0];
  const rows = Object.values(all).map((g: any) => ({
    jid: g.id, subject: g.subject, participants: g.participants?.length ?? null,
    i_am_admin: !!g.participants?.find((p: any) => p.id?.split("@")[0]?.split(":")[0] === me && p.admin), updated_at: new Date().toISOString(),
  }));
  if (rows.length) await sb.from("wa_groups").upsert(rows);
}

/** Start (or resume) the linked device. With `pairPhone` a pairing code is produced instead of a QR. */
export async function startWa(pairPhone?: string) {
  if (starting || connected) return;
  starting = true;
  const { state, saveCreds } = await dbAuthState();
  const s = makeWASocket({ auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys as any, silent) }, logger: silent, browser: Browsers.ubuntu("Chrome"), markOnlineOnConnect: false, syncFullHistory: false });
  sock = s;
  let pairingAsked = false;
  s.ev.on("creds.update", saveCreds);
  s.ev.on("connection.update", async (u) => {
    if (u.qr) {
      if (pairPhone && !pairingAsked && !state.creds.registered) {
        pairingAsked = true;
        try { const code = await s.requestPairingCode(pairPhone.replace(/\D/g, "")); await setLink({ status: "pairing", pairing_code: code, phone: pairPhone }); }
        catch (e) { await setLink({ status: "error", error: (e as Error).message }); }
      } else if (!pairPhone) {
        await setLink({ status: "qr", qr: await QRCode.toDataURL(u.qr, { margin: 1, width: 360 }) });
      }
    }
    if (u.connection === "open") {
      connected = true; starting = false;
      await setLink({ status: "connected", me: s.user?.id?.split(":")[0] ?? null, name: s.user?.name ?? null });
      await setIntegration("wa_sender", true);
      await log("wa_connected", "settings", "wa_link", { title: "מספר הוואטסאפ של המערכת מחובר" });
      await syncGroups().catch(() => {});
    }
    if (u.connection === "close") {
      connected = false; starting = false; sock = null;
      const code = (u.lastDisconnect?.error as any)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        await sb.from("wa_auth").delete().neq("id", "");
        await setLink({ status: "logged_out" });
        await setIntegration("wa_sender", false, "המספר נותק מהטלפון (Linked devices)");
      } else {
        const hadCreds = !!(await readKey("creds"))?.registered;
        if (hadCreds) setTimeout(() => startWa().catch(() => {}), 5_000);
        else await setLink({ status: "disconnected" });
      }
    }
  });
  s.ev.on("groups.upsert", () => { syncGroups().catch(() => {}); });
  s.ev.on("groups.update", () => { syncGroups().catch(() => {}); });
}

/** Called every few seconds: resume a saved session, or act on a link / logout request from the admin. */
export async function waSupervisor() {
  const req = await setting<any>("wa_link_request", 0);
  if (req?.action) {
    await saveSetting("wa_link_request", { action: null });
    if (req.action === "logout") {
      try { await sock?.logout(); } catch { /* ignore */ }
      await sb.from("wa_auth").delete().neq("id", "");
      connected = false; sock = null;
      await setLink({ status: "disconnected" });
      return;
    }
    if (req.action === "refresh_groups") { await syncGroups().catch(() => {}); return; }
    if (!connected) {
      try { sock?.end(undefined); } catch { /* ignore */ }
      sock = null; starting = false;
      await startWa(req.action === "pair" ? req.phone : undefined);
    }
    return;
  }
  if (!connected && !starting && (await readKey("creds"))?.registered) await startWa();
}

export const waReady = () => connected && !!sock;

function need() { if (!sock || !connected) throw new Error("מספר הוואטסאפ של המערכת לא מחובר"); return sock; }

export async function waSendText(jid: string, text: string) {
  const r = await need().sendMessage(jid, { text });
  return r?.key;
}
export async function waSendVideo(jid: string, file: string, caption: string) {
  const r = await need().sendMessage(jid, { video: await readFile(file), caption, mimetype: "video/mp4" });
  return r?.key;
}
export async function waEdit(jid: string, key: any, text: string) { await need().sendMessage(jid, { text, edit: key }); }
export async function waDelete(jid: string, key: any) { await need().sendMessage(jid, { delete: key }); }
