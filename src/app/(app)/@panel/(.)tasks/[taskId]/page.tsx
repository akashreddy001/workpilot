import { Suspense } from "react";

import { TaskPanel } from "../../../tasks/[taskId]/task-panel";
import { PanelSkeleton } from "../../../tasks/[taskId]/panel-skeleton";

export default function TaskSheetPage({ params }: { params: Promise<{ taskId: string }> }) {
  return (
    <Suspense fallback={<PanelSkeleton />}>
      <TaskPanel params={params} inSheet />
    </Suspense>
  );
}
