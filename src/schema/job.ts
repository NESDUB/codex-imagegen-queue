// Job contracts for the image queue. Pure types and validators: no I/O, no upward imports.

/** A post-processing step applied to each generated image, in order. */
export type PostStep =
  /** Fail the job unless enough of the image is transparent (proves a real cutout, not a flat backdrop). */
  | { readonly kind: "alpha-check"; readonly minTransparentFraction: number }
  /** Crop to the alpha bounding box without resampling (NESDUB technique-library alpha_crop.py). */
  | { readonly kind: "alpha-crop"; readonly threshold: number }
  /** Run any command: {in} and {out} are replaced with the input and output PNG paths. */
  | { readonly kind: "exec"; readonly command: readonly string[] };

export type JobState = "pending" | "running" | "done" | "failed";

export interface JobSpec {
  /** What to ask the image model for. Presets fill this in; it is the instruction Codex receives. */
  readonly prompt: string;
  /** Reference or source images to attach (absolute paths). Empty for pure generation. */
  readonly images: readonly string[];
  /** Ask for a transparent background (the imagegen skill's built-in transparent path). */
  readonly transparent: boolean;
  readonly post: readonly PostStep[];
  /** Directory the final images are written to (absolute). */
  readonly outDir: string;
  /** File name stem for outputs; outputs are <stem>.png, <stem>-2.png, ... */
  readonly name: string;
  /** Optional Codex model override. */
  readonly model?: string;
}

export interface JobRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly spec: JobSpec;
  readonly state: JobState;
  readonly attempts: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Earliest time a retried job may run again (rate limits). */
  readonly notBefore?: string;
  readonly threadId?: string;
  readonly outputs: readonly string[];
  readonly log: readonly string[];
  readonly error?: string;
}

export const MAX_ATTEMPTS_DEFAULT = 3;

const ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export function isValidJobId(id: string): boolean {
  return ID_RE.test(id);
}

/** Returns a list of problems; empty means valid. */
export function validateSpec(spec: JobSpec): string[] {
  const problems: string[] = [];
  if (!spec.prompt.trim()) problems.push("prompt is empty");
  if (!NAME_RE.test(spec.name)) problems.push(`name "${spec.name}" must be a simple file stem`);
  if (!spec.outDir.startsWith("/")) problems.push("outDir must be absolute");
  for (const img of spec.images) if (!img.startsWith("/")) problems.push(`image path must be absolute: ${img}`);
  spec.post.forEach((step, i) => {
    if (step.kind === "alpha-check" && !(step.minTransparentFraction >= 0 && step.minTransparentFraction <= 1))
      problems.push(`post[${i}] minTransparentFraction must be within 0..1`);
    if (step.kind === "alpha-crop" && !(Number.isInteger(step.threshold) && step.threshold >= 0 && step.threshold <= 255))
      problems.push(`post[${i}] threshold must be an integer 0..255`);
    if (step.kind === "exec" && (step.command.length === 0 || !step.command.some((a) => a.includes("{in}")) || !step.command.some((a) => a.includes("{out}"))))
      problems.push(`post[${i}] exec command must reference {in} and {out}`);
    if ((step.kind === "alpha-check" || step.kind === "alpha-crop") && !spec.transparent)
      problems.push(`post[${i}] ${step.kind} needs a transparent job`);
  });
  return problems;
}

/** Allowed state transitions. Retrying a failed job returns it to pending. */
export function canTransition(from: JobState, to: JobState): boolean {
  const allowed: Record<JobState, readonly JobState[]> = {
    pending: ["running"],
    running: ["done", "failed", "pending"],
    done: [],
    failed: ["pending"]
  };
  return allowed[from].includes(to);
}

/** Exponential backoff for rate-limited retries, capped at one hour. */
export function backoffSeconds(attempt: number): number {
  return Math.min(3600, 60 * 2 ** Math.max(0, attempt - 1));
}
