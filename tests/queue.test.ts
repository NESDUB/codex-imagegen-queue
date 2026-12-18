// Queue, presets and post-processing tests. A fake Codex runner stands in for `codex exec`,
// so these run offline and never spend image quota. Post-processing uses the real Python tools.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backoffSeconds, canTransition, validateSpec, type JobSpec } from "../src/schema/job";
import { buildPreset } from "../src/schema/presets";
import { buildArgs } from "../src/core/codex";
import { JobStore } from "../src/core/store";
import { processJob, runQueue, type Runner } from "../src/actions/worker";

const tmp = mkdtempSync(join(tmpdir(), "ciq-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Write a PNG with Pillow: a 200x100 canvas, transparent or not, with an opaque box at (50,20)-(90,60). */
function png(path: string, transparent: boolean): string {
  const r = spawnSync("python3", ["-c", `
from PIL import Image
im = Image.new('RGBA', (200, 100), (255, 255, 255, 0 if ${transparent ? "True" : "False"} else 255))
for x in range(50, 90):
    for y in range(20, 60):
        im.putpixel((x, y), (200, 30, 30, 255))
im.save(${JSON.stringify(path)})`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return path;
}

function size(path: string): [number, number] {
  const r = spawnSync("python3", ["-c", `from PIL import Image; print(*Image.open(${JSON.stringify(path)}).size)`], { encoding: "utf8" });
  const [w, h] = r.stdout.trim().split(" ").map(Number);
  return [w as number, h as number];
}

const source = png(join(tmp, "source.png"), false);
const spec = (over: Partial<JobSpec> = {}): JobSpec => {
  const p = buildPreset("cutout", { subject: "the red box", hasImages: true });
  return { prompt: p.prompt, images: [source], transparent: p.transparent, post: p.post, outDir: join(tmp, "out"), name: "box", ...over };
};
const fake = (file: string | null, extra: Partial<Awaited<ReturnType<Runner>>> = {}): Runner => async () => ({
  ok: file !== null, images: file ? [file] : [], rateLimited: false, message: file ? "DONE" : "no image", exitCode: file ? 0 : 1, threadId: "t-1", ...extra
});

describe("schema", () => {
  test("cutout preset asks for transparency and adds check + crop", () => {
    const p = buildPreset("cutout", { subject: "the play button", hasImages: true });
    expect(p.transparent).toBe(true);
    expect(p.prompt).toContain("transparent background");
    expect(p.prompt).toContain("the play button");
    expect(p.post.map((s) => s.kind)).toEqual(["alpha-check", "alpha-crop"]);
    expect(() => buildPreset("cutout", { subject: "x", hasImages: false })).toThrow();
  });
  test("validation rejects bad specs", () => {
    expect(validateSpec(spec())).toEqual([]);
    expect(validateSpec(spec({ name: "../escape" })).length).toBe(1);
    expect(validateSpec(spec({ outDir: "relative" })).length).toBe(1);
    expect(validateSpec(spec({ transparent: false })).length).toBe(2);
    expect(validateSpec(spec({ post: [{ kind: "exec", command: ["cp"] }] })).length).toBe(1);
  });
  test("transitions and backoff", () => {
    expect(canTransition("pending", "running")).toBe(true);
    expect(canTransition("done", "pending")).toBe(false);
    expect(canTransition("failed", "pending")).toBe(true);
    expect([1, 2, 3, 10].map(backoffSeconds)).toEqual([60, 120, 240, 3600]);
  });
  test("codex args close over images and never prompt for approval", () => {
    const args = buildArgs(spec({ model: "m1" }), "/w");
    expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(args).toContain('approval_policy="never"');
    expect(args[args.indexOf("-i") + 1]).toBe(source);
    expect(args[args.length - 2]).toBe("--");
    expect(args[args.length - 1]).toContain("transparent background");
  });
});

describe("worker", () => {
  test("a transparent result is checked, cropped to its alpha box and saved", async () => {
    const store = new JobStore(join(tmp, "q1"));
    const job = store.add(spec());
    const out = await processJob(store, job, { runner: fake(png(join(tmp, "gen1.png"), true)) });
    expect(out.state).toBe("done");
    expect(out.outputs).toEqual([join(tmp, "out", "box.png")]);
    expect(size(out.outputs[0] as string)).toEqual([40, 40]);
    expect(out.threadId).toBe("t-1");
  });

  test("an opaque result fails the alpha check and is retried, then fails", async () => {
    const store = new JobStore(join(tmp, "q2"));
    const job = store.add(spec({ name: "opaque" }));
    const runner = fake(png(join(tmp, "gen2.png"), false));
    let rec = await processJob(store, job, { runner, maxAttempts: 2 });
    expect(rec.state).toBe("pending");
    rec = await processJob(store, rec, { runner, maxAttempts: 2 });
    expect(rec.state).toBe("failed");
    expect(rec.error).toContain("post-processing");
    expect(existsSync(join(tmp, "out", "opaque.png"))).toBe(false);
  });

  test("rate limits requeue with a delay and do not spend an attempt", async () => {
    const store = new JobStore(join(tmp, "q3"));
    const job = store.add(spec({ name: "limited" }));
    const now = new Date("2026-01-01T00:00:00Z");
    const rec = await processJob(store, job, { runner: fake(null, { rateLimited: true, message: "usage limit" }), now: () => now });
    expect(rec.state).toBe("pending");
    expect(rec.attempts).toBe(0);
    expect(rec.notBefore).toBe("2026-01-01T00:01:00.000Z");
    expect(store.nextPending(now)).toBeUndefined();
  });

  test("runQueue drains jobs in order and releases its lock", async () => {
    const store = new JobStore(join(tmp, "q4"));
    store.add(spec({ name: "a" }));
    store.add(spec({ name: "b" }));
    const s = await runQueue(store, { runner: fake(png(join(tmp, "gen4.png"), true)) });
    expect(s).toEqual({ processed: 2, done: 2, failed: 0, requeued: 0 });
    expect(store.list("done").map((j) => j.spec.name).sort()).toEqual(["a", "b"]);
    expect(existsSync(join(store.root, "worker.lock"))).toBe(false);
  });

  test("exec steps receive {in} and {out}", async () => {
    const store = new JobStore(join(tmp, "q5"));
    const job = store.add(spec({ name: "exec", post: [{ kind: "exec", command: ["cp", "{in}", "{out}"] }] }));
    const out = await processJob(store, job, { runner: fake(png(join(tmp, "gen5.png"), true)) });
    expect(out.state).toBe("done");
    expect(size(out.outputs[0] as string)).toEqual([200, 100]);
  });
});
