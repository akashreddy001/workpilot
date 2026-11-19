// Labels: validation, colours and pure helpers (no database), unit tested.

import { z } from "zod";

import { LABEL_COLORS } from "./colors";

export { LABEL_COLORS };
export type LabelColor = (typeof LABEL_COLORS)[number];

/** Same limits as the database (migration 0011). */
export const LABEL_NAME_MAX = 40;
export const LABELS_PER_TASK = 10;
export const LABELS_PER_WORKSPACE = 100;

export const labelNameSchema = z
  .string()
  .trim()
  .min(1, "Give the label a name.")
  .max(LABEL_NAME_MAX, `Keep label names under ${LABEL_NAME_MAX} characters.`);

export const labelColorSchema = z.enum(LABEL_COLORS);

export const labelInputSchema = z.object({ name: labelNameSchema, color: labelColorSchema.catch("gray") });
export type LabelInput = z.infer<typeof labelInputSchema>;

export type Label = { id: string; name: string; color: LabelColor };

export const COLOR_NAME: Record<LabelColor, string> = {
  gray: "Gray", red: "Red", orange: "Orange", amber: "Amber", green: "Green",
  teal: "Teal", blue: "Blue", indigo: "Indigo", purple: "Purple", pink: "Pink",
};

// Chip colours: soft background and readable text in both themes. Written out
// in full so Tailwind keeps every class.
export const CHIP_CLASS: Record<LabelColor, string> = {
  gray: "bg-zinc-100 text-zinc-700 ring-zinc-300/60 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-600/60",
  red: "bg-red-100 text-red-800 ring-red-300/60 dark:bg-red-950 dark:text-red-200 dark:ring-red-800/60",
  orange: "bg-orange-100 text-orange-800 ring-orange-300/60 dark:bg-orange-950 dark:text-orange-200 dark:ring-orange-800/60",
  amber: "bg-amber-100 text-amber-900 ring-amber-300/60 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-800/60",
  green: "bg-green-100 text-green-800 ring-green-300/60 dark:bg-green-950 dark:text-green-200 dark:ring-green-800/60",
  teal: "bg-teal-100 text-teal-800 ring-teal-300/60 dark:bg-teal-950 dark:text-teal-200 dark:ring-teal-800/60",
  blue: "bg-blue-100 text-blue-800 ring-blue-300/60 dark:bg-blue-950 dark:text-blue-200 dark:ring-blue-800/60",
  indigo: "bg-indigo-100 text-indigo-800 ring-indigo-300/60 dark:bg-indigo-950 dark:text-indigo-200 dark:ring-indigo-800/60",
  purple: "bg-purple-100 text-purple-800 ring-purple-300/60 dark:bg-purple-950 dark:text-purple-200 dark:ring-purple-800/60",
  pink: "bg-pink-100 text-pink-800 ring-pink-300/60 dark:bg-pink-950 dark:text-pink-200 dark:ring-pink-800/60",
};

/** Swatch (dot) colour per label colour. */
export const DOT_CLASS: Record<LabelColor, string> = {
  gray: "bg-zinc-500", red: "bg-red-500", orange: "bg-orange-500", amber: "bg-amber-500", green: "bg-green-500",
  teal: "bg-teal-500", blue: "bg-blue-500", indigo: "bg-indigo-500", purple: "bg-purple-500", pink: "bg-pink-500",
};

/** The first `max` labels to show as chips, and how many more there are ("+2"). */
export function chipOverflow<T>(labels: T[], max = 3): { shown: T[]; hidden: number } {
  return { shown: labels.slice(0, max), hidden: Math.max(0, labels.length - max) };
}

/** Labels A to Z, ignoring capitals (the order used everywhere). */
export function sortLabels<T extends { name: string }>(labels: T[]): T[] {
  return [...labels].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}
