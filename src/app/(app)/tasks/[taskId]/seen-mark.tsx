"use client";

import { useEffect } from "react";

import { markTaskSeenAction } from "../../notifications/actions";

/** Clears a task's "new" mark once it's really on screen (not when it's only prefetched). */
export function SeenMark({ taskId }: { taskId: string }) {
  useEffect(() => void markTaskSeenAction(taskId), [taskId]);
  return null;
}
