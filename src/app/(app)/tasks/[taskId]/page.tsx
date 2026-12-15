import type { Metadata } from "next";
import { Suspense } from "react";

import { PanelSkeleton } from "./panel-skeleton";
import { TaskPanel } from "./task-panel";

export const metadata: Metadata = { title: "Task · WorkPilot" };

/** A task's own page (links in emails, refreshes): the same panel, on its own. */
export default function TaskPage(props: PageProps<"/tasks/[taskId]">) {
  return (
    <div className="wp-task-page">
      <Suspense fallback={<PanelSkeleton />}>
        <TaskPanel params={props.params} />
      </Suspense>
    </div>
  );
}
