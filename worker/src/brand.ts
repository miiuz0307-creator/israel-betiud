/**
 * "ישראל בתיעוד" brand kit for every generated video: one palette, one typeface (Heebo),
 * the same animated opening, the same on-screen tag and the same closing card.
 */
export const BRAND = {
  name: "ישראל בתיעוד",
  slogan: "כי לתיעוד יש זיכרון.",
  navy: "0x0b1f3a",
  // ASS colours are &HAABBGGRR
  assWhite: "&H00FFFFFF", assRed: "&H003928D6", assNavy: "&H003A1F0B", assMuted: "&H00F0E1D8",
};

export const at = (s: number) => {
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
};
export const escAss = (s: string) => s.replace(/[{}]/g, (c) => (c === "{" ? "(" : ")")).replace(/\\/g, "/").replace(/\r?\n/g, "\\N");

/** A filled circle as an ASS vector drawing (no font glyph needed). */
const dot = (r: number) => `m ${r} 0 b ${r * 1.55} 0 ${r * 2} ${r * 0.45} ${r * 2} ${r} b ${r * 2} ${r * 1.55} ${r * 1.55} ${r * 2} ${r} ${r * 2} b ${r * 0.45} ${r * 2} 0 ${r * 1.55} 0 ${r} b 0 ${r * 0.45} ${r * 0.45} 0 ${r} 0`;
const rect = (w: number, h: number) => `m 0 0 l ${w} 0 l ${w} ${h} l 0 ${h}`;

/** Wordmark: red recording dot + "ישראל בתיעוד", centred at (x,y). */
export function wordmark(start: number, end: number, x: number, y: number, size: number, animate = true, dotAt = 2.2): string[] {
  const r = Math.round(size * 0.2);
  const anim = animate ? `\\fad(250,200)\\t(0,450,\\fscx100\\fscy100)\\fscx86\\fscy86` : "";
  return [
    `Dialogue: 5,${at(start)},${at(end)},Brand,,0,0,0,,{\\an5\\pos(${x},${y})\\fs${size}${anim}}${BRAND.name}`,
    `Dialogue: 5,${at(start + (animate ? 0.3 : 0))},${at(end)},Brand,,0,0,0,,{\\an5\\pos(${x + Math.round(size * dotAt)},${y - Math.round(r * 0.6)})\\p1\\bord0\\shad0\\c${BRAND.assRed}${animate ? "\\fad(200,200)" : ""}}${dot(r)}{\\p0}`,
  ];
}

/** Red underline that sweeps in from the right (Hebrew reading direction). */
export function sweep(start: number, end: number, cx: number, y: number, w: number, h = 8): string {
  return `Dialogue: 4,${at(start)},${at(end)},Brand,,0,0,0,,{\\an7\\move(${cx + w / 2},${y},${cx - w / 2},${y},0,500)\\clip(${cx - w / 2},${y - 2},${cx + w / 2},${y + h + 2})\\p1\\bord0\\shad0\\c${BRAND.assRed}}${rect(w, h)}{\\p0}`;
}

/** Small persistent brand tag shown on top of every clip and card. */
export function chip(start: number, end: number, W: number, H: number, vertical: boolean, centered = vertical): string[] {
  const size = Math.round(H / (vertical ? 44 : 34));
  const w = Math.round(size * 7.4), hh = Math.round(size * 1.8);
  const cx = centered ? W / 2 : W - Math.round(W * 0.025) - w / 2, cy = Math.round(H * (vertical ? 0.045 : 0.065));
  return [
    `Dialogue: 3,${at(start)},${at(end)},Brand,,0,0,0,,{\\an7\\pos(${Math.round(cx - w / 2)},${Math.round(cy - hh / 2)})\\p1\\bord0\\shad0\\c${BRAND.assNavy}\\alpha&H20&}${rect(w, hh)}{\\p0}`,
    ...wordmark(start, end, Math.round(cx - size * 0.45), cy, size, false, 2.6),
  ];
}

export function brandStyles(W: number, H: number, vertical: boolean) {
  const base = Math.round(H / (vertical ? 30 : 22));
  return `Style: Brand,Heebo ExtraBold,${base},${BRAND.assWhite},${BRAND.assWhite},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`;
}
