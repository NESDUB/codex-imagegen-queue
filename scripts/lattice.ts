#!/usr/bin/env bun
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compositionCLI } from "./composition/cli.mjs";

type DecisionStatus = "active" | "superseded";
type CapabilityState = "uncommitted" | "active" | "settled";

interface Pillar {
  id: string;
  name: string;
  done_when: string;
}

interface ConceptChange {
  from: string;
  to: string;
  date: string;
  reason: string;
}

interface AxiomsFile {
  schema_version: string;
  project: string;
  owner_locked?: boolean;
  authority_order?: string[];
  concept?: string;
  concept_history?: ConceptChange[];
  pillars?: Pillar[];
  intent?: string[];
  non_goals: string[];
  layer_order?: string[];
  invariants?: string[];
  halt_triggers?: string[];
}

interface Decision {
  id: string;
  status: DecisionStatus;
  priority: number;
  scope: string[];
  supersedes: string[];
  conflicts_with: string[];
  invariant: string;
  rationale: string;
  enforced_by: string | null;
}

interface DecisionsFile {
  schema_version: string;
  decisions: Decision[];
}

interface CompiledActiveRules {
  schema_version: string;
  generated_from: string;
  note: string;
  decisions_sha256: string;
  active_rules: {
    id: string;
    priority: number;
    scope: string[];
    invariant: string;
    enforced_by: string | null;
  }[];
}

interface Capability {
  id: string;
  pillar: string;
  outcome: string;
  depends_on: string[];
  state: CapabilityState;
  [extra: string]: unknown;
}

interface MapFile {
  schema_version: string;
  capabilities: Capability[];
}

interface FrontierFile {
  schema_version: string;
  capability_id: string | null;
  grounded_in_commit: string | null;
  architecture_notes: string[];
  seams: {
    load_bearing: string[];
    provisional: string[];
  };
  done_predicates: string[];
  open_realizations: string[];
}

interface Diagnostic {
  code: string;
  severity: "error" | "warning";
  file: string | null;
  line: number | null;
  rule: string;
  message: string;
  fix_hint: string;
}

interface HandoffReference {
  path: string;
  why: string;
  location: "repo" | "external";
  sha256?: string;
}

interface HandoffBindings {
  branch: string;
  git_head: string | null;
  tree_digest: string;
  dirty: boolean;
  axioms_hash: string;
  decisions_sha256: string;
  frontier_id: string | null;
  frontier_hash: string | null;
}

interface Handoff {
  schema_version: "2.0";
  handoff_id: string;
  parent_handoff_id: string | null;
  generated_at: string;
  from_mode: string | null;
  author: string | null;
  bindings: HandoffBindings;
  objective: string;
  done: string[];
  next: string[];
  blockers: string[];
  dead_ends: { approach: string; failure_signature: string; why_rejected: string }[];
  assumptions: { text: string; status: "confirmed_by_owner" | "provisional_unconfirmed" }[];
  scope_fence: { touched_files: string[]; next_files: string[]; do_not_touch: string[] };
  references: HandoffReference[];
  open_drift_flags: number;
}

interface DriftEntry {
  timestamp: string;
  tree_digest: string;
  type: "conflict" | "stale" | "realization";
  summary: string;
  files: string[];
  chosen: string | null;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LATTICE_DIR = join(ROOT, ".lattice");
const DRIFT_LOG_PATH = join(LATTICE_DIR, "drift.jsonl");
const FORKS_DIR = join(LATTICE_DIR, "forks");
const ACTIVE_RULES_REL = "lattice/active-rules.json";
const MAP_REL = "lattice/map.json";
const FRONTIER_REL = "lattice/frontier.json";
const HANDOFF_REL = "handoff.json";
const HANDOFF_PATH = join(ROOT, HANDOFF_REL);
const HANDOFF_ACK_PATH = join(LATTICE_DIR, "handoff-ack.json");


const SOURCE_ROOTS = ["src", "packages", "apps"];
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".mjs"]);
const IGNORED_DIRS = new Set(["node_modules", "dist", "build", "target", ".git", ".lattice"]);

const ALLOWED_UNCOMMITTED_CAP_KEYS = new Set(["id", "pillar", "outcome", "depends_on", "state"]);
const FORBIDDEN_FOG_KEYS = new Set([
  "architecture_notes",
  "file_paths",
  "schemas",
  "tasks",
  "seams",
  "done_predicates",
  "implementation_plan",
]);

// Detects zero-width chars, bidi overrides, and Unicode Tag block (U+E0000-U+E007F)
const POISON_RE = /[\u200B-\u200D\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

function runCmd(
  cmd: string[],
  cwd = ROOT,
  input?: string
): { code: number; stdout: string; stderr: string } {
  const res = spawnSync(cmd[0], cmd.slice(1), {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    code: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

function globToRegExp(glob: string): RegExp {
  const norm = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  let out = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (".+^${}()|[]\\".includes(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return new RegExp(out + "$");
}

function matchesAny(target: string, globs: string[]): boolean {
  const norm = target.replace(/\\/g, "/").replace(/^\.\//, "");
  return globs.some((g) => globToRegExp(g).test(norm));
}

function walkSourceFiles(cwd: string): string[] {
  const results: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        const dot = entry.name.lastIndexOf(".");
        if (dot >= 0 && SOURCE_EXTS.has(entry.name.slice(dot))) {
          results.push(full);
        }
      }
    }
  };
  for (const rootName of SOURCE_ROOTS) {
    const base = join(cwd, rootName);
    if (existsSync(base) && statSync(base).isDirectory()) visit(base);
  }
  return results;
}

function getGitSnapshot(cwd = ROOT): { head: string | null; dirty: boolean; treeDigest: string } {
  const inGit = runCmd(["git", "rev-parse", "--is-inside-work-tree"], cwd);
  if (inGit.code !== 0) {
    const h = createHash("sha256");
    for (const rel of [
      "AGENTS.md",
      "lattice/axioms.json",
      "lattice/decisions.json",
      ACTIVE_RULES_REL,
      MAP_REL,
      FRONTIER_REL,
      "scripts/lattice.ts",
    ]) {
      const p = join(cwd, rel);
      if (existsSync(p)) h.update(rel).update(readFileSync(p));
    }
    return { head: null, dirty: false, treeDigest: h.digest("hex") };
  }

  const headRes = runCmd(["git", "rev-parse", "HEAD"], cwd);
  const head = headRes.code === 0 ? headRes.stdout.trim() : null;
  const excludeHandoff = `:(exclude)${HANDOFF_REL}`;
  const statusRes = runCmd(["git", "status", "--porcelain=v1", "--", ".", excludeHandoff], cwd);
  if (statusRes.code !== 0) throw new Error("Cannot inspect working tree status.");
  const dirty = statusRes.stdout.trim().length > 0;

  // Keep actual HEAD in the snapshot, but exclude handoff-only transport commits
  // from the digest just as we exclude the handoff file from live diffs.
  let digestHead = head;
  while (digestHead) {
    const parents = runCmd(["git", "rev-list", "--parents", "-n", "1", digestHead], cwd);
    if (parents.code !== 0) throw new Error("Cannot resolve snapshot ancestry.");
    const ids = parents.stdout.trim().split(/\s+/);
    if (ids.length !== 2) break;
    const diff = runCmd(["git", "diff-tree", "--no-commit-id", "-r", "--no-renames", "--name-only", "-z", ids[1], digestHead], cwd);
    if (diff.code !== 0) throw new Error("Cannot inspect snapshot ancestry.");
    const changed = diff.stdout.split("\0").filter(Boolean);
    if (changed.length === 0 || changed.some((p) => p !== HANDOFF_REL)) break;
    digestHead = ids[1];
  }

  const hasher = createHash("sha256");
  hasher.update("HEAD:" + (digestHead ?? "UNBORN") + "\n");
  if (head) {
    const diff = runCmd(["git", "diff", "HEAD", "--binary", "--", ".", excludeHandoff], cwd);
    if (diff.code !== 0) throw new Error("Cannot inspect working tree diff.");
    hasher.update(diff.stdout);
    // Index-only divergence (e.g. staged change reverted in the worktree)
    // is relevant local state too; clean snapshots retain their old digest.
    const staged = runCmd(["git", "diff", "--cached", "HEAD", "--binary", "--", ".", excludeHandoff], cwd);
    if (staged.code !== 0) throw new Error("Cannot inspect staged snapshot.");
    if (staged.stdout && staged.stdout !== diff.stdout) {
      hasher.update("\nINDEX-DIVERGENCE\n").update(staged.stdout);
    }
  }
  const untrackedCmd = head
    ? ["git", "ls-files", "-z", "--others", "--exclude-standard"]
    : ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const untracked = runCmd(untrackedCmd, cwd);
  if (untracked.code !== 0) throw new Error("Cannot enumerate snapshot files.");
  const files = untracked.stdout.split("\0")
    .filter(Boolean)
    .filter((rel) => rel !== HANDOFF_REL)
    .sort();
  for (const rel of files) {
    const abs = join(cwd, rel);
    if (existsSync(abs) && statSync(abs).isFile()) {
      hasher.update(`FILE:${rel}\n`).update(readFileSync(abs));
    }
  }
  return { head, dirty, treeDigest: hasher.digest("hex") };
}

function loadAxioms(cwd = ROOT): AxiomsFile {
  return JSON.parse(readFileSync(join(cwd, "lattice", "axioms.json"), "utf8")) as AxiomsFile;
}

function loadDecisions(cwd = ROOT): DecisionsFile {
  return JSON.parse(readFileSync(join(cwd, "lattice", "decisions.json"), "utf8")) as DecisionsFile;
}

function loadMap(cwd = ROOT): MapFile {
  return JSON.parse(readFileSync(join(cwd, MAP_REL), "utf8")) as MapFile;
}

function loadFrontier(cwd = ROOT): FrontierFile {
  return JSON.parse(readFileSync(join(cwd, FRONTIER_REL), "utf8")) as FrontierFile;
}

function readDriftEntries(cwd = ROOT): DriftEntry[] {
  const path = join(cwd, ".lattice", "drift.jsonl");
  if (!existsSync(path)) return [];
  const entries: DriftEntry[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as DriftEntry);
    } catch {
      continue;
    }
  }
  return entries;
}

function compileActiveRulesObject(cwd = ROOT): {
  compiled: CompiledActiveRules | null;
  conflicts: { a: string; b: string; priority: number }[];
} {
  const raw = readFileSync(join(cwd, "lattice", "decisions.json"));
  const data = JSON.parse(raw.toString("utf8")) as DecisionsFile;
  const supersededIds = new Set<string>();
  for (const d of data.decisions) {
    if (d.status === "active") {
      for (const oldId of d.supersedes) supersededIds.add(oldId);
    }
  }
  const candidates = data.decisions.filter((d) => d.status !== "superseded" && !supersededIds.has(d.id));
  const byId = new Map(candidates.map((d) => [d.id, d]));
  const conflicts: { a: string; b: string; priority: number }[] = [];
  const losers = new Set<string>();

  for (const d of candidates) {
    for (const otherId of d.conflicts_with) {
      const other = byId.get(otherId);
      if (!other) continue;
      if (d.priority === other.priority) {
        const key = [d.id, other.id].sort();
        if (!conflicts.some((c) => c.a === key[0] && c.b === key[1])) {
          conflicts.push({ a: key[0], b: key[1], priority: d.priority });
        }
      } else if (d.priority < other.priority) {
        losers.add(d.id);
      }
    }
  }
  if (conflicts.length > 0) return { compiled: null, conflicts };

  const active = candidates
    .filter((d) => !losers.has(d.id))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  return {
    compiled: {
      schema_version: "1.0",
      generated_from: "lattice/decisions.json",
      note: "Auto-compiled for zero-CLI agents (e.g. ChatGPT Web GitHub MCP). Do not hand-edit; run `bun run scripts/lattice.ts compile`.",
      decisions_sha256: sha256(raw),
      active_rules: active.map((d) => ({
        id: d.id,
        priority: d.priority,
        scope: d.scope,
        invariant: d.invariant,
        enforced_by: d.enforced_by,
      })),
    },
    conflicts: [],
  };
}

function validateGovernance(cwd = ROOT): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const checkFiles = [
    "AGENTS.md",
    "lattice/axioms.json",
    "lattice/decisions.json",
    ACTIVE_RULES_REL,
    MAP_REL,
    FRONTIER_REL,
  ];
  for (const rel of checkFiles) {
    const abs = join(cwd, rel);
    if (!existsSync(abs)) {
      diags.push({
        code: "MISSING_GOVERNANCE_FILE",
        severity: "error",
        file: rel,
        line: null,
        rule: "lattice:schema",
        message: `Required Lattice file is missing: ${rel}`,
        fix_hint:
          rel === ACTIVE_RULES_REL
            ? "Run `bun run scripts/lattice.ts compile` to generate lattice/active-rules.json."
            : `Restore ${rel} before running verification.`,
      });
      continue;
    }
    const text = readFileSync(abs, "utf8");
    const match = POISON_RE.exec(text);
    if (match) {
      diags.push({
        code: "RULES_POISONING_DETECTED",
        severity: "error",
        file: rel,
        line: text.slice(0, match.index).split("\n").length,
        rule: "lattice:security",
        message: "Invisible Unicode Tag, bidi override, or zero-width character found in governance file.",
        fix_hint: "Remove hidden Unicode control characters immediately and inspect git diff.",
      });
    }
  }
  if (diags.length > 0) return diags;

  try {
    const axioms = loadAxioms(cwd);
    const hasPillars = Array.isArray(axioms.pillars) && axioms.pillars.length > 0;
    const hasLegacyIntent = Array.isArray(axioms.intent) && axioms.intent.length > 0;
    if (!Array.isArray(axioms.non_goals) || (!hasPillars && !hasLegacyIntent)) {
      diags.push({
        code: "INVALID_AXIOMS_SCHEMA",
        severity: "error",
        file: "lattice/axioms.json",
        line: null,
        rule: "lattice:schema",
        message: "axioms.json must define 'non_goals' and non-empty 'pillars' (or legacy 'intent').",
        fix_hint: "Restore valid axioms.json structure with concept, pillars[], and non_goals[].",
      });
    }
    if (hasPillars && axioms.pillars) {
      const seenPillars = new Set<string>();
      for (const p of axioms.pillars) {
        if (!p.id || !p.name || !p.done_when) {
          diags.push({
            code: "INVALID_PILLAR",
            severity: "error",
            file: "lattice/axioms.json",
            line: null,
            rule: "lattice:horizon",
            message: `Every pillar must define non-empty id, name, and done_when (got: ${JSON.stringify(p)}).`,
            fix_hint: "Provide id, name, and observable done_when for each pillar in lattice/axioms.json.",
          });
        } else if (seenPillars.has(p.id)) {
          diags.push({
            code: "DUPLICATE_PILLAR_ID",
            severity: "error",
            file: "lattice/axioms.json",
            line: null,
            rule: "lattice:horizon",
            message: `Duplicate pillar ID in axioms.json: ${p.id}`,
            fix_hint: "Give every pillar a unique ID.",
          });
        }
        if (p.id) seenPillars.add(p.id);
      }
    }
  } catch (err) {
    diags.push({
      code: "MALFORMED_JSON",
      severity: "error",
      file: "lattice/axioms.json",
      line: null,
      rule: "lattice:schema",
      message: String(err),
      fix_hint: "Fix JSON syntax in lattice/axioms.json.",
    });
  }

  try {
    const data = loadDecisions(cwd);
    const byId = new Map<string, Decision>();
    for (const d of data.decisions) {
      if (byId.has(d.id)) {
        diags.push({
          code: "DUPLICATE_DECISION_ID",
          severity: "error",
          file: "lattice/decisions.json",
          line: null,
          rule: "lattice:dag",
          message: `Duplicate decision ID: ${d.id}`,
          fix_hint: "Assign a unique ID to every decision record.",
        });
      }
      byId.set(d.id, d);
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (id: string): void => {
      if (visited.has(id)) return;
      if (visiting.has(id)) {
        diags.push({
          code: "DECISION_DAG_CYCLE",
          severity: "error",
          file: "lattice/decisions.json",
          line: null,
          rule: "lattice:dag",
          message: `Cycle detected in supersedes graph involving ${id}.`,
          fix_hint: "Break the supersedes cycle in lattice/decisions.json.",
        });
        return;
      }
      visiting.add(id);
      const node = byId.get(id);
      for (const target of node?.supersedes ?? []) {
        if (!byId.has(target)) {
          diags.push({
            code: "BROKEN_SUPERSEDES_REF",
            severity: "error",
            file: "lattice/decisions.json",
            line: null,
            rule: "lattice:dag",
            message: `${id} supersedes unknown decision ${target}.`,
            fix_hint: `Reference an existing decision ID in ${id}.supersedes.`,
          });
        } else {
          dfs(target);
        }
      }
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of byId.keys()) dfs(id);

    const { compiled, conflicts } = compileActiveRulesObject(cwd);
    if (conflicts.length > 0) {
      diags.push({
        code: "UNSAT_CONFLICT",
        severity: "error",
        file: "lattice/decisions.json",
        line: null,
        rule: "lattice:dag",
        message: `Equal-priority decision conflicts: ${conflicts.map((c) => `${c.a}<->${c.b}`).join(", ")}`,
        fix_hint: "Set distinct priority or supersedes edges in lattice/decisions.json and re-run compile.",
      });
    } else if (compiled) {
      const existing = JSON.parse(readFileSync(join(cwd, ACTIVE_RULES_REL), "utf8")) as CompiledActiveRules;
      if (
        existing.decisions_sha256 !== compiled.decisions_sha256 ||
        JSON.stringify(existing.active_rules) !== JSON.stringify(compiled.active_rules)
      ) {
        diags.push({
          code: "STALE_ACTIVE_RULES",
          severity: "error",
          file: ACTIVE_RULES_REL,
          line: null,
          rule: "lattice:compile",
          message: "lattice/active-rules.json is out of sync with lattice/decisions.json.",
          fix_hint: "Run `bun run scripts/lattice.ts compile` to regenerate lattice/active-rules.json.",
        });
      }
    }
  } catch (err) {
    diags.push({
      code: "MALFORMED_JSON",
      severity: "error",
      file: "lattice/decisions.json",
      line: null,
      rule: "lattice:schema",
      message: String(err),
      fix_hint: "Fix JSON syntax in lattice/decisions.json or lattice/active-rules.json.",
    });
  }
  return diags;
}

function validateHorizon(cwd = ROOT): Diagnostic[] {
  const diags: Diagnostic[] = [];
  let axioms: AxiomsFile;
  let map: MapFile;
  let frontier: FrontierFile;

  try {
    axioms = loadAxioms(cwd);
  } catch (err) {
    diags.push({
      code: "MALFORMED_JSON",
      severity: "error",
      file: "lattice/axioms.json",
      line: null,
      rule: "lattice:horizon",
      message: String(err),
      fix_hint: "Fix JSON syntax in lattice/axioms.json.",
    });
    return diags;
  }

  try {
    map = loadMap(cwd);
  } catch (err) {
    diags.push({
      code: "MALFORMED_JSON",
      severity: "error",
      file: MAP_REL,
      line: null,
      rule: "lattice:horizon",
      message: String(err),
      fix_hint: "Fix JSON syntax in lattice/map.json.",
    });
    return diags;
  }

  try {
    frontier = loadFrontier(cwd);
  } catch (err) {
    diags.push({
      code: "MALFORMED_JSON",
      severity: "error",
      file: FRONTIER_REL,
      line: null,
      rule: "lattice:horizon",
      message: String(err),
      fix_hint: "Fix JSON syntax in lattice/frontier.json.",
    });
    return diags;
  }

  if (!Array.isArray(map.capabilities)) {
    diags.push({
      code: "INVALID_MAP_SCHEMA",
      severity: "error",
      file: MAP_REL,
      line: null,
      rule: "lattice:horizon",
      message: "lattice/map.json must contain a 'capabilities' array.",
      fix_hint: "Restore valid capabilities[] array in lattice/map.json.",
    });
    return diags;
  }

  const pillarIds = new Set((axioms.pillars ?? []).map((p) => p.id));
  const capById = new Map<string, Capability>();
  const activeCaps: Capability[] = [];
  const validStates = new Set(["uncommitted", "active", "settled"]);

  for (const cap of map.capabilities) {
    if (!cap.id || !cap.outcome || !Array.isArray(cap.depends_on) || !validStates.has(cap.state)) {
      diags.push({
        code: "INVALID_CAPABILITY_SCHEMA",
        severity: "error",
        file: MAP_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Capability record is invalid: ${JSON.stringify(cap)}`,
        fix_hint: "Each capability needs id, pillar, outcome, depends_on[], and state (uncommitted|active|settled).",
      });
      continue;
    }
    if (capById.has(cap.id)) {
      diags.push({
        code: "DUPLICATE_CAPABILITY_ID",
        severity: "error",
        file: MAP_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Duplicate capability ID: ${cap.id}`,
        fix_hint: "Assign a unique ID to every capability in lattice/map.json.",
      });
    }
    capById.set(cap.id, cap);

    // Rule 1: Valid pillar link
    if (pillarIds.size > 0 && !pillarIds.has(cap.pillar)) {
      diags.push({
        code: "HORIZON_INVALID_PILLAR",
        severity: "error",
        file: MAP_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Capability ${cap.id} references unknown pillar '${cap.pillar}'.`,
        fix_hint: `Use a valid pillar ID from lattice/axioms.json (${[...pillarIds].join(", ")}).`,
      });
    }

    if (cap.state === "active") activeCaps.push(cap);

    // Rule 5: Fog-of-War enforcement on uncommitted capabilities
    if (cap.state === "uncommitted") {
      const badKeys = Object.keys(cap).filter(
        (k) => FORBIDDEN_FOG_KEYS.has(k) || !ALLOWED_UNCOMMITTED_CAP_KEYS.has(k)
      );
      if (badKeys.length > 0) {
        diags.push({
          code: "HORIZON_FOG_VIOLATION",
          severity: "error",
          file: MAP_REL,
          line: null,
          rule: "lattice:horizon",
          message: `Uncommitted capability ${cap.id} violates Fog-of-War with premature blueprint field(s): ${badKeys.join(", ")}.`,
          fix_hint: "Keep uncommitted capabilities as 1-line outcomes only. Remove blueprint fields until this capability is crystallized.",
        });
      }
    }
  }

  // Rule 2: Acyclic capability dependencies + broken refs
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfsCap = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      diags.push({
        code: "HORIZON_DEPENDENCY_CYCLE",
        severity: "error",
        file: MAP_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Circular dependency detected in lattice/map.json involving ${id}.`,
        fix_hint: "Break the depends_on cycle so capabilities form a strict DAG.",
      });
      return;
    }
    visiting.add(id);
    const node = capById.get(id);
    for (const dep of node?.depends_on ?? []) {
      if (!capById.has(dep)) {
        diags.push({
          code: "HORIZON_BROKEN_DEPENDENCY",
          severity: "error",
          file: MAP_REL,
          line: null,
          rule: "lattice:horizon",
          message: `Capability ${id} depends on unknown capability '${dep}'.`,
          fix_hint: `Reference an existing capability ID in ${id}.depends_on.`,
        });
      } else {
        dfsCap(dep);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of capById.keys()) dfsCap(id);

  // Rule 3: Single Active Frontier
  if (activeCaps.length > 1) {
    diags.push({
      code: "HORIZON_MULTIPLE_ACTIVE",
      severity: "error",
      file: MAP_REL,
      line: null,
      rule: "lattice:horizon",
      message: `At most one capability may be active at a time (found: ${activeCaps.map((c) => c.id).join(", ")}).`,
      fix_hint: "Reconcile the finished capability to 'settled' or return the extra one to 'uncommitted'.",
    });
  }

  // Rule 4: Grounded Dependencies
  for (const cap of capById.values()) {
    if (cap.state === "active" || cap.state === "settled") {
      for (const depId of cap.depends_on) {
        const dep = capById.get(depId);
        if (!dep) continue;
        if (dep.state !== "settled") {
          diags.push({
            code: "HORIZON_UNGROUNDED_DEPENDENCY",
            severity: "error",
            file: MAP_REL,
            line: null,
            rule: "lattice:horizon",
            message: `Capability ${cap.id} (${cap.state}) depends on ${dep.id} which is '${dep.state}' instead of 'settled'.`,
            fix_hint: `Finish and reconcile ${dep.id} to 'settled' before activating ${cap.id}.`,
          });
        }
      }
    }
  }

  // Rule 6: Frontier Parity
  if (activeCaps.length === 1) {
    const active = activeCaps[0];
    if (frontier.capability_id !== active.id) {
      diags.push({
        code: "HORIZON_FRONTIER_MISMATCH",
        severity: "error",
        file: FRONTIER_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Active capability in map.json is '${active.id}', but frontier.json points to '${frontier.capability_id ?? "null"}'.`,
        fix_hint: `Run \`bun run scripts/lattice.ts horizon crystallize ${active.id} --done "..."\` or align frontier.json.`,
      });
    }
    if (!Array.isArray(frontier.done_predicates) || frontier.done_predicates.length === 0) {
      diags.push({
        code: "HORIZON_MISSING_DONE_PREDICATES",
        severity: "error",
        file: FRONTIER_REL,
        line: null,
        rule: "lattice:horizon",
        message: `Active frontier '${active.id}' must define at least one observable done_predicate.`,
        fix_hint: "Add concrete, verifiable done_predicates[] to lattice/frontier.json.",
      });
    }
    if (
      !frontier.seams ||
      !Array.isArray(frontier.seams.load_bearing) ||
      !Array.isArray(frontier.seams.provisional)
    ) {
      diags.push({
        code: "HORIZON_INVALID_SEAMS",
        severity: "error",
        file: FRONTIER_REL,
        line: null,
        rule: "lattice:horizon",
        message: "Active frontier must classify seams into 'load_bearing' and 'provisional' arrays.",
        fix_hint: "Define seams: { load_bearing: [...], provisional: [...] } in lattice/frontier.json.",
      });
    }
  } else if (activeCaps.length === 0 && frontier.capability_id !== null) {
    diags.push({
      code: "HORIZON_ORPHAN_FRONTIER",
      severity: "error",
      file: FRONTIER_REL,
      line: null,
      rule: "lattice:horizon",
      message: `No capability is active in map.json, but frontier.json still references '${frontier.capability_id}'.`,
      fix_hint: "Run `bun run scripts/lattice.ts horizon reconcile` or set frontier.json capability_id to null.",
    });
  }

  return diags;
}

function resolveConstraints(targetPath: string, cwd = ROOT) {
  const data = loadDecisions(cwd);
  const supersededIds = new Set<string>();
  for (const d of data.decisions) {
    if (d.status === "active") {
      for (const oldId of d.supersedes) supersededIds.add(oldId);
    }
  }

  const scoped = data.decisions.filter((d) => matchesAny(targetPath, d.scope));
  const suppressed: { id: string; reason: string }[] = [];
  const candidates: Decision[] = [];

  for (const d of scoped) {
    if (d.status === "superseded" || supersededIds.has(d.id)) {
      suppressed.push({ id: d.id, reason: "superseded" });
    } else {
      candidates.push(d);
    }
  }

  const byId = new Map(candidates.map((d) => [d.id, d]));
  const conflicts: { a: string; b: string; priority: number }[] = [];
  const loserIds = new Set<string>();

  for (const d of candidates) {
    for (const otherId of d.conflicts_with) {
      const other = byId.get(otherId);
      if (!other) continue;
      if (d.priority === other.priority) {
        const key = [d.id, other.id].sort();
        if (!conflicts.some((c) => c.a === key[0] && c.b === key[1])) {
          conflicts.push({ a: key[0], b: key[1], priority: d.priority });
        }
      } else if (d.priority < other.priority) {
        loserIds.add(d.id);
        suppressed.push({ id: d.id, reason: `overridden_by:${other.id}` });
      }
    }
  }

  const active = candidates
    .filter((d) => !loserIds.has(d.id))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  if (conflicts.length > 0) {
    return {
      status: "UNSAT_CONFLICT" as const,
      code: "UNSAT_CONFLICT",
      target: targetPath,
      conflicts,
      fix_hint: "Halt immediately (HALT_SPEC_GAP) and ask the owner to set priority or supersedes in lattice/decisions.json.",
    };
  }

  return {
    status: "OK" as const,
    target: targetPath,
    axioms_ref: "lattice/axioms.json",
    active_decisions: active.map((d) => ({
      id: d.id,
      priority: d.priority,
      invariant: d.invariant,
      enforced_by: d.enforced_by,
    })),
    suppressed_decisions: suppressed,
  };
}

function getDiffRange(baseRef: string | null, cwd = ROOT): { rangeArgs: string[]; baseCommit: string | null } {
  const inGit = runCmd(["git", "rev-parse", "--is-inside-work-tree"], cwd);
  if (inGit.code !== 0) return { rangeArgs: [], baseCommit: null };

  if (baseRef) {
    const hasBase = runCmd(["git", "rev-parse", "--verify", baseRef], cwd).code === 0;
    const hasHead = runCmd(["git", "rev-parse", "--verify", "HEAD"], cwd).code === 0;
    if (hasBase && hasHead) {
      const mb = runCmd(["git", "merge-base", baseRef, "HEAD"], cwd);
      const baseCommit = mb.code === 0 ? mb.stdout.trim() : baseRef;
      return { rangeArgs: [`${baseCommit}`], baseCommit };
    }
  }

  const hasHead = runCmd(["git", "rev-parse", "--verify", "HEAD"], cwd).code === 0;
  return hasHead ? { rangeArgs: ["HEAD"], baseCommit: "HEAD" } : { rangeArgs: [], baseCommit: null };
}

function getChangedFiles(baseRef: string | null, cwd = ROOT): { changed: string[]; diffText: string; baseCommit: string | null } {
  const { rangeArgs, baseCommit } = getDiffRange(baseRef, cwd);
  if (rangeArgs.length === 0) return { changed: [], diffText: "", baseCommit: null };

  const names = runCmd(["git", "diff", "--name-only", ...rangeArgs], cwd)
    .stdout.split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const diffText = runCmd(["git", "diff", "-U0", ...rangeArgs], cwd).stdout;
  return { changed: names, diffText, baseCommit };
}

function cmdCompile(cwd = ROOT): number {
  const { compiled, conflicts } = compileActiveRulesObject(cwd);
  if (conflicts.length > 0 || !compiled) {
    console.error(JSON.stringify({ status: "UNSAT_CONFLICT", conflicts }, null, 2));
    return 2;
  }
  writeFileSync(join(cwd, ACTIVE_RULES_REL), JSON.stringify(compiled, null, 2) + "\n");
  console.log(
    JSON.stringify({
      status: "COMPILED",
      path: ACTIVE_RULES_REL,
      decisions_sha256: compiled.decisions_sha256,
      active_rule_count: compiled.active_rules.length,
    })
  );
  return 0;
}

function cmdInit(args: string[]): number {
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const projectName = getArg("--name");
  const owner = getArg("--owner");
  const layersRaw = getArg("--layers");

  if (!projectName) {
    console.error(
      JSON.stringify({
        error: "Usage: lattice.ts init --name <ProjectName> [--owner <GitHubHandle>] [--layers schema,core,actions,ui]",
      })
    );
    return 1;
  }

  const agentsPath = join(ROOT, "AGENTS.md");
  if (existsSync(agentsPath)) {
    const agents = readFileSync(agentsPath, "utf8").replace(
      /^# .* — Lattice Agent Contract/m,
      `# ${projectName} — Lattice Agent Contract`
    );
    writeFileSync(agentsPath, agents);
  }

  const axiomsPath = join(ROOT, "lattice", "axioms.json");
  if (existsSync(axiomsPath)) {
    const axioms = loadAxioms(ROOT);
    axioms.project = projectName;
    if (layersRaw) {
      axioms.layer_order = layersRaw.split(",").map((s) => s.trim()).filter(Boolean);
    }
    writeFileSync(axiomsPath, JSON.stringify(axioms, null, 2) + "\n");
  }

  if (owner) {
    const handle = owner.startsWith("@") ? owner : `@${owner}`;
    const coPath = join(ROOT, ".github", "CODEOWNERS");
    if (existsSync(coPath)) {
      const updated = readFileSync(coPath, "utf8").replace(/@[A-Za-z0-9_-]+/g, handle);
      writeFileSync(coPath, updated);
    }
  }

  return cmdCompile(ROOT);
}

// ------------------------------------------------------------------------------
// Adaptive Horizon Commands: show | check | crystallize | reconcile | pivot
// ------------------------------------------------------------------------------
function horizonSummaryForStatus(cwd = ROOT): Record<string, unknown> {
  if (!existsSync(join(cwd, MAP_REL)) || !existsSync(join(cwd, FRONTIER_REL))) return {};
  try {
    const map = loadMap(cwd);
    const frontier = loadFrontier(cwd);
    const diags = validateHorizon(cwd);
    const settled = map.capabilities.filter((c) => c.state === "settled").length;
    const uncommitted = map.capabilities.filter((c) => c.state === "uncommitted").length;
    return {
      horizon: {
        status: diags.length === 0 ? "OK" : "FAIL",
        active_capability: frontier.capability_id,
        done_predicates: frontier.done_predicates,
        settled_count: settled,
        uncommitted_count: uncommitted,
        open_realizations: frontier.open_realizations.length,
      },
    };
  } catch (err) {
    return { horizon_error: String(err) };
  }
}

function cmdHorizon(args: string[]): number {
  const action = args[0] && !args[0].startsWith("--") ? args[0] : "show";
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const getAll = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && args[i + 1] !== undefined) {
        out.push(args[i + 1]);
        i++;
      }
    }
    return out;
  };

  if (action === "check") {
    const diags = validateHorizon(ROOT);
    console.log(JSON.stringify({ status: diags.length === 0 ? "PASS" : "FAIL", diagnostics: diags }, null, 2));
    return diags.length === 0 ? 0 : 1;
  }

  if (action === "show") {
    const diags = validateHorizon(ROOT);
    const axioms = loadAxioms(ROOT);
    const map = loadMap(ROOT);
    const frontier = loadFrontier(ROOT);
    const realizations = readDriftEntries(ROOT).filter((e) => e.type === "realization");
    console.log(
      JSON.stringify(
        {
          status: diags.length === 0 ? "OK" : "FAIL",
          concept: axioms.concept ?? null,
          pillars: axioms.pillars ?? [],
          capabilities: map.capabilities,
          frontier,
          logged_realizations: realizations,
          diagnostics: diags,
        },
        null,
        2
      )
    );
    return diags.length === 0 ? 0 : 1;
  }

  if (action === "crystallize") {
    const capId = args[1];
    const donePredicates = getAll("--done");
    if (!capId || capId.startsWith("--") || donePredicates.length === 0) {
      console.error(
        JSON.stringify({
          error:
            'Usage: lattice.ts horizon crystallize <CAP-ID> --done "<predicate>"+ [--note "..."]* [--load-bearing "..."]* [--provisional "..."]*',
        })
      );
      return 1;
    }

    const map = loadMap(ROOT);
    const currentActive = map.capabilities.find((c) => c.state === "active");
    if (currentActive) {
      console.error(
        JSON.stringify({
          error: `Cannot crystallize ${capId}: capability ${currentActive.id} is already active. Run \`horizon reconcile\` or \`horizon pivot --return-to-fog\` first.`,
        })
      );
      return 1;
    }

    const target = map.capabilities.find((c) => c.id === capId);
    if (!target) {
      console.error(JSON.stringify({ error: `Unknown capability ID: ${capId}` }));
      return 1;
    }
    if (target.state !== "uncommitted") {
      console.error(JSON.stringify({ error: `Capability ${capId} is '${target.state}'; only 'uncommitted' capabilities can be crystallized.` }));
      return 1;
    }

    const unsettledDeps = target.depends_on.filter((depId) => {
      const dep = map.capabilities.find((c) => c.id === depId);
      return !dep || dep.state !== "settled";
    });
    if (unsettledDeps.length > 0) {
      console.error(
        JSON.stringify({
          error: `Cannot crystallize ${capId}: dependencies not yet settled: ${unsettledDeps.join(", ")}`,
        })
      );
      return 1;
    }

    target.state = "active";
    const snap = getGitSnapshot(ROOT);
    const nextFrontier: FrontierFile = {
      schema_version: "1.0",
      capability_id: capId,
      grounded_in_commit: snap.head,
      architecture_notes: getAll("--note"),
      seams: {
        load_bearing: getAll("--load-bearing"),
        provisional: getAll("--provisional"),
      },
      done_predicates: donePredicates,
      open_realizations: [],
    };

    writeFileSync(join(ROOT, MAP_REL), JSON.stringify(map, null, 2) + "\n");
    writeFileSync(join(ROOT, FRONTIER_REL), JSON.stringify(nextFrontier, null, 2) + "\n");
    console.log(JSON.stringify({ status: "CRYSTALLIZED", capability_id: capId, grounded_in_commit: snap.head }, null, 2));
    return 0;
  }

  if (action === "reconcile") {
    const map = loadMap(ROOT);
    const frontier = loadFrontier(ROOT);
    const active = map.capabilities.find((c) => c.state === "active");
    if (!active || frontier.capability_id !== active.id) {
      console.error(JSON.stringify({ error: "No active frontier to reconcile." }));
      return 1;
    }

    const notes = getAll("--note");
    active.state = "settled";
    const snap = getGitSnapshot(ROOT);
    const clearedFrontier: FrontierFile = {
      schema_version: "1.0",
      capability_id: null,
      grounded_in_commit: snap.head,
      architecture_notes: [],
      seams: { load_bearing: [], provisional: [] },
      done_predicates: [],
      open_realizations: [],
    };

    writeFileSync(join(ROOT, MAP_REL), JSON.stringify(map, null, 2) + "\n");
    writeFileSync(join(ROOT, FRONTIER_REL), JSON.stringify(clearedFrontier, null, 2) + "\n");

    const remainingUncommitted = map.capabilities.filter((c) => c.state === "uncommitted").map((c) => c.id);
    const loggedRealizations = readDriftEntries(ROOT).filter((e) => e.type === "realization");
    console.log(
      JSON.stringify(
        {
          status: "RECONCILED",
          settled_capability: active.id,
          grounded_in_commit: snap.head,
          notes,
          frontier_realizations: frontier.open_realizations,
          logged_realizations_count: loggedRealizations.length,
          next_candidates: remainingUncommitted,
          hint: "Review realizations, reshape lattice/map.json if needed, then crystallize the next single capability.",
        },
        null,
        2
      )
    );
    return 0;
  }

  if (action === "pivot") {
    const reason = getArg("--reason");
    const returnToFog = args.includes("--return-to-fog");
    if (!reason) {
      console.error(JSON.stringify({ error: 'Usage: lattice.ts horizon pivot --reason "<why>" [--return-to-fog]' }));
      return 1;
    }

    const snap = getGitSnapshot(ROOT);
    const map = loadMap(ROOT);
    const frontier = loadFrontier(ROOT);
    const active = map.capabilities.find((c) => c.state === "active");

    // Always append to passive realization log for auditability
    const entry: DriftEntry = {
      timestamp: new Date().toISOString(),
      tree_digest: snap.treeDigest,
      type: "realization",
      summary: `PIVOT: ${reason}`,
      files: [MAP_REL, FRONTIER_REL],
      chosen: returnToFog ? "returned_active_frontier_to_fog" : "recorded_on_active_frontier",
    };
    mkdirSync(LATTICE_DIR, { recursive: true });
    appendFileSync(DRIFT_LOG_PATH, JSON.stringify(entry) + "\n");

    if (returnToFog && active) {
      active.state = "uncommitted";
      writeFileSync(join(ROOT, MAP_REL), JSON.stringify(map, null, 2) + "\n");
      const cleared: FrontierFile = {
        schema_version: "1.0",
        capability_id: null,
        grounded_in_commit: snap.head,
        architecture_notes: [],
        seams: { load_bearing: [], provisional: [] },
        done_predicates: [],
        open_realizations: [reason],
      };
      writeFileSync(join(ROOT, FRONTIER_REL), JSON.stringify(cleared, null, 2) + "\n");
      console.log(
        JSON.stringify(
          {
            status: "PIVOTED_TO_FOG",
            returned_capability: active.id,
            reason,
            hint: "Reshape lattice/map.json cleanly, then crystallize the revised frontier.",
          },
          null,
          2
        )
      );
      return 0;
    }

    frontier.open_realizations = [...(frontier.open_realizations ?? []), reason];
    writeFileSync(join(ROOT, FRONTIER_REL), JSON.stringify(frontier, null, 2) + "\n");
    console.log(
      JSON.stringify(
        {
          status: "PIVOT_RECORDED",
          active_capability: frontier.capability_id,
          reason,
          open_realizations: frontier.open_realizations,
        },
        null,
        2
      )
    );
    return 0;
  }

  console.error(JSON.stringify({ error: "Usage: lattice.ts horizon <show|check|crystallize|reconcile|pivot>" }));
  return 1;
}

// ------------------------------------------------------------------------------
// Local Zero-API-Key Critics (twin / sweep)
// ------------------------------------------------------------------------------
function invokeLocalEngine(engine: string, prompt: string, dryRun: boolean): number {
  if (dryRun) {
    console.log(prompt);
    return 0;
  }
  const cmd =
    engine === "codex"
      ? ["codex", "exec", "-"]
      : engine === "claude"
      ? ["claude", "-p", "-"]
      : null;
  if (!cmd) {
    console.error(JSON.stringify({ error: `Unsupported --engine '${engine}'. Use 'codex' or 'claude'.` }));
    return 1;
  }
  const res = runCmd(cmd, ROOT, prompt);
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return res.code;
}

function cmdTwin(args: string[]): number {
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const engine = getArg("--engine") ?? "codex";
  const base = getArg("--base") ?? "main";
  const dryRun = args.includes("--dry-run");

  const { diffText } = getChangedFiles(base, ROOT);
  if (!diffText.trim()) {
    console.log(JSON.stringify({ status: "NO_DIFF", base }));
    return 0;
  }
  const axioms = readFileSync(join(ROOT, "lattice", "axioms.json"), "utf8");
  const rules = readFileSync(join(ROOT, ACTIVE_RULES_REL), "utf8");
  const frontier = existsSync(join(ROOT, FRONTIER_REL)) ? readFileSync(join(ROOT, FRONTIER_REL), "utf8") : "{}";

  const prompt = [
    "You are an independent, HISTORY-BLIND Lattice Adversarial Twin.",
    "You have ZERO access to the author's chat history or rationale. Do not give style nitpicks or praise.",
    "Attempt to BREAK the diff below by synthesizing a minimal concrete counterexample that violates an axiom, pillar, active rule, active frontier seam/predicate, domain invariant (edge cases, round-trip, state exhaustiveness, NaN/null), or untouched symbol preservation.",
    "If you find a defect, output ONLY:",
    "  VIOLATED_RULE: <id or invariant>",
    "  LOCATION: <file:line>",
    "  COUNTEREXAMPLE: <minimal concrete input or failing test snippet>",
    "Otherwise output ONLY: NO_COUNTEREXAMPLE_FOUND",
    "",
    "=== lattice/axioms.json ===",
    axioms,
    "=== lattice/frontier.json ===",
    frontier,
    "=== lattice/active-rules.json ===",
    rules,
    "=== git diff ===",
    diffText.slice(0, 40000),
  ].join("\n");

  return invokeLocalEngine(engine, prompt, dryRun);
}

function cmdSweep(args: string[]): number {
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const engine = getArg("--engine") ?? "claude";
  const dryRun = args.includes("--dry-run");

  const files = walkSourceFiles(ROOT).map((abs) => {
    const rel = relative(ROOT, abs).replace(/\\/g, "/");
    const lines = readFileSync(abs, "utf8").split("\n").length;
    return `${rel} (${lines} lines)`;
  });
  const rules = readFileSync(join(ROOT, ACTIVE_RULES_REL), "utf8");

  const prompt = [
    "You are a read-only Lattice Entropy Sweep auditor. Do NOT edit files.",
    "Scan the listed source files for structural entropy: (1) duplicated logic islands, (2) swallowed exceptions, (3) modules >400 lines violating locality, (4) dead exports, (5) drift from active rules.",
    'Output a concise JSON array of findings: [{ "file": "...", "line": 0, "category": "duplicate|error_masking|oversized|dead_export|drift", "summary": "...", "surgical_fix": "..." }]. Output [] if clean.',
    "",
    "=== Source Inventory ===",
    files.join("\n") || "(no source files yet)",
    "",
    "=== lattice/active-rules.json ===",
    rules,
  ].join("\n");

  return invokeLocalEngine(engine, prompt, dryRun);
}

// ------------------------------------------------------------------------------
// Passive Sensor (`flag`: conflict | stale | realization)
// ------------------------------------------------------------------------------
function cmdFlag(args: string[]): number {
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const type = getArg("--type");
  const summary = getArg("--summary");
  const files = (getArg("--files") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const chosen = getArg("--chosen");
  const pushGithub = args.includes("--github");

  if ((type !== "conflict" && type !== "stale" && type !== "realization") || !summary) {
    console.error(
      JSON.stringify({
        error:
          "Usage: lattice.ts flag --type <conflict|stale|realization> --summary <text> [--files a,b] [--chosen text] [--github]",
      })
    );
    return 1;
  }

  const snap = getGitSnapshot();
  const entry: DriftEntry = {
    timestamp: new Date().toISOString(),
    tree_digest: snap.treeDigest,
    type,
    summary,
    files,
    chosen,
  };
  mkdirSync(LATTICE_DIR, { recursive: true });
  appendFileSync(DRIFT_LOG_PATH, JSON.stringify(entry) + "\n");
  const count = readDriftEntries(ROOT).length;

  let issueUrl: string | null = null;
  if (pushGithub) {
    const fence = String.fromCharCode(96, 96, 96);
    const gh = runCmd([
      "gh",
      "issue",
      "create",
      "--label",
      "drift",
      "--title",
      `[drift:${type}] ${summary.slice(0, 72)}`,
      "--body",
      `${fence}json\n${JSON.stringify(entry, null, 2)}\n${fence}`,
    ]);
    if (gh.code === 0) issueUrl = gh.stdout.trim();
  }

  console.log(JSON.stringify({ status: "LOGGED", type, path: relative(ROOT, DRIFT_LOG_PATH), count, issue_url: issueUrl }));
  return 0;
}

// ------------------------------------------------------------------------------
// Speculative Worktree Forks (`fork`)
// ------------------------------------------------------------------------------
function cmdFork(args: string[]): number {
  const action = args[0];
  const name = args[1];

  if (action === "create") {
    if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) {
      console.error(JSON.stringify({ error: "Provide an alphanumeric fork name: fork create <name>" }));
      return 1;
    }
    mkdirSync(FORKS_DIR, { recursive: true });
    const dir = join(FORKS_DIR, name);
    const branch = `lattice-fork/${name}`;
    const res = runCmd(["git", "worktree", "add", "-b", branch, dir, "HEAD"]);
    if (res.code !== 0) {
      console.error(JSON.stringify({ error: res.stderr.trim() }));
      return 1;
    }
    console.log(JSON.stringify({ status: "CREATED", name, branch, path: relative(ROOT, dir) }));
    return 0;
  }


  if (action === "clean") {
    if (!existsSync(FORKS_DIR)) {
      console.log(JSON.stringify({ status: "CLEAN", removed: [] }));
      return 0;
    }
    const targets = name ? [name] : readdirSync(FORKS_DIR);
    const removed: string[] = [];
    for (const t of targets) {
      const dir = join(FORKS_DIR, t);
      if (!existsSync(dir)) continue;
      runCmd(["git", "worktree", "remove", "--force", dir]);
      runCmd(["git", "branch", "-D", `lattice-fork/${t}`]);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      removed.push(t);
    }
    console.log(JSON.stringify({ status: "CLEAN", removed }));
    return 0;
  }

  console.error(JSON.stringify({ error: "Usage: lattice.ts fork <create <name>|clean [name]>" }));
  return 1;
}

// ------------------------------------------------------------------------------
// Cross-Mode Session Handoff (`handoff`)
// ------------------------------------------------------------------------------
const HANDOFF_ID_RE = /^ho-\d{8}-[0-9a-f]{6}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const MAX_HANDOFF_TEXT = 4096;
const MAX_HANDOFF_ITEMS = 256;
const MAX_HANDOFF_BYTES = 1024 * 1024;

function handoffText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_HANDOFF_TEXT;
}
function textList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_HANDOFF_ITEMS && value.every(handoffText);
}
function hashValue(value: unknown): value is string {
  return typeof value === "string" && HASH_RE.test(value);
}
function handoffId(value: unknown): value is string {
  return typeof value === "string" && HANDOFF_ID_RE.test(value);
}

function repoRefHash(path: string, cwd = ROOT): string | null {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes("..")) return null;
  const root = realpathSync(cwd);
  const abs = resolve(root, path);
  if (!existsSync(abs)) return null;
  const real = realpathSync(abs);
  const rel = relative(root, real);
  if (rel === "" || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") ||
      isAbsolute(rel) || rel === HANDOFF_REL || rel.split(/[\\/]/).some((p) => p === ".git" || p === ".lattice")) return null;
  if (!statSync(real).isFile()) return null;
  return sha256(readFileSync(real));
}

function parseReference(raw: string, location: "repo" | "external"): HandoffReference {
  const idx = raw.indexOf("::");
  const path = (idx >= 0 ? raw.slice(0, idx) : raw).trim();
  const why = idx >= 0 ? raw.slice(idx + 2).trim() : "";
  if (!handoffText(path) || !handoffText(why)) throw new Error("Reference requires path/locator :: why.");
  if (location === "external") return { path, why, location };
  const digest = repoRefHash(path);
  if (!digest) throw new Error("Missing or invalid repo reference: " + path);
  return { path, why, location, sha256: digest };
}

function liveHandoffBindings(): HandoffBindings {
  const snap = getGitSnapshot();
  const branch = runCmd(["git", "branch", "--show-current"]);
  if (branch.code !== 0 || !snap.head) throw new Error("Handoff requires a committed Git repository.");
  const frontierPath = join(ROOT, FRONTIER_REL);
  const frontier = existsSync(frontierPath) ? readFileSync(frontierPath) : null;
  return {
    branch: branch.stdout.trim() || "HEAD",
    git_head: snap.head,
    tree_digest: snap.treeDigest,
    dirty: snap.dirty,
    axioms_hash: sha256(readFileSync(join(ROOT, "lattice/axioms.json"))),
    decisions_sha256: sha256(readFileSync(join(ROOT, "lattice/decisions.json"))),
    frontier_id: frontier ? (JSON.parse(frontier.toString("utf8")) as FrontierFile).capability_id : null,
    frontier_hash: frontier ? sha256(frontier) : null,
  };
}

function touchedHandoffFiles(): string[] {
  const tracked = runCmd(["git", "diff", "HEAD", "--no-renames", "--name-only", "-z", "--", ".", ":(exclude)" + HANDOFF_REL]);
  const staged = runCmd(["git", "diff", "--cached", "--no-renames", "--name-only", "-z", "--", ".", ":(exclude)" + HANDOFF_REL]);
  const untracked = runCmd(["git", "ls-files", "-z", "--others", "--exclude-standard"]);
  if ([tracked, staged, untracked].some((r) => r.code !== 0)) throw new Error("Cannot inspect handoff scope.");
  return [...new Set([tracked, staged, untracked].flatMap((r) => r.stdout.split("\0")).filter((p) => p && p !== HANDOFF_REL))].sort();
}

function validateHandoff(ho: Handoff): void {
  if (!ho || ho.schema_version !== "2.0" || !handoffId(ho.handoff_id) ||
      !(ho.parent_handoff_id === null || handoffId(ho.parent_handoff_id)) || ho.parent_handoff_id === ho.handoff_id ||
      !handoffText(ho.generated_at) || !handoffText(ho.objective) ||
      !(ho.from_mode === null || ho.from_mode === "A" || ho.from_mode === "B") ||
      !(ho.author === null || handoffText(ho.author)) ||
      ![ho.done, ho.next, ho.blockers].every(textList)) throw new Error("Invalid or legacy handoff; owner must serialize schema 2.0.");
  const b = ho.bindings;
  if (!b || !handoffText(b.branch) || typeof b.git_head !== "string" || !/^[0-9a-f]{40,64}$/.test(b.git_head) ||
      typeof b.dirty !== "boolean" || ![b.tree_digest, b.axioms_hash, b.decisions_sha256].every(hashValue) ||
      !(b.frontier_id === null || handoffText(b.frontier_id)) || !(b.frontier_hash === null || hashValue(b.frontier_hash)))
    throw new Error("Invalid handoff bindings.");
  if (!Array.isArray(ho.dead_ends) || ho.dead_ends.length > MAX_HANDOFF_ITEMS ||
      !ho.dead_ends.every((d) => d && [d.approach, d.failure_signature, d.why_rejected].every(handoffText)) ||
      !Array.isArray(ho.assumptions) || ho.assumptions.length > MAX_HANDOFF_ITEMS ||
      !ho.assumptions.every((a) => a && handoffText(a.text) && ["confirmed_by_owner", "provisional_unconfirmed"].includes(a.status)) ||
      !ho.scope_fence || ![ho.scope_fence.touched_files, ho.scope_fence.next_files, ho.scope_fence.do_not_touch].every(textList))
    throw new Error("Invalid dead ends, assumptions or scope fence.");
  if (!Array.isArray(ho.references) || ho.references.length > MAX_HANDOFF_ITEMS ||
      !ho.references.every((r) => r && handoffText(r.path) && handoffText(r.why) &&
        (r.location === "external" || (r.location === "repo" && hashValue(r.sha256)))))
    throw new Error("Invalid handoff references.");
}

function readHandoff(): Handoff {
  if (statSync(HANDOFF_PATH).size > MAX_HANDOFF_BYTES) throw new Error("Handoff exceeds 1 MiB.");
  const ho = JSON.parse(readFileSync(HANDOFF_PATH, "utf8")) as Handoff;
  validateHandoff(ho);
  return ho;
}

function loadExternalAcks(ho: Handoff): Set<string> {
  if (!existsSync(HANDOFF_ACK_PATH)) return new Set();
  try {
    const ack = JSON.parse(readFileSync(HANDOFF_ACK_PATH, "utf8"));
    if (ack.handoff_id !== ho.handoff_id || ack.handoff_tree_digest !== ho.bindings.tree_digest ||
        !textList(ack.acknowledged)) return new Set();
    return new Set(ack.acknowledged);
  } catch {
    return new Set();
  }
}

function evaluateReferences(refs: HandoffReference[], acks: Set<string>, cwd = ROOT) {
  const evaluated = refs.map((r) => {
    if (r.location === "repo") {
      let actual: string | null = null;
      try {
        actual = repoRefHash(r.path, cwd);
      } catch {
        return { ...r, state: "MISSING" };
      }
      return { ...r, live_sha256: actual, state: !actual ? "MISSING" : actual === r.sha256 ? "present" : "MODIFIED_REF" };
    }
    return { ...r, state: acks.has(r.path) ? "confirmed" : "EXTERNAL_MUST_CONFIRM" };
  });
  const unmet = evaluated.filter((r) => r.state !== "present" && r.state !== "confirmed");
  return { evaluated, unmet, blocked: unmet.length > 0 };
}

function handoffAdmission(ho: Handoff, live: HandoffBindings) {
  const governanceKeys = ["axioms_hash", "decisions_sha256", "frontier_id", "frontier_hash"] as const;
  const freshnessKeys = ["tree_digest", "dirty", "branch"] as const;
  const governance = governanceKeys.filter((k) => live[k] !== ho.bindings[k]);
  const freshness = freshnessKeys.filter((k) => live[k] !== ho.bindings[k]);
  const refs = evaluateReferences(ho.references, loadExternalAcks(ho));
  const status = governance.length ? "GOVERNANCE_DRIFT" : freshness.length ? "STALE_HANDOFF" : refs.blocked ? "BLOCKED" : "READY";
  return {
    status, objective: ho.objective, handoff_id: ho.handoff_id,
    mismatched_keys: [...governance, ...freshness], live_bindings: live,
    references: refs.evaluated, unmet: refs.unmet, scope_fence: ho.scope_fence,
    next: status === "READY"
      ? "Continue the objective."
      : "HALT. Reconcile binding drift with the owner or satisfy current reference acknowledgments; do not edit.",
  };
}

function handoffForStatus(_liveDigest: string): Record<string, unknown> {
  if (!existsSync(HANDOFF_PATH)) return {};
  try {
    const ho = readHandoff();
    const admission = handoffAdmission(ho, liveHandoffBindings());
    return {
      handoff: ho, handoff_admission: admission.status,
      handoff_mismatched_keys: admission.mismatched_keys,
      handoff_stale: admission.mismatched_keys.length > 0,
      handoff_references_blocked: admission.unmet.length > 0,
      handoff_references_unmet: admission.unmet,
    };
  } catch (err) {
    return { handoff_admission: "BLOCKED", handoff_error: String(err) };
  }
}

function cmdHandoff(args: string[]): number {
  const action = args[0] && !args[0].startsWith("--") ? args[0] : "show";
  const getArg = (flag: string): string | null => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
  };
  const getAll = (flag: string): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === flag && args[i + 1] !== undefined) {
        out.push(args[i + 1]);
        i++;
      }
    }
    return out;
  };

  if (action === "clear") {
    const had = existsSync(HANDOFF_PATH);
    if (had) rmSync(HANDOFF_PATH);
    if (existsSync(HANDOFF_ACK_PATH)) rmSync(HANDOFF_ACK_PATH);
    console.log(JSON.stringify({ status: had ? "CLEARED" : "NO_HANDOFF", path: HANDOFF_REL }));
    return 0;
  }

  if (action === "show") {
    const snap = getGitSnapshot();
    if (!existsSync(HANDOFF_PATH)) {
      console.log(
        JSON.stringify(
          {
            status: "NO_HANDOFF",
            path: HANDOFF_REL,
            hint: 'Record one with `bun run scripts/lattice.ts handoff set --objective "..."`',
          },
          null,
          2
        )
      );
      return 0;
    }
    try {
      const ho = readHandoff();
      const admission = handoffAdmission(ho, liveHandoffBindings());
      console.log(JSON.stringify({ ...ho, stale: admission.mismatched_keys.length > 0, live_tree_digest: snap.treeDigest,
        admission_status: admission.status, mismatched_keys: admission.mismatched_keys }, null, 2));
      return 0;
    } catch (err) {
      console.error(JSON.stringify({ status: "MALFORMED", path: HANDOFF_REL, error: String(err) }));
      return 1;
    }
  }

  if (action === "set") {
    const valueFlags = new Set(["--objective", "--summary", "--done", "--next", "--blockers", "--ref", "--ext-ref", "--from", "--author", "--dead-end", "--assumption", "--confirmed-assumption", "--next-file", "--do-not-touch"]);
    for (let i = 1; i < args.length; i++) {
      const flag = args[i];
      if (flag === "--fresh" || flag === "--cross-mode") continue;
      if (!valueFlags.has(flag) || !handoffText(args[i + 1]) || args[i + 1].startsWith("--")) {
        console.error(JSON.stringify({ error: "Invalid or missing handoff flag value: " + flag }));
        return 1;
      }
      i++;
    }
    const objective = getArg("--objective") ?? getArg("--summary");
    if (!objective) {
      console.error(
        JSON.stringify({
          error:
            'Usage: lattice.ts handoff set --objective "<goal>" [--done "..."]* [--next "..."]* [--blockers "..."]* [--ref "<path> :: <why>"]* [--ext-ref "<locator> :: <why>"]* [--from <A|B>] [--author <name>]',
        })
      );
      return 1;
    }


    try {
      const bindings = liveHandoffBindings();
      if (args.includes("--cross-mode") && bindings.dirty) throw new Error("CROSS_MODE_DIRTY: commit and push relevant changes before relaying.");
      const references = [
        ...getAll("--ref").map((r) => parseReference(r, "repo")),
        ...getAll("--ext-ref").map((r) => parseReference(r, "external")),
      ];
      const dead_ends = getAll("--dead-end").map((raw) => {
        const parts = raw.split("::").map((p) => p.trim());
        if (parts.length !== 3 || !parts.every(handoffText)) throw new Error("--dead-end requires approach :: failure_signature :: why_rejected.");
        return { approach: parts[0], failure_signature: parts[1], why_rejected: parts[2] };
      });
      let parent: string | null = null;
      if (!args.includes("--fresh") && existsSync(HANDOFF_PATH)) {
        // Invalid/legacy handoffs must not be silently discarded.
        parent = readHandoff().handoff_id;
      }
      const now = new Date().toISOString();
      const handoff: Handoff = {
        schema_version: "2.0",
        handoff_id: "ho-" + now.slice(0, 10).replace(/-/g, "") + "-" + randomBytes(3).toString("hex"),
        parent_handoff_id: parent,
        generated_at: now, from_mode: getArg("--from"), author: getArg("--author"),
        bindings, objective,
        done: getAll("--done"), next: getAll("--next"), blockers: getAll("--blockers"),
        dead_ends,
        assumptions: [
          ...getAll("--assumption").map((text) => ({ text, status: "provisional_unconfirmed" as const })),
          ...getAll("--confirmed-assumption").map((text) => ({ text, status: "confirmed_by_owner" as const })),
        ],
        scope_fence: { touched_files: touchedHandoffFiles(), next_files: getAll("--next-file"), do_not_touch: getAll("--do-not-touch") },
        references, open_drift_flags: readDriftEntries(ROOT).length,
      };
      validateHandoff(handoff);
      const payload = JSON.stringify(handoff, null, 2) + "\n";
      if (Buffer.byteLength(payload) > MAX_HANDOFF_BYTES) throw new Error("Handoff exceeds 1 MiB.");
      writeFileSync(HANDOFF_PATH, payload);
      // Even identical tree digests must not carry acknowledgments to a new baton.
      if (existsSync(HANDOFF_ACK_PATH)) rmSync(HANDOFF_ACK_PATH);
      console.log(JSON.stringify({
        status: "HANDOFF_WRITTEN", path: HANDOFF_REL, handoff_id: handoff.handoff_id,
        parent_handoff_id: parent, git_head: bindings.git_head, tree_digest: bindings.tree_digest,
        reference_count: references.length,
        ...(bindings.dirty ? { warning: "DIRTY_HANDOFF: same-machine WIP only; commit/push and reserialize before cross-mode transport." } : {}),
        hint: "Commit and push handoff.json on the active branch; never merge a live baton to main.",
      }));
      return 0;
    } catch (err) {
      console.error(JSON.stringify({ status: "HANDOFF_REJECTED", error: String(err) }));
      return 1;
    }
  }

  if (action === "check") {
    if (!existsSync(HANDOFF_PATH)) {
      console.log(JSON.stringify({ status: "NO_HANDOFF", path: HANDOFF_REL }, null, 2));
      return 0;
    }
    try {
      const admission = handoffAdmission(readHandoff(), liveHandoffBindings());
      console.log(JSON.stringify(admission, null, 2));
      return admission.status === "READY" ? 0 : 3;
    } catch (err) {
      console.log(JSON.stringify({ status: "BLOCKED", path: HANDOFF_REL, error: String(err) }, null, 2));
      return 3;
    }
  }

  if (action === "ack") {
    if (!existsSync(HANDOFF_PATH)) {
      console.error(JSON.stringify({ status: "NO_HANDOFF", path: HANDOFF_REL }));
      return 1;
    }
    let ho: Handoff;
    try {
      ho = readHandoff();
      const admission = handoffAdmission(ho, liveHandoffBindings());
      if (admission.mismatched_keys.length) {
        console.error(JSON.stringify(admission));
        return 3;
      }
    } catch (err) {
      console.error(JSON.stringify({ status: "MALFORMED", path: HANDOFF_REL, error: String(err) }));
      return 1;
    }
    const externals = (ho.references ?? []).filter((r) => r.location === "external").map((r) => r.path);
    const wanted = args.includes("--all") ? externals : getAll("--have");
    if (wanted.length === 0) {
      console.error(JSON.stringify({ error: 'Usage: lattice.ts handoff ack --have "<locator>" [--have ...] | --all' }));
      return 1;
    }
    const unknown = wanted.filter((w) => !externals.includes(w));
    if (unknown.length > 0) {
      console.error(JSON.stringify({ status: "UNKNOWN_EXTERNAL_REF", unknown, known_external_refs: externals }));
      return 1;
    }
    const prior = loadExternalAcks(ho);
    for (const w of wanted) prior.add(w);
    mkdirSync(LATTICE_DIR, { recursive: true });
    writeFileSync(
      HANDOFF_ACK_PATH,
      JSON.stringify(
        { handoff_id: ho.handoff_id, handoff_tree_digest: ho.bindings.tree_digest, acknowledged: [...prior].sort(), at: new Date().toISOString() },
        null,
        2
      ) + "\n"
    );
    const remaining = externals.filter((e) => !prior.has(e));
    console.log(
      JSON.stringify({
        status: "ACKNOWLEDGED",
        acknowledged: [...prior].sort(),
        remaining_external: remaining,
        hint: remaining.length === 0 ? "All external refs confirmed. Run `handoff check`." : "Still unconfirmed external refs remain.",
      })
    );
    return 0;
  }

  console.error(JSON.stringify({ error: "Usage: lattice.ts handoff <set|show|check|ack|clear>" }));
  return 1;
}

function cmdStatus(): number {
  const snap = getGitSnapshot();
  const governance = validateGovernance();
  console.log(
    JSON.stringify(
      {
        git_head: snap.head,
        dirty: snap.dirty,
        tree_digest: snap.treeDigest,
        governance_issues: governance,
        open_drift_flags: readDriftEntries(ROOT).length,
        ...horizonSummaryForStatus(ROOT),
        ...handoffForStatus(snap.treeDigest),
      },
      null,
      2
    )
  );
  return 0;
}

function main(): number {
  const [cmd, ...rest] = process.argv.slice(2);
  if (["component", "compose", "delegate", "pack", "inspect", "extract"].includes(cmd)) return compositionCLI(ROOT, [cmd, ...rest]);
  if (cmd === "init") return cmdInit(rest);
  if (cmd === "compile") return cmdCompile();
  if (cmd === "resolve") {
    const target = rest[0];
    if (!target) {
      console.error(JSON.stringify({ error: "Usage: lattice.ts resolve <path>" }));
      return 1;
    }
    const gov = validateGovernance();
    if (gov.length > 0) {
      console.log(JSON.stringify({ status: "FAIL", diagnostics: gov }, null, 2));
      return 1;
    }
    const out = resolveConstraints(target);
    console.log(JSON.stringify(out, null, 2));
    return out.status === "UNSAT_CONFLICT" ? 2 : 0;
  }
  if (cmd === "horizon") return cmdHorizon(rest);
  if (cmd === "handoff") return cmdHandoff(rest);
  if (cmd === "twin") return cmdTwin(rest);
  if (cmd === "sweep") return cmdSweep(rest);
  if (cmd === "flag") return cmdFlag(rest);
  if (cmd === "fork") return cmdFork(rest);
  if (cmd === "status") return cmdStatus();

  console.error(
    JSON.stringify({
      error: "Unknown command",
      commands: [
        "init --name <Project> [--owner <Handle>] [--layers a,b,c]",
        "compile",
        "component find|show / compose / delegate / pack / inspect / extract",
        "resolve <path>",
        "status",
        "horizon <show|check|crystallize <CAP-ID> --done ...|reconcile|pivot --reason ...>",
        'handoff <set --objective "..." [--cross-mode] [--fresh] [--dead-end ...] [--assumption ...] [--confirmed-assumption ...] [--next-file ...] [--do-not-touch ...] [--ref ...] [--ext-ref ...] | show | check | ack | clear>',
        "twin [--engine codex|claude] [--base main] [--dry-run]",
        "sweep [--engine claude|codex] [--dry-run]",
        "flag --type <conflict|stale|realization> --summary <text> [--github]",
        "fork <create|clean>",
      ],
    })
  );
  return 1;
}

process.exit(main());
