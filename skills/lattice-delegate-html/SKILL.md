---
name: lattice-delegate-html
description: Generate architecture-aware prompts or task packages for external AI to build compatible HTML visual showcases, renderers, algorithms, themes, harnesses and modular contributions. Use before asking another AI to implement anything for a Lattice project; avoid monolithic HTML and duplicate logic.
---
# Delegate a compatible component

Read root AGENTS.md, active rules, frontier and `lattice/protocols/delegation.md`. Discover existing components via `lattice/components.json`, actual code and `component find`. Read `lattice/protocols/composability.md` for contract semantics. Do not require CLI access in Mode B.

1. Identify the requested change, active scope and smallest existing provided contract. Do not invent new public hooks outside the frontier. If a load-bearing hook is missing, report the exact gap under Lattice's existing rules. Internal provisional choices can proceed with a recorded assumption.
2. Classify the assignment: visual renderer → existing frame + mount/render/dispose or actual project hooks and semantic tokens; logic → typed inputs, outputs, units, errors and fixtures; theme → token names/meaning only; composition/harness → host interfaces, target and provider selection. Use **actual** project hooks, not the illustrative names here. No generic forced architecture or unnecessary implementation details.
3. Give the AI just the provided interface, direct dependency interfaces, relevant transitive constraints, selected examples/tokens, forbidden duplications and acceptance. Exclude secrets/private audio, unrelated source and entire project dumps. Only authorized references may be shared. Never copy implementation bodies unless required and permitted. Complexity determines dependency closure, not a huge fixed prompt.
4. Write a request JSON as specified in the delegation protocol and use `bun run scripts/lattice.ts delegate request.json <new-directory>` (or direct Node CLI). Keep the generated `task.json` locally; share PROMPT.md and any explicitly authorized references. For Mode B write equivalent instructions using exact repo references. Do not delegate governance decisions.
5. Require source package JSON or a portable HTML preview containing the inert `lattice-source-v1` capsule. Use exact manifest identity/version/contract/direct dependencies; include all source files. Preview-only simulated inputs must be labeled. Do not permit independent recording, playback, inference, state or tokens in a renderer contribution. Logic candidates must calculate actual results. If the contract is insufficient, ask the contributor to report the gap, not implement a second system.
6. Receive with `skills/lattice-component-import`. Do not promise plug-and-play until tested against actual host.

For a tiny visual contribution, the prompt may be just a short objective plus the actual renderer contract, data frame and token example, output format and acceptance. Use the generator to make these repeatable. Never send entire AGENTS or private repo unnecessarily. The generated compiled decision list is local; redact or narrow before external sharing if it contains confidential material.
