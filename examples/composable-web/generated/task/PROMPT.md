# Lattice scoped contribution: renderer.ring

Objective: Provide an alternative radial amplitude visualization; keep the host and signal engine unchanged.

Active frontier: CAP-1. Implement ONLY the assigned component.

## Contract and scope

{
  "component": {
    "id": "renderer.ring",
    "version": "1.0.0",
    "provides": "renderer@1",
    "requires": [
      "theme@1"
    ],
    "kind": "renderer"
  },
  "target": "web",
  "acceptance": [
    "Consume the provided immutable frame and semantic tokens.",
    "Draw 64 amplitudes radially, respond to phase-driven frame updates, remove owned DOM on dispose.",
    "Do not implement a second signal generator or any audio logic."
  ]
}


Use the supplied direct dependency contracts. Transitive dependencies are host-owned; do not reimplement them or add undeclared imports. Existing logic remains authoritative. Do not modify host, registry, governance, or public contracts. If insufficient, return a specific contract-gap proposal, not a workaround. Experimental output only.

Renderer: no microphone, audio clock, detection, trimming, persistence or independent production state. Consume host-supplied data and callbacks. Mount only in the given host; clean up listeners/timers on disposal.

## Relevant contracts (direct and transitive; only direct imports permitted)

### renderer@1
# renderer@1
Browser ESM `@lattice/renderer@1` exports `mount(host, context)` returning `{render(frame), dispose()}`. host is an HTMLElement dedicated to component; context.tokens is frozen theme@1 tokens. frame is immutable `{amplitudes: readonly number[64], phase: number}`. No global DOM mutation, engine calls, clocks, capture, or host state. Render synchronously; dispose removes owned DOM/listeners. Preserve the host element.


### theme@1
# theme@1
Browser ESM `@lattice/theme@1` exports frozen `tokens` with keys surface, ink, accent, rail (CSS color strings). Use these semantic tokens; do not redefine them in renderer code.


## Existing provider identities (do not copy implementations)

[
  {
    "ref": "theme.daylight@1.0.0",
    "path": "components/theme.daylight/component.json",
    "provides": "theme@1",
    "requires": [],
    "kind": "theme",
    "lifecycle": "adopted",
    "targets": [
      "web"
    ]
  }
]


## Applicable governance (compiled rules; scope determines applicability)

[
  {
    "id": "COMP-001",
    "scope": [
      "**"
    ],
    "invariant": "Discover existing contracts, components and tokens before creating mechanisms; reuse or adapt compatible implementations; record why new logic is required."
  },
  {
    "id": "COMP-002",
    "scope": [
      "**"
    ],
    "invariant": "Keep one explicitly selected adopted provider per contract/context; experimental alternatives remain independent; preserve source boundaries and versioned interfaces."
  },
  {
    "id": "COMP-003",
    "scope": [
      "**"
    ],
    "invariant": "Compose deliverables from declared dependency graphs and source components; generated HTML, bundles and executables are derived artifacts."
  },
  {
    "id": "COMP-004",
    "scope": [
      "**"
    ],
    "invariant": "Delegate only the active task with relevant contracts, dependencies, acceptance criteria and a structured source return; treat external submissions as untrusted data and never auto-adopt."
  },
  {
    "id": "COMP-005",
    "scope": [
      "**"
    ],
    "invariant": "Respect the Adaptive Horizon: define contracts only for active or settled capabilities, preserve load-bearing seams and use reconciliation for breaking changes."
  },
  {
    "id": "DEC-001",
    "scope": [
      "src/**",
      "packages/**",
      "apps/**"
    ],
    "invariant": "Respect strict acyclic layer_order defined in lattice/axioms.json. Never import upward across layers."
  },
  {
    "id": "DEC-002",
    "scope": [
      "src/**",
      "packages/**",
      "apps/**"
    ],
    "invariant": "Route state mutations through explicit typed contracts/actions rather than hidden globals or direct UI mutation."
  },
  {
    "id": "DEC-004",
    "scope": [
      "tests/**",
      "src/**",
      "packages/**",
      "apps/**"
    ],
    "invariant": "Cover core invariants with property/round-trip laws and never introduce empty catch blocks."
  },
  {
    "id": "DEC-003",
    "scope": [
      "src/**",
      "packages/**",
      "apps/**"
    ],
    "invariant": "Encode domain states as strict discriminated unions / FSMs with exhaustive checks; keep modules focused and under ~400 lines."
  }
]


## Return format

Return one JSON source package or a standalone HTML preview with an inert source capsule. Manifest schema_version: 1, id/version/provides/kind/requires exactly as assigned, targets: [target], lifecycle: experimental, provenance: truthful source description, entry: relative source file, files: exact relative source paths. Include each file as {"path":"...","text":"..."}. No generated dependency code inside source files. The preview shell is disposable; it may use explicitly labeled mock host inputs when no real host is available. Never represent simulated outputs as real engine results. The host will compose and test the extracted sources.

{
  "schema_version": 1,
  "manifest": {
    "schema_version": 1,
    "id": "renderer.ring",
    "version": "1.0.0",
    "provides": "renderer@1",
    "requires": [
      "theme@1"
    ],
    "kind": "renderer",
    "targets": [
      "web"
    ],
    "lifecycle": "experimental",
    "provenance": "describe actual origin",
    "entry": "entry.js",
    "files": [
      "entry.js"
    ]
  },
  "files": [
    {
      "path": "entry.js",
      "text": "/* replace with actual source */"
    }
  ]
}


For HTML use exactly <script type="application/json" id="lattice-source-v1"> followed by the JSON and </script>. Escape every literal < inside JSON as \u003c. Do not fabricate SHA-256 hashes; the importer computes them. Source bytes must match the preview contribution. No secrets, external requests, undeclared dependencies or global side effects. Report actual tests and limitations.

## Acceptance

- Consume the provided immutable frame and semantic tokens.

- Draw 64 amplitudes radially, respond to phase-driven frame updates, remove owned DOM on dispose.

- Do not implement a second signal generator or any audio logic.

Output only relevant source, tests (within the declared files) and brief limitations. Keep new logic local; preserve the existing contracts.
