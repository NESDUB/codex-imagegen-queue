// File-backed job store. One JSON file per job under <root>/jobs/<state>/<id>.json.
// State changes are atomic renames, so a crashed worker never leaves a job in two states.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { canTransition, type JobRecord, type JobSpec, type JobState, validateSpec } from "../schema/job";

const STATES: readonly JobState[] = ["pending", "running", "done", "failed"];

export class JobStore {
  constructor(readonly root: string) {
    for (const s of STATES) mkdirSync(join(root, "jobs", s), { recursive: true });
  }

  private path(state: JobState, id: string): string {
    return join(this.root, "jobs", state, `${id}.json`);
  }

  private write(rec: JobRecord): void {
    const p = this.path(rec.state, rec.id);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(rec, null, 2) + "\n");
    renameSync(tmp, p);
  }

  add(spec: JobSpec, now = new Date()): JobRecord {
    const problems = validateSpec(spec);
    if (problems.length) throw new Error("invalid job: " + problems.join("; "));
    const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
    const id = `${stamp}-${randomBytes(3).toString("hex")}`;
    const rec: JobRecord = {
      schemaVersion: 1, id, spec, state: "pending", attempts: 0,
      createdAt: now.toISOString(), updatedAt: now.toISOString(), outputs: [], log: []
    };
    this.write(rec);
    return rec;
  }

  list(state?: JobState): JobRecord[] {
    const states = state ? [state] : STATES;
    const out: JobRecord[] = [];
    for (const s of states) {
      for (const f of readdirSync(join(this.root, "jobs", s)).filter((f) => f.endsWith(".json")).sort())
        out.push(JSON.parse(readFileSync(join(this.root, "jobs", s, f), "utf8")) as JobRecord);
    }
    return out;
  }

  get(id: string): JobRecord | undefined {
    for (const s of STATES) {
      const p = this.path(s, id);
      if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8")) as JobRecord;
    }
    return undefined;
  }

  /** Move a job to a new state, merging changes. Throws on an illegal transition. */
  transition(rec: JobRecord, to: JobState, changes: Partial<JobRecord> = {}, now = new Date()): JobRecord {
    if (!canTransition(rec.state, to)) throw new Error(`job ${rec.id}: cannot go ${rec.state} -> ${to}`);
    const next: JobRecord = { ...rec, ...changes, state: to, updatedAt: now.toISOString() };
    const from = this.path(rec.state, rec.id);
    this.write(next);
    if (from !== this.path(to, rec.id)) rmSync(from, { force: true });
    return next;
  }

  /** Update a job in place without changing its state (progress log, thread id). */
  update(rec: JobRecord, changes: Partial<JobRecord>, now = new Date()): JobRecord {
    const next: JobRecord = { ...rec, ...changes, state: rec.state, updatedAt: now.toISOString() };
    this.write(next);
    return next;
  }

  /** Next runnable pending job (oldest first, respecting notBefore). */
  nextPending(now = new Date()): JobRecord | undefined {
    return this.list("pending").find((j) => !j.notBefore || Date.parse(j.notBefore) <= now.getTime());
  }

  /** Jobs left in "running" by a crashed worker go back to pending. */
  recoverStale(): number {
    let n = 0;
    for (const j of this.list("running")) {
      this.transition(j, "pending", { log: [...j.log, "recovered after an interrupted run"] });
      n++;
    }
    return n;
  }

  /** Single-worker lock: returns a release function, or null if another worker holds it. */
  lock(): (() => void) | null {
    const dir = join(this.root, "worker.lock");
    try {
      mkdirSync(dir);
    } catch {
      const pidFile = join(dir, "pid");
      const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : NaN;
      let alive = false;
      try { if (pid) { process.kill(pid, 0); alive = true } } catch {}
      if (alive) return null;
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
    }
    writeFileSync(join(dir, "pid"), String(process.pid));
    return () => rmSync(dir, { recursive: true, force: true });
  }
}
