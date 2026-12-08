// Turns the variable-rate JPEG screencast into a constant 30fps H.264 file while recording.
// Screencast only emits a frame when the page repaints, so each slot is filled with the
// frame that was on screen at that time (the last one received).
import { spawn, type ChildProcess } from "node:child_process";
import { FFMPEG, FPS } from "./config.ts";

export function jpegSize(buf: Buffer): { w: number; h: number } | null {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

export function encoderArgs(): string[] {
  return process.platform === "darwin"
    ? ["-c:v", "h264_videotoolbox", "-b:v", "12M", "-allow_sw", "1"]
    : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"];
}

export class CfrEncoder {
  file: string;
  proc: ChildProcess | null = null;
  t0: number | null = null;
  written = 0;
  last: Buffer | null = null;
  width = 0;
  height = 0;
  stderr = "";
  closed: Promise<number> | null = null;

  constructor(file: string) {
    this.file = file;
  }

  private start(first: Buffer) {
    const size = jpegSize(first) ?? { w: 1920, h: 1080 };
    this.width = size.w - (size.w % 2);
    this.height = size.h - (size.h % 2);
    const W = this.width, H = this.height;
    this.proc = spawn(FFMPEG ?? "ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "pipe:0",
      "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p`,
      ...encoderArgs(), "-r", String(FPS),
      "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
      this.file,
    ], { stdio: ["pipe", "ignore", "pipe"] });
    this.proc.stderr!.on("data", (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.proc.stdin!.on("error", () => {});
    this.closed = new Promise((res) => {
      this.proc!.on("close", (code) => res(code ?? -1));
      this.proc!.on("error", (e) => { this.stderr += `\n${e.message}`; res(-1); });
    });
  }

  /** Session-relative seconds of the video timeline origin (wall-clock seconds). */
  get origin() { return this.t0; }

  push(frame: Buffer, ts: number) {
    if (this.t0 === null) { this.t0 = ts; this.start(frame); }
    this.flushTo(ts);
    this.last = frame;
  }

  flushTo(ts: number) {
    if (this.t0 === null || !this.last || !this.proc) return;
    const target = Math.floor((ts - this.t0) * FPS);
    while (this.written < target) { this.proc.stdin!.write(this.last); this.written++; }
  }

  async finish(ts: number): Promise<{ frames: number; duration: number; code: number }> {
    if (!this.proc) return { frames: 0, duration: 0, code: 0 };
    this.flushTo(ts);
    if (this.last) { this.proc.stdin!.write(this.last); this.written++; }
    this.proc.stdin!.end();
    const code = await this.closed!;
    return { frames: this.written, duration: this.written / FPS, code };
  }
}
