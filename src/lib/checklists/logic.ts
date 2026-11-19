// Checklists: validation and pure helpers (no database), unit tested.

import { z } from "zod";

/** Same limits as the database (migration 0011). */
export const CHECKLIST_MAX_ITEMS = 50;
export const CHECKLIST_BODY_MAX = 200;

export const checklistBodySchema = z
  .string()
  .trim()
  .min(1, "Write something for the item.")
  .max(CHECKLIST_BODY_MAX, `Keep items under ${CHECKLIST_BODY_MAX} characters.`);

export type ChecklistProgress = { done: number; total: number; percent: number };

export function checklistProgress(done: number, total: number): ChecklistProgress {
  return { done, total, percent: total > 0 ? Math.round((done / total) * 100) : 0 };
}

/** "3/5" for list rows and board cards; null when the task has no checklist. */
export function checklistBadge(p: { done: number; total: number } | undefined): string | null {
  return p && p.total > 0 ? `${p.done}/${p.total}` : null;
}

export type MoveDirection = "up" | "down";
export const moveDirectionSchema = z.enum(["up", "down"]);
