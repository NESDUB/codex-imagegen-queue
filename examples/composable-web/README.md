# Runnable composability demonstration

One deterministic **synthetic signal** and theme, two interchangeable views. No audio, proprietary implementation, real musical analysis, private recordings or new application architecture. This is a miniature isolated project with its own registry and illustrative active frontier, not a new frontier in the enclosing project.

From the Lattice root (Node 22+ or Bun):

```sh
mkdir -p /tmp/lattice-example
node scripts/composition/cli.mjs --project examples/composable-web compose examples/composable-web/bars.json /tmp/lattice-example/bars.html
node scripts/composition/cli.mjs --project examples/composable-web compose examples/composable-web/ring.json /tmp/lattice-example/ring.html
node scripts/composition/cli.mjs --project examples/composable-web delegate examples/composable-web/delegate-ring.json /tmp/lattice-example/task
node scripts/composition/cli.mjs pack examples/composable-web/components/renderer.ring /tmp/lattice-example/ring.html /tmp/lattice-example/returned.html
node scripts/composition/cli.mjs --project examples/composable-web inspect /tmp/lattice-example/returned.html /tmp/lattice-example/task/task.json
node scripts/composition/cli.mjs --project examples/composable-web extract /tmp/lattice-example/returned.html /tmp/lattice-example/extracted /tmp/lattice-example/task/task.json
cmp examples/composable-web/components/renderer.ring/index.mjs /tmp/lattice-example/extracted/index.mjs
```

Use a fresh output folder on subsequent runs. Open the two HTML files in a modern browser supporting import maps, or serve locally with `python3 -m http.server 8000 --directory /tmp/lattice-example`. Move the phase slider to exercise the identical signal generator. Dispose removes the renderer. The dependency locks prove the selected signal/theme files are unchanged; the browser test compares actual arrays.

`delegate-ring.json` simulates the scope an external AI would receive. It gets only renderer and theme contracts, not signal implementation, audio code, or unrelated source. `renderer.ring` is the local original demonstration of a possible external contribution, not a real Gemini response. `pack` produces its HTML interchange; `extract` restores the same bytes. The preview is not automatically executed. The registry marks the ring experimental and the recipe explicitly selects it; no adoption occurs on import.

`generated/` includes the distributed derived HTMLs, dependency locks, scoped prompt and task binding for convenience; rebuild from the source files above.
