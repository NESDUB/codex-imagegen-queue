// Runs one image job through `codex exec`, using Codex's built-in image_gen tool (the imagegen
// skill's default path: ChatGPT/Codex login, no OPENAI_API_KEY). Returns the generated files.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { JobSpec } from "../schema/job";

export interface CodexResult {
  readonly ok: boolean;
  readonly threadId?: string;
  readonly images: readonly string[];
  readonly rateLimited: boolean;
  readonly message: string;
  readonly exitCode: number | null;
}

export interface RunnerOptions {
  readonly codexBin?: string;
  readonly codexHome?: string;
  readonly timeoutMs?: number;
  readonly cwd: string;
  readonly onEvent?: (line: string) => void;
}

const RATE_LIMIT_RE = /rate.?limit|usage limit|too many requests|\b429\b|quota|try again (in|later)/i;

export function codexHome(override?: string): string {
  return override ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
}

/** PNG/WebP/JPEG files under generated_images modified at or after `since`. */
export function imagesSince(root: string, since: number): string[] {
  const dir = join(root, "generated_images");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(png|webp|jpe?g)$/i.test(e.name) && statSync(p).mtimeMs >= since) out.push(p);
    }
  };
  walk(dir);
  return out.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

export function buildArgs(spec: JobSpec, cwd: string): string[] {
  const args = [
    "exec", "--json", "--skip-git-repo-check", "--ephemeral",
    "--sandbox", "read-only",
    // Non-interactive: an approval prompt would be rejected anyway, so never ask.
    "-c", 'approval_policy="never"',
    "-C", cwd
  ];
  if (spec.model) args.push("-m", spec.model);
  for (const img of spec.images) args.push("-i", img);
  // `-i` takes several values, so without "--" it would swallow the prompt as another image path.
  args.push("--", spec.prompt);
  return args;
}

export function runCodex(spec: JobSpec, opts: RunnerOptions): Promise<CodexResult> {
  const home = codexHome(opts.codexHome);
  const started = Date.now() - 1000;
  return new Promise((resolve) => {
    // stdin must be closed: with an open stdin `codex exec` waits for more prompt input.
    const child = spawn(opts.codexBin ?? "codex", buildArgs(spec, opts.cwd), { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let threadId: string | undefined, lastText = "", errors: string[] = [], buf = "", stderr = "";
    const timer = setTimeout(() => { errors.push("timed out"); child.kill("SIGTERM") }, opts.timeoutMs ?? 15 * 60_000);
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        opts.onEvent?.(line);
        try {
          const e = JSON.parse(line) as { type?: string; thread_id?: string; message?: string; error?: { message?: string }; item?: { type?: string; text?: string } };
          if (e.type === "thread.started" && e.thread_id) threadId = e.thread_id;
          if (e.type === "item.completed" && e.item?.type === "agent_message" && e.item.text) lastText = e.item.text;
          if (e.type === "error" || e.type === "turn.failed") errors.push(e.message ?? e.error?.message ?? line);
        } catch { /* non-JSON line */ }
      }
    });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); if (stderr.length > 20000) stderr = stderr.slice(-20000) });
    child.on("close", (code) => {
      clearTimeout(timer);
      // Prefer the thread's own folder; fall back to anything new under generated_images.
      const threadDir = threadId ? join(home, "generated_images", threadId) : "";
      const images = threadDir && existsSync(threadDir)
        ? readdirSync(threadDir).filter((f) => /\.(png|webp|jpe?g)$/i.test(f)).map((f) => join(threadDir, f))
        : imagesSince(home, started);
      const errText = errors.join("; ");
      const stderrTail = stderr.split("\n").map((l) => l.trim()).filter((l) => l && !/^Reading (additional input|prompt) from stdin/.test(l)).slice(-3).join(" / ");
      const rateLimited = RATE_LIMIT_RE.test(errText) || RATE_LIMIT_RE.test(stderr);
      const text = [errText, stderrTail].filter(Boolean).join(" | ");
      const ok = code === 0 && images.length > 0;
      resolve({
        ok, threadId, images, rateLimited, exitCode: code,
        message: ok ? lastText || "generated" : text || (images.length ? `codex exited ${code}` : `no image was generated (codex exited ${code}; last reply: ${lastText.slice(0, 200) || "none"})`)
      });
    });
  });
}
