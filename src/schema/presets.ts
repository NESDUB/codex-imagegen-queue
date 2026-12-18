// Presets turn a short request into a full JobSpec prompt. Pure: no I/O.
// Prompt wording follows the Codex imagegen skill: use the built-in image_gen tool, ask for a
// transparent background explicitly, keep the generated alpha, and repeat invariants for edits.
import type { PostStep } from "./job";

export type PresetName = "cutout" | "edit" | "generate";

export interface PresetInput {
  /** cutout: what to isolate ("the central volume knob"); edit/generate: the instruction itself. */
  readonly subject: string;
  readonly hasImages: boolean;
  readonly transparent?: boolean;
}

export interface PresetResult {
  readonly prompt: string;
  readonly transparent: boolean;
  readonly post: readonly PostStep[];
}

const RULES =
  "Use your built-in image generation tool (image_gen) for this; do not write code, do not use any CLI or API fallback, and do not ask questions. " +
  "Generate exactly one image. When the image has been generated, reply with only the word DONE.";

export function buildPreset(name: PresetName, input: PresetInput): PresetResult {
  const subject = input.subject.trim();
  if (!subject) throw new Error("subject is empty");
  if (name === "cutout") {
    if (!input.hasImages) throw new Error("cutout needs at least one source image");
    return {
      transparent: true,
      prompt:
        `Edit the attached image: isolate only ${subject} on a fully transparent background. ` +
        "Keep it faithful to the source: same shape, colors, text, lighting and proportions; do not redesign, restyle, add or remove details. " +
        "Remove everything else, including the surrounding UI, backdrop and shadows that are not part of the element. " +
        "Clean edges with no halo or fringe from the old background; keep genuinely translucent parts partially transparent. " +
        "Output a PNG with a transparent background, the element centered with a small margin, at the highest available resolution. " +
        RULES,
      post: [
        { kind: "alpha-check", minTransparentFraction: 0.05 },
        { kind: "alpha-crop", threshold: 0 }
      ]
    };
  }
  const transparent = input.transparent ?? false;
  const bg = transparent ? " Output a PNG with a transparent background, clean edges, no halo." : "";
  if (name === "edit") {
    if (!input.hasImages) throw new Error("edit needs at least one source image");
    return {
      transparent,
      prompt: `Edit the attached image: ${subject}. Change only what is asked; keep everything else unchanged.${bg} ${RULES}`,
      post: transparent ? [{ kind: "alpha-check", minTransparentFraction: 0.01 }] : []
    };
  }
  return {
    transparent,
    prompt: `Create an image: ${subject}.${bg} ${RULES}`,
    post: transparent ? [{ kind: "alpha-check", minTransparentFraction: 0.01 }] : []
  };
}
