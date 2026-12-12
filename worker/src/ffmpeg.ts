import { spawn } from "node:child_process";

export function run(cmd: string, args: string[], timeoutMs = 10 * 60_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${cmd} timeout`)); }, timeoutMs);
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.split("\n").filter(Boolean).slice(-3).join(" | ")}`));
    });
  });
}

export type Probe = {
  duration: number | null; width: number | null; height: number | null;
  videoCodec: string | null; audioCodec: string | null; fps: number | null; bitrate: number | null; format: string | null;
};

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], 120_000);
  const j = JSON.parse(stdout);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video");
  const a = (j.streams ?? []).find((s: any) => s.codec_type === "audio");
  let fps: number | null = null;
  if (v?.avg_frame_rate && v.avg_frame_rate.includes("/")) {
    const [n, d] = v.avg_frame_rate.split("/").map(Number);
    fps = d ? Math.round((n / d) * 100) / 100 : null;
  }
  const dur = Number(j.format?.duration ?? v?.duration);
  return {
    duration: Number.isFinite(dur) ? Math.round(dur * 100) / 100 : null,
    width: v?.width ?? null, height: v?.height ?? null,
    videoCodec: v?.codec_name ?? null, audioCodec: a?.codec_name ?? null, fps,
    bitrate: j.format?.bit_rate ? Number(j.format.bit_rate) : null,
    format: j.format?.format_name ?? null,
  };
}

export async function thumbnail(file: string, out: string, atSec: number) {
  await run("ffmpeg", ["-y", "-ss", String(atSec), "-i", file, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", out], 120_000);
}

export async function ffmpegVersion() {
  const { stdout } = await run("ffmpeg", ["-version"], 15_000);
  return stdout.split("\n")[0];
}
