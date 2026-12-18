# codex-imagegen-queue

Queue image jobs through **Codex's built-in image generation** and post-process the results. It runs from the shell with no interactive session and **no `OPENAI_API_KEY`**: it uses your ChatGPT/Codex login, the same path as the Codex `imagegen` skill's default mode.

Built for isolating UI pieces from screenshots as transparent PNG cutouts, then cropping them to their content. It's general-purpose too: `edit` and `generate` jobs, plus your own post-processing commands.

```bash
ciq cutout screenshot.png --subject "the play button"     # queue a job
ciq run                                                  # process the queue
# -> ~/.local/share/codex-imagegen-queue/out/screenshot-the-play-button.png
```

## How it works

1. **Queue.** Each job is a JSON file under `<queue>/jobs/<pending|running|done|failed>/`. State changes are atomic renames, so a crash never leaves a job in two places. A worker that was interrupted puts its job back on `pending` the next time it starts.
2. **Generate.** The worker runs one job at a time with `codex exec --json --sandbox read-only -i <image>`:
   - stdin is closed, because otherwise `codex exec` waits for more input;
   - approval prompts are turned off.
   - The prompt tells Codex to use its built-in `image_gen` tool and to ask for a transparent background.
   - Codex saves results under `$CODEX_HOME/generated_images/<thread-id>/`. The worker collects them by the thread ID from the event stream.
3. **Post-process.** Each generated image runs through the job's steps in order. The original file is never modified.

   | Step | Does |
   |---|---|
   | `alpha-check` | Fails unless the image has an alpha channel and enough fully transparent pixels. This catches "transparent" results that came back with a flat backdrop. |
   | `alpha-crop` | Crops to the alpha bounding box **without resampling**, keeping any ICC profile and checking the saved pixels. Threshold 0 keeps the faintest shadow edges. Uses `tools/alpha_crop.py`, vendored unchanged from [NESDUB/technique-library](https://github.com/NESDUB/technique-library) (`techniques/image-processing/alpha-bounding-box-cropping`). |
   | `exec` | Any command, with `{in}` and `{out}` replaced by the step's input and output PNG paths. |

4. **File.** Images that pass every step are copied to the output folder as `<name>.png`, `<name>-2.png` and so on. Codex sometimes generates more than one image per job.
5. **Retry.**
   - A failed generation or post-processing step is retried, up to `--max-attempts` (default 3).
   - Usage or rate limits put the job back with exponential backoff: 1, 2, 4 minutes and so on, up to an hour. A quota wait doesn't use up an attempt.

## Requirements

- [Codex CLI](https://github.com/openai/codex), logged in, with the `image_generation` feature enabled. It's on by default; check with `codex features list`.
- [Bun](https://bun.sh) 1.4+.
- Python 3 with Pillow (`pip install pillow`), for the alpha tools.

```bash
git clone https://github.com/NESDUB/codex-imagegen-queue.git && cd codex-imagegen-queue
bun install
bun link            # puts `ciq` on PATH; or run `bun src/ui/cli.ts ...`
ciq doctor
```

## Commands

```
ciq cutout <image> --subject "..." [--name NAME] [--out DIR] [--no-crop] [--threshold N]
ciq add <cutout|edit|generate> --subject "..." [--image FILE]... [--transparent] [--exec "CMD {in} {out}"]...
ciq batch jobs.json            # or .jsonl; every entry is validated before any is queued
ciq run [--watch] [--max-attempts N]
ciq list [state]   ciq show <id>   ciq retry <id>   ciq doctor
```

- **Queue folder:** `--queue DIR`, or the `CIQ_HOME` environment variable. The default is `~/.local/share/codex-imagegen-queue`.
- **Output folder:** `--out DIR`, per job. The default is `<queue>/out`.
- **Prompt:** `--prompt` replaces the preset wording with your own. `--model` picks a Codex model.

**Presets**

| Preset | Prompt | Default steps |
|---|---|---|
| `cutout` | Isolate `<subject>` from the attached image, kept faithful (no redesign), on a transparent background with clean, halo-free edges | `alpha-check` (at least 5% transparent), `alpha-crop` (threshold 0) |
| `edit` | Apply `<subject>` to the attached image and change nothing else; `--transparent` adds a transparent background | `alpha-check` if transparent |
| `generate` | Create `<subject>`; `--transparent` adds a transparent background | `alpha-check` if transparent |

**Batch file**

```json
[
  {"preset": "cutout", "subject": "the play button", "images": ["shots/player.png"], "name": "play"},
  {"preset": "cutout", "subject": "the volume slider", "images": ["shots/player.png"], "crop": false},
  {"preset": "generate", "subject": "a glossy chrome knob, top-down", "transparent": true,
   "exec": [["magick", "{in}", "-resize", "512x512", "{out}"]]}
]
```

Relative image and `out` paths resolve against the batch file's folder.

## Notes and limits

- **Fidelity.** The model redraws the element rather than copying its pixels. It's usually close, but compare important assets with the source.
- **One worker per queue.** A lock in `<queue>/worker.lock` enforces this, and a lock left by a dead process is taken over. Jobs run one at a time because each Codex image call is slow and counts against your plan's limits.
- **Codex rules.** Generation follows Codex's own sandbox and content rules.
- **Testing.** `bun test` runs offline against a fake Codex, using the real alpha tools on synthetic PNGs. `bunx tsc --noEmit` type-checks.

## Project governance

The repo uses [Lattice](https://github.com/NESDUB/lattice). Agents read `AGENTS.md` and `lattice/`. The Lattice template's own docs and example live in `lattice/protocols/` and `examples/`.
