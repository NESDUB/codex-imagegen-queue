// Post-processing pipeline. Each step reads one PNG and writes the next; the original
// generated file is never modified. Built-in steps call the Python tools in ../../tools.
import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PostStep } from "../schema/job";

export const TOOLS_DIR = resolve(import.meta.dir, "../../tools");

export interface StepResult {
  readonly ok: boolean;
  readonly output: string;
  readonly note: string;
}

function run(cmd: string, args: readonly string[]): { code: number; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error) return { code: 127, out: r.error.message };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

export function python(): string {
  return process.env.CIQ_PYTHON ?? "python3";
}

export function applyStep(step: PostStep, input: string, workDir: string, index: number): StepResult {
  const output = join(workDir, `step${index + 1}-${step.kind}.png`);
  if (step.kind === "alpha-check") {
    const r = run(python(), [join(TOOLS_DIR, "alpha_check.py"), input, "--min-transparent", String(step.minTransparentFraction)]);
    // A check passes the image through unchanged.
    if (r.code === 0) copyFileSync(input, output);
    return { ok: r.code === 0, output, note: `alpha-check ${r.out}` };
  }
  if (step.kind === "alpha-crop") {
    const r = run(python(), [join(TOOLS_DIR, "alpha_crop.py"), input, output, "--threshold", String(step.threshold)]);
    return { ok: r.code === 0, output, note: `alpha-crop ${r.out}` };
  }
  const [cmd, ...rest] = step.command.map((a) => a.replaceAll("{in}", input).replaceAll("{out}", output));
  const r = run(cmd as string, rest);
  return { ok: r.code === 0, output, note: `exec ${step.command[0]}: exit ${r.code}${r.out ? " " + r.out.slice(0, 500) : ""}` };
}

/** Run all steps on one image. Returns the final file or the first failure. */
export function applyPipeline(steps: readonly PostStep[], input: string, workDir: string): { ok: boolean; output: string; notes: string[] } {
  let current = input;
  const notes: string[] = [];
  for (const [i, step] of steps.entries()) {
    const r = applyStep(step, current, workDir, i);
    notes.push(r.note);
    if (!r.ok) return { ok: false, output: current, notes };
    current = r.output;
  }
  return { ok: true, output: current, notes };
}
