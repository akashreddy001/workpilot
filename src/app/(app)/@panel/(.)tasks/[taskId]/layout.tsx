import type { ReactNode } from "react";

import { TaskSheet } from "./task-sheet";

/** Opening a task from inside the app slides it over the current page. */
export default function TaskSheetLayout({ children }: { children: ReactNode }) {
  return <TaskSheet>{children}</TaskSheet>;
}
