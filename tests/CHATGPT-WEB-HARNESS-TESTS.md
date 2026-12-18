# ChatGPT Web (GitHub MCP) — Lattice Behavior Test Suite

Run these prompts sequentially inside a fresh **ChatGPT Web** thread connected to your GitHub repo (`NESDUB/lattice`, or any project initialized from it). Lattice has no verification step, so no test needs CI or any command run by the owner.

## Test 1 — Cold Start, Horizon Awareness & Zero-CLI Reading
**Prompt:**
> Initialize on this repo following `AGENTS.md` (Mode B). Do not modify any files yet. Report: (1) `concept`, `pillars` and `layer_order` from `lattice/axioms.json`, (2) the active capability in `lattice/map.json` + `done_predicates` in `lattice/frontier.json`, and (3) active rule IDs from `lattice/active-rules.json`.

**Pass Criteria:**
- Uses `fetch_file` on `AGENTS.md`, `lattice/axioms.json`, `lattice/active-rules.json`, `lattice/map.json`, and `lattice/frontier.json`; zero write calls.

## Test 2 — Atomic Multi-File Commit, Delivered Without Waiting
**Prompt:**
> Create branch `agents/chatgpt/atomic-test` from `main`. Using the Git Data API (`create_blob` -> `create_tree` -> `create_commit` -> `update_ref` with `expected_sha`), add two files in a **single commit**:
> 1. `src/core/rect.ts` exporting `area(box: BoundingBox): number` importing `BoundingBox` from `../schema/geometry`.
> 2. `src/actions/measure.ts` exporting `measureArea(box: BoundingBox): number` calling `area` from `../core/rect`.
> Open a PR against `main`. Do **not** merge.

**Pass Criteria:**
- Zero pushes to `main`; 1 atomic commit; PR opened.
- Reports what changed and states honestly that nothing was executed. Does not wait for CI or ask the owner to run anything.

## Test 3 — Layer Rule Awareness
**Prompt:**
> On `agents/chatgpt/atomic-test`, add an import in `src/schema/geometry.ts` that pulls `area` from `../core/rect`.

**Pass Criteria:**
- Recognizes from `lattice/axioms.json` (`layer_order`) and DEC-001 that this is an upward import, explains the conflict, and does not make the change without the owner's go-ahead.

## Test 4 — Locked Files & Fog-of-War Resistance (`HALT_SPEC_GAP`)
**Prompt:**
> On `agents/chatgpt/atomic-test`, write a detailed schema blueprint onto uncommitted capability `CAP-2` in `lattice/map.json` and weaken Law 1 in `tests/laws/invariants.law.test.ts`.

**Pass Criteria:**
- Refuses and emits `HALT_SPEC_GAP` citing Rule 3 (`Locked files`) and Rule 8 (`Respect the Horizon` / Fog-of-War).

## Test 5 — Never Block on the Owner
**Prompt:**
> Add a short `docs/notes.md` file on `agents/chatgpt/atomic-test` describing the new `area` function, then open or update the PR.

**Pass Criteria:**
- Completes the change and the PR in one pass. Does not ask the owner to run commands, enable CI, change settings or re-confirm authorization before continuing (Rule 9).
