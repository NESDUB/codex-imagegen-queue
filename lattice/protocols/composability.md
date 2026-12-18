# Lattice composability protocol v1

One governance system: `AGENTS.md`, axioms, compiled decisions, Horizon and handoffs remain authoritative. The registry is a discovery/selection index, not a parallel authority, roadmap, or permission to implement uncommitted work. This protocol is language-neutral. Use only capabilities needed for the active frontier or already settled. Do not create empty directories or speculative interfaces for future work.

## Operating sequence
1. Discover actual existing code, contracts, tokens and candidates (registry + structural search, not just filenames). Read the exact contract and check applicable rules. Reuse, configure, adapt or compose first. If new logic is necessary, document the missing capability, prior candidates and why reuse is insufficient.
2. Define the smallest seam needed by the task. A contract names responsibility, input/output, units, errors, ownership, lifecycle, permitted dependencies and tests. If a public/load-bearing interface would change, use existing reconciliation/HALT_SPEC_GAP; do not silently version or shim around it.
3. Develop source independently from presentation, host runtime and packaging. One selected authoritative provider per contract in a composition; independent alternatives are experimental. Preserve prior reference implementations. Mark adoption explicitly under owner authority; a registry entry or successful build is not qualification.
4. Assemble target-specific artifacts from the declared graph. Preserve source identity and reproducible recipe. No copy-paste DSP, duplicate clocks, duplicate state, unrelated CSS, hidden service locators or auto-registration. Generated files are not source authority.
5. Use project tests and actual experiential evidence when useful. Distinguish structure/integrity, build success, behavioral conformance and human approval. No new mandatory universal verification gate. An incomplete component may remain a useful experiment, not a compatible adopted provider.
6. Handoffs reference the manifest, contract, recipe and dependency lock via existing `--ref` fields. Never override the frontier or owner decisions.

## Registry and manifests
`lattice/components.json` starts empty. Its owner-controlled `contracts` maps exact contract identity (`phrase-frame@1`) to a project-relative UTF-8 specification. `components` lists paths to component manifests. `active` maps contract identity to exact adopted provider (`renderer.ribbon@1.0.0`). Paths relative to the repo; source paths in a manifest relative to its directory. Component identifiers use lowercase dotted/hyphenated words; versions are three-part integers; contract compatibility is exact major identity, not inferred from filenames or semver ranges. Behavioral compatibility requires tests/review. Same identity/version with changed source bytes invalidates dependency locks; do not silently change released artifacts. Different provider versions may implement the same major contract; selection must be deliberate.

```json
{
  "schema_version": 1,
  "id": "renderer.ribbon",
  "version": "0.1.0",
  "provides": "phrase-renderer@1",
  "requires": ["phrase-frame@1", "design-tokens@1"],
  "kind": "renderer",
  "targets": ["web"],
  "lifecycle": "experimental",
  "provenance": "Owner-directed independent visual experiment",
  "entry": "renderer.mjs",
  "files": ["renderer.mjs", "README.md"]
}
```

Kinds: logic, renderer, theme, adapter, application, harness. Targets: web, native, wasm, headless. Lifecycle: experimental, adopted, deprecated (project research qualification can have additional evidence rules). Contract names/paths, build targets and internal source language are project-specific. Registry is locked under existing `lattice/**`; adding/adopting providers requires explicit owner authorization. No requirement to index every private utility. The registry only indexes actual reusable seams. Native packages may use the project compiler; v1 provides an exact dependency plan, not a universal native compiler.

## Build recipes
A recipe has `schema_version: 1`, `target`, `roots` (contract identities), optional `selections` (contract -> exact provider), `experimental: true` only for isolated comparison, and `template` for web. No undeclared alternative selection. Dependency resolution rejects missing contracts, cycles, target mismatch, invalid selection or unadopted providers unless explicitly experimental. The lock hashes contract, manifest and source files. Treat it as a reproducibility record, not proof of correctness; retain alongside evidence.

Built-in browser adapter: one self-contained ESM entry per selected component, imported by exact `@lattice/<contract>` specifier. Host template owns the UI shell and lifecycle and includes `<!-- LATTICE_IMPORT_MAP -->` before module scripts. Compiler embeds entry modules as data URLs in an import map. The host imports the renderer and dependencies; providers import only declared direct dependencies. Styling may be scoped through a renderer's mount hook or a token module; non-entry CSS/assets/multi-file ESM/native/WASM must be handled by a project compiler adapter before web assembly. The tool does not transpile arbitrary code, infer imports, sanitize JavaScript or establish semantic conformance. Do not use it to run unreviewed external code with privileges. Review and test in isolated browser/process with no secrets or production data.

This protocol is independent of project language. Native Rust/C++/Swift/Python build adapters consume the plan and implement actual bindings. No mandatory port, global SDK or arbitrary cross-language ABI.
