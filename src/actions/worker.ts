// The queue worker: takes pending jobs one at a time, generates through Codex, post-processes,
// and files the results. Codex runs are slow and quota-bound, so jobs run strictly in sequence.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { backoffSeconds, MAX_ATTEMPTS_DEFAULT, type JobRecord } from "../schema/job";
import type { CodexResult, RunnerOptions } from "../core/codex";
import { runCodex } from "../core/codex";
import { applyPipeline } from "../core/postprocess";
import type { JobStore } from "../core/store";

export type Runner = (spec: JobRecord["spec"], opts: RunnerOptions) => Promise<CodexResult>;

export interface WorkerOptions {
  readonly maxAttempts?: number;
  readonly runner?: Runner;
  readonly timeoutMs?: number;
  readonly log?: (msg: string) => void;
  readonly now?: () => Date;
}

const stamp = (d: Date): string => d.toISOString().slice(11, 19);

/** Process one job. Returns the job's record after this attempt. */
export async function processJob(store: JobStore, job: JobRecord, opts: WorkerOptions = {}): Promise<JobRecord> {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const max = opts.maxAttempts ?? MAX_ATTEMPTS_DEFAULT;
  let rec = store.transition(job, "running", { attempts: job.attempts + 1, error: undefined, notBefore: undefined }, now());
  const note = (msg: string): void => { log(`[${rec.id}] ${msg}`); rec = store.update(rec, { log: [...rec.log, `${stamp(now())} ${msg}`] }, now()) };
  note(`attempt ${rec.attempts}/${max}: running codex`);

  const workRoot = join(store.root, "work", rec.id, `attempt${rec.attempts}`);
  mkdirSync(workRoot, { recursive: true });
  const result = await (opts.runner ?? runCodex)(rec.spec, { cwd: workRoot, timeoutMs: opts.timeoutMs });
  if (result.threadId) rec = store.update(rec, { threadId: result.threadId }, now());

  const retryOrFail = (reason: string, rateLimited: boolean): JobRecord => {
    note(reason);
    if (rateLimited) {
      // Quota waits don't consume an attempt.
      const wait = backoffSeconds(rec.attempts);
      return store.transition(rec, "pending", { attempts: rec.attempts - 1, notBefore: new Date(now().getTime() + wait * 1000).toISOString(), error: reason }, now());
    }
    if (rec.attempts < max) {
      return store.transition(rec, "pending", { notBefore: new Date(now().getTime() + 5000).toISOString(), error: reason }, now());
    }
    return store.transition(rec, "failed", { error: reason }, now());
  };

  if (!result.ok) return retryOrFail(`codex: ${result.message}`, result.rateLimited);
  note(`codex produced ${result.images.length} image(s)`);

  const outputs: string[] = [];
  mkdirSync(rec.spec.outDir, { recursive: true });
  for (const [i, image] of result.images.entries()) {
    const dir = join(workRoot, `image${i + 1}`);
    mkdirSync(dir, { recursive: true });
    const r = applyPipeline(rec.spec.post, image, dir);
    for (const n of r.notes) note(n);
    if (!r.ok) continue;
    const dest = join(rec.spec.outDir, `${rec.spec.name}${outputs.length ? `-${outputs.length + 1}` : ""}.png`);
    copyFileSync(r.output, dest);
    outputs.push(dest);
  }
  if (!outputs.length) return retryOrFail("no generated image passed post-processing", false);
  note(`saved ${outputs.join(", ")}`);
  return store.transition(rec, "done", { outputs, error: undefined }, now());
}

export interface RunSummary { processed: number; done: number; failed: number; requeued: number }

/** Drain the queue. With `watch`, keep waiting for new or delayed jobs until stopped. */
export async function runQueue(store: JobStore, opts: WorkerOptions & { watch?: boolean; pollMs?: number; signal?: AbortSignal } = {}): Promise<RunSummary> {
  const release = store.lock();
  if (!release) throw new Error("another worker is already running on this queue");
  const summary: RunSummary = { processed: 0, done: 0, failed: 0, requeued: 0 };
  try {
    const recovered = store.recoverStale();
    if (recovered) opts.log?.(`recovered ${recovered} interrupted job(s)`);
    for (;;) {
      if (opts.signal?.aborted) break;
      const job = store.nextPending(opts.now?.());
      if (!job) {
        const waiting = store.list("pending");
        if (!opts.watch && !waiting.length) break;
        if (!opts.watch && waiting.length) {
          // Only delayed jobs remain: sleep until the earliest is due.
          const due = Math.min(...waiting.map((j) => Date.parse(j.notBefore ?? "0")));
          const ms = Math.max(1000, due - Date.now());
          opts.log?.(`waiting ${Math.round(ms / 1000)}s for ${waiting.length} delayed job(s)`);
          await new Promise((r) => setTimeout(r, ms));
          continue;
        }
        await new Promise((r) => setTimeout(r, opts.pollMs ?? 5000));
        continue;
      }
      const after = await processJob(store, job, opts);
      summary.processed++;
      if (after.state === "done") summary.done++;
      else if (after.state === "failed") summary.failed++;
      else summary.requeued++;
    }
  } finally {
    release();
  }
  return summary;
}
