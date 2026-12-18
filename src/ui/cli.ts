#!/usr/bin/env bun
// ciq: command line for the Codex image queue.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { JobSpec, PostStep } from "../schema/job";
import { buildPreset, type PresetName } from "../schema/presets";
import { JobStore } from "../core/store";
import { codexHome } from "../core/codex";
import { python, TOOLS_DIR } from "../core/postprocess";
import { runQueue } from "../actions/worker";

const HELP = `ciq - queue image jobs through Codex's built-in image generation (no API key)

Usage:
  ciq cutout <image> --subject "the play button" [--name NAME] [--out DIR]
  ciq add <cutout|edit|generate> --subject "..." [--image FILE]... [options]
  ciq batch <jobs.json|jobs.jsonl>        add many jobs (fields as below)
  ciq run [--watch]                       process the queue (one job at a time)
  ciq list [pending|running|done|failed]
  ciq show <id>
  ciq retry <id>                          put a failed job back in the queue
  ciq doctor                              check codex, python3 + Pillow, queue dir

Options:
  --queue DIR          queue folder (default $CIQ_HOME or ~/.local/share/codex-imagegen-queue)
  --out DIR            where finished images go (default <queue>/out)
  --name NAME          output file stem (default from the image or subject)
  --image FILE         source/reference image (repeatable)
  --transparent        edit/generate: ask for a transparent background
  --no-crop            cutout: skip the alpha bounding-box crop
  --threshold N        alpha-crop threshold 0-255 (default 0 keeps faint shadows)
  --min-transparent F  alpha-check minimum transparent share 0-1
  --exec "CMD {in} {out}"  extra post-processing command (repeatable)
  --model MODEL        Codex model override
  --prompt TEXT        use this prompt verbatim instead of the preset wording
  --max-attempts N     run: attempts per job before it fails (default 3)

Batch entries: {"preset":"cutout","subject":"...","images":["a.png"],"name":"x","out":"dir","transparent":false,"crop":true,"exec":[["cmd","{in}","{out}"]]}`;

type Opts = Record<string, string | boolean | string[] | undefined>;

function queueRoot(o: Opts): string {
  return resolve(String(o.queue ?? process.env.CIQ_HOME ?? join(homedir(), ".local/share/codex-imagegen-queue")));
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "image";

interface Request {
  preset: PresetName; subject: string; images: string[]; name?: string; out?: string;
  transparent?: boolean; crop?: boolean; threshold?: number; minTransparent?: number;
  exec?: string[][]; model?: string; prompt?: string;
}

function toSpec(req: Request, root: string, baseDir: string): JobSpec {
  const images = req.images.map((p) => resolve(baseDir, p));
  for (const p of images) if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`image not found: ${p}`);
  const preset = buildPreset(req.preset, { subject: req.subject, hasImages: images.length > 0, transparent: req.transparent });
  let post: PostStep[] = [...preset.post];
  if (req.crop === false) post = post.filter((s) => s.kind !== "alpha-crop");
  if (req.threshold !== undefined) post = post.map((s) => (s.kind === "alpha-crop" ? { ...s, threshold: req.threshold as number } : s));
  if (req.minTransparent !== undefined) post = post.map((s) => (s.kind === "alpha-check" ? { ...s, minTransparentFraction: req.minTransparent as number } : s));
  for (const cmd of req.exec ?? []) post.push({ kind: "exec", command: cmd });
  const firstImage = images[0];
  const defaultName = req.preset === "cutout" && firstImage
    ? `${basename(firstImage, extname(firstImage))}-${slug(req.subject)}`.slice(0, 100)
    : slug(req.subject);
  return {
    prompt: req.prompt ?? preset.prompt,
    images, transparent: preset.transparent, post,
    outDir: resolve(baseDir, req.out ?? join(root, "out")),
    name: req.name ?? defaultName,
    ...(req.model ? { model: req.model } : {})
  };
}

function splitCommand(s: string): string[] {
  return (s.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((a) => a.replace(/^["']|["']$/g, ""));
}

function fromOpts(preset: PresetName, o: Opts, images: string[]): Request {
  if (!o.subject && !o.prompt) throw new Error("--subject is required");
  return {
    preset, subject: String(o.subject ?? o.prompt), images,
    name: o.name as string | undefined, out: o.out as string | undefined,
    transparent: Boolean(o.transparent), crop: !o["no-crop"],
    threshold: o.threshold !== undefined ? Number(o.threshold) : undefined,
    minTransparent: o["min-transparent"] !== undefined ? Number(o["min-transparent"]) : undefined,
    exec: ((o.exec as string[] | undefined) ?? []).map(splitCommand),
    model: o.model as string | undefined, prompt: o.prompt as string | undefined
  };
}

function doctor(root: string): number {
  let bad = 0;
  const check = (label: string, ok: boolean, detail: string): void => { console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`); if (!ok) bad++ };
  const codex = spawnSync("codex", ["--version"], { encoding: "utf8" });
  check("codex", codex.status === 0, (codex.stdout || codex.error?.message || "").trim());
  const feat = spawnSync("codex", ["features", "list"], { encoding: "utf8" });
  const line = (feat.stdout ?? "").split("\n").find((l) => /^image_generation\s/.test(l)) ?? "";
  check("codex image_generation feature", /\strue\s*$/.test(line), line.replace(/\s+/g, " ").trim() || "not listed");
  check("codex home", existsSync(codexHome()), codexHome());
  const py = spawnSync(python(), ["-c", "import PIL; print(PIL.__version__)"], { encoding: "utf8" });
  check("python3 + Pillow", py.status === 0, (py.stdout || py.stderr || py.error?.message || "").trim());
  check("tools", existsSync(join(TOOLS_DIR, "alpha_crop.py")) && existsSync(join(TOOLS_DIR, "alpha_check.py")), TOOLS_DIR);
  check("queue", true, root);
  return bad ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      queue: { type: "string" }, out: { type: "string" }, name: { type: "string" }, subject: { type: "string" },
      image: { type: "string", multiple: true }, transparent: { type: "boolean" }, "no-crop": { type: "boolean" },
      threshold: { type: "string" }, "min-transparent": { type: "string" }, exec: { type: "string", multiple: true },
      model: { type: "string" }, prompt: { type: "string" }, watch: { type: "boolean" }, "max-attempts": { type: "string" },
      json: { type: "boolean" }, help: { type: "boolean", short: "h" }
    }
  });
  const [cmd, ...rest] = positionals;
  if (!cmd || o.help) { console.log(HELP); return 0 }
  const root = queueRoot(o);
  if (cmd === "doctor") return doctor(root);
  const store = new JobStore(root);
  const print = (v: unknown): void => console.log(o.json ? JSON.stringify(v) : typeof v === "string" ? v : JSON.stringify(v, null, 2));

  if (cmd === "cutout" || cmd === "add") {
    const preset = (cmd === "cutout" ? "cutout" : rest.shift()) as PresetName;
    if (!["cutout", "edit", "generate"].includes(preset)) throw new Error("preset must be cutout, edit or generate");
    const images = [...(cmd === "cutout" ? rest : []), ...((o.image as string[] | undefined) ?? [])];
    const rec = store.add(toSpec(fromOpts(preset, o, images), root, process.cwd()));
    print(o.json ? rec : `queued ${rec.id} -> ${join(rec.spec.outDir, rec.spec.name)}.png`);
    return 0;
  }
  if (cmd === "batch") {
    const file = rest[0];
    if (!file) throw new Error("batch needs a file");
    const text = readFileSync(file, "utf8").trim();
    const entries = (text.startsWith("[") ? JSON.parse(text) : text.split("\n").filter(Boolean).map((l) => JSON.parse(l))) as Request[];
    const baseDir = resolve(file, "..");
    // Validate everything before queuing anything.
    const specs = entries.map((e, i) => {
      try { return toSpec({ ...e, images: e.images ?? [] }, root, baseDir) } catch (err) { throw new Error(`entry ${i + 1}: ${(err as Error).message}`) }
    });
    for (const s of specs) { const r = store.add(s); print(`queued ${r.id} -> ${join(s.outDir, s.name)}.png`) }
    return 0;
  }
  if (cmd === "run") {
    const ac = new AbortController();
    process.on("SIGINT", () => { console.error("stopping after the current job..."); ac.abort() });
    const s = await runQueue(store, {
      watch: Boolean(o.watch), signal: ac.signal,
      maxAttempts: o["max-attempts"] ? Number(o["max-attempts"]) : undefined,
      log: (m) => console.error(m)
    });
    print(o.json ? s : `processed ${s.processed}: ${s.done} done, ${s.failed} failed, ${s.requeued} requeued`);
    return s.failed ? 1 : 0;
  }
  if (cmd === "list") {
    const jobs = store.list(rest[0] as never);
    if (o.json) { print(jobs); return 0 }
    for (const j of jobs) console.log(`${j.state.padEnd(8)} ${j.id}  ${j.spec.name}${j.outputs.length ? "  -> " + j.outputs.join(", ") : ""}${j.error ? "  ! " + j.error.slice(0, 80) : ""}`);
    return 0;
  }
  if (cmd === "show") {
    const j = rest[0] && store.get(rest[0]);
    if (!j) throw new Error("no such job");
    print(j); return 0;
  }
  if (cmd === "retry") {
    const j = rest[0] && store.get(rest[0]);
    if (!j) throw new Error("no such job");
    const r = store.transition(j, "pending", { attempts: 0, error: undefined, notBefore: undefined, log: [...j.log, "retried by user"] });
    print(`requeued ${r.id}`); return 0;
  }
  console.error(HELP);
  return 2;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (err: Error) => { console.error(`ciq: ${err.message}`); process.exit(1) });
