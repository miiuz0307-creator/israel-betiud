import { readFile } from "node:fs/promises";
import { MissingKeyError } from "./ai.js";

const token = () => {
  const t = process.env.TELEGRAM_BOT_TOKEN;
  if (!t) throw new MissingKeyError("TELEGRAM_BOT_TOKEN לא מוגדר בשרת");
  return t;
};

export class TgError extends Error { constructor(msg: string, public code: number) { super(msg); } }

async function call(method: string, body: Record<string, unknown> | FormData) {
  const isForm = body instanceof FormData;
  const r = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
    method: "POST", ...(isForm ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new TgError(`Telegram ${method}: ${j.description ?? r.status}`, j.error_code ?? r.status);
  return j.result;
}

export const getMe = () => call("getMe", {});
export const getChat = (chatId: string) => call("getChat", { chat_id: chatId });

export async function sendText(chatId: string, text: string, replyTo?: number) {
  const r = await call("sendMessage", { chat_id: chatId, text: text.slice(0, 4096), link_preview_options: { is_disabled: false }, ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}) });
  return r.message_id as number;
}

export async function sendVideo(chatId: string, file: string, caption: string) {
  const fd = new FormData();
  fd.append("chat_id", chatId);
  fd.append("caption", caption.slice(0, 1024));
  fd.append("supports_streaming", "true");
  fd.append("video", new Blob([await readFile(file)], { type: "video/mp4" }), "israel-betiud.mp4");
  const r = await call("sendVideo", fd);
  return r.message_id as number;
}

export const editText = (chatId: string, id: number, text: string) => call("editMessageText", { chat_id: chatId, message_id: id, text: text.slice(0, 4096) });
export const editCaption = (chatId: string, id: number, caption: string) => call("editMessageCaption", { chat_id: chatId, message_id: id, caption: caption.slice(0, 1024) });
export const deleteMsg = (chatId: string, id: number) => call("deleteMessage", { chat_id: chatId, message_id: id });
