import { ArrowLeft, CalendarCheck, CalendarClock, CalendarPlus, FolderKanban, UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { ActivityTimeline } from "@/components/app/activity-timeline";
import { DueText, PriorityIcon, StatusBadge } from "@/components/app/work-items";
import { Avatar, Card, CardHeader, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import {
  allowedStatuses,
  canAssignTask,
  canDeleteComment,
  canEditChecklist,
  canManageLabels,
  canDeleteTask,
  canTickChecklist,
  canUpdateComment,
  canUpdateTask,
  isAdmin,
  type TaskStatusValue,
} from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { PRIORITY_LABEL, isOpen, todayIso } from "@/lib/dashboard/logic";
import { uuid } from "@/lib/people/schemas";
import { listActivity } from "@/lib/activity/queries";
import { listAttachments } from "@/lib/attachments/attachments";
import { listChecklist } from "@/lib/checklists/data";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { canAttach, canDeleteAttachment } from "@/lib/attachments/rules";
import { extractMentionIds } from "@/lib/notifications/mentions";
import { namesFor } from "@/lib/notifications/queries";
import { listActiveMemberOptions } from "@/lib/projects/queries";
import { getTask, listComments } from "@/lib/tasks/queries";
import { nextStatus } from "@/lib/tasks/schemas";

import { Attachments, type AttachmentItem } from "./attachments";
import { Checklist, type ChecklistItemView } from "./checklist";
import { Comments, type CommentView } from "./comments";
import { AssigneeControl, DeleteTask, DetailsEditor, StatusControl } from "./task-controls";
import { TaskLabels } from "./task-labels";

export const metadata: Metadata = { title: "Task · WorkPilot" };

const fmtDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function Row({ icon: Icon, label, children }: { icon: typeof UserRound; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
        <Icon className="size-3.5" aria-hidden /> {label}
      </dt>
      <dd className="min-w-0 text-right text-sm text-fg">{children}</dd>
    </div>
  );
}

function Person({ id, name }: { id: string | null; name: string | null }) {
  if (!id || !name) return <span className="text-subtle">Nobody</span>;
  return (
    <Link href={`/people/${id}`} className="inline-flex items-center gap-2 hover:underline">
      <Avatar name={name} seed={id} size="sm" /> <span className="truncate">{name}</span>
    </Link>
  );
}

const STEP_LABEL: Record<string, string> = {
  "todo>in_progress": "Start work",
  "in_progress>in_review": "Submit for review",
  "in_review>in_progress": "Withdraw from review",
  "in_progress>todo": "Back to To do",
};

/**
 * What the Progress card offers. Owners and admins: the usual next step as a
 * button (if allowed) and a picker of every allowed status. The assignee: one
 * button per work step. A note explains anything that isn't offered.
 */
function statusChoices(status: TaskStatusValue, allowed: TaskStatusValue[], admin: boolean, assignee: boolean) {
  if (admin) {
    const next = nextStatus(status);
    const steps = next && allowed.includes(next.to) ? [{ to: next.to, label: next.label === "Mark done" ? "Approve and mark done" : next.label }] : [];
    const note =
      status === "in_review" && !allowed.includes("done")
        ? "You can't approve your own task. Another owner or admin completes it."
        : !allowed.includes("done") && status !== "done"
          ? "Tasks assigned to you are completed by another owner or admin."
          : undefined;
    return { steps, options: [status, ...allowed] as TaskStatusValue[], note };
  }
  if (assignee) {
    const steps = allowed.map((to) => ({ to, label: STEP_LABEL[`${status}>${to}`] ?? to }));
    const note =
      status === "in_review"
        ? "Submitted. An owner or admin will review it and mark it done."
        : status === "done" || status === "cancelled"
          ? "Only an owner or admin can reopen this task."
          : "When the work is finished, submit it for review. An owner or admin marks it done.";
    return { steps, options: null, note };
  }
  return { steps: [], options: null, note: "Only the person assigned to this task, or an owner or admin, can update its progress." };
}

async function TaskView({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  if (!uuid.safeParse(taskId).success) notFound();
  const { user, actor, workspace } = await requireActiveWorkspace();
  const today = todayIso();

  const data = await withRls(user, async (tx) => {
    const task = await getTask(tx, workspace.id, taskId);
    if (!task) return null;
    // Active members feed both the assignee picker (managers+) and @mentions (everyone).
    const [comments, activeMembers, attachments, activity, checklist, taskLabels, allLabels] = await Promise.all([
      listComments(tx, workspace.id, taskId),
      listActiveMemberOptions(tx, workspace.id),
      listAttachments(tx, workspace.id, taskId),
      listActivity(tx, workspace.id, { kind: "task", taskId }),
      listChecklist(tx, workspace.id, taskId),
      labelsForTasks(tx, workspace.id, [taskId]),
      listLabels(tx, workspace.id),
    ]);
    // Names for everyone mentioned, including people who have since left.
    const mentionNames = await namesFor(tx, [...new Set(comments.flatMap((c) => extractMentionIds(c.body)))]);
    return { task, comments, activeMembers, mentionNames, attachments, activity, checklist, labels: taskLabels.get(taskId) ?? [], allLabels };
  });
  if (!data) notFound();
  const { task, comments, activeMembers, mentionNames, attachments, activity, checklist, labels, allLabels } = data;
  const checklistItems: ChecklistItemView[] = checklist.map((c) => ({
    id: c.id,
    body: c.body,
    isDone: c.isDone,
    completedAt: c.completedAt?.toISOString() ?? null,
    completedByName: c.completedByName,
  }));
  const attachmentItems: AttachmentItem[] = attachments.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
    uploaderName: a.uploaderName,
    uploadedAt: a.uploadedAt.toISOString(),
    canDelete: canDeleteAttachment(actor, a),
  }));
  const members = isAdmin(actor) ? activeMembers : [];

  // Permission model v2: owners and admins edit the task's definition and
  // assign it; its assignee works on it (status steps, checklist ticks,
  // evidence). The server actions and the database check the same rules.
  const ref = { assigneeId: task.assigneeId, reporterId: task.reporterId };
  const canEdit = canUpdateTask(actor, ref);
  const canEditList = canEditChecklist(actor, ref);
  const canTick = canTickChecklist(actor, ref);
  const canAssignAny = canAssignTask(actor);
  const canClaim = false;
  const isAssignee = task.assigneeId === user.id;
  const allowed = allowedStatuses(actor, ref, task.status);
  const progress = statusChoices(task.status, allowed, isAdmin(actor), isAssignee);
  const key = `${task.projectKey}-${task.number}`;
  // A current assignee who's no longer active still shows in the picker.
  const memberOptions =
    task.assigneeId && !members.some((m) => m.userId === task.assigneeId)
      ? [{ userId: task.assigneeId, name: `${task.assigneeName ?? "Former member"} (inactive)` }, ...members]
      : members;

  const commentViews: CommentView[] = comments.map((c) => ({
    id: c.id,
    body: c.body,
    authorId: c.authorId,
    authorName: c.authorName,
    createdAt: c.createdAt.toISOString(),
    edited: c.updatedAt.getTime() - c.createdAt.getTime() > 1000,
    canEdit: canUpdateComment(actor, c),
    canDelete: canDeleteComment(actor, c),
  }));

  return (
    <div className="space-y-6">
      <Link href={`/projects/${task.projectId}`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" aria-hidden /> {task.projectName}
      </Link>

      {/* Grid order: task, checklist, side panel, then attachments, comments
          and activity. On phones the checklist sits right under the task; on
          desktop the side panel spans the right column's first rows. */}
      <div className="grid gap-6 xl:grid-cols-3">
          <Card className="p-5 sm:p-6 xl:col-span-2">
            <DetailsEditor
              taskId={task.id}
              task={{ title: task.title, description: task.description, priority: task.priority, dueDate: task.dueDate }}
              canEdit={canEdit}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs font-medium text-muted">{key}</span>
                <StatusBadge status={task.status} />
                <span className="inline-flex items-center gap-1 text-xs text-muted">
                  {/* PriorityIcon already announces "High priority" to screen readers. */}
                  <PriorityIcon priority={task.priority} /> <span aria-hidden>{PRIORITY_LABEL[task.priority]}</span>
                </span>
              </div>
              <h1 className="mt-3 text-2xl font-semibold tracking-tight text-fg">{task.title}</h1>
              {task.description ? (
                <p className="mt-3 whitespace-pre-line break-words text-sm leading-relaxed text-fg/90">{task.description}</p>
              ) : (
                <p className="mt-3 text-sm text-subtle">No description.</p>
              )}
            </DetailsEditor>
          </Card>

          {/* Right after the task, so on phones the checklist comes before the
              side panel (desktop: the side panel is pinned to the right column). */}
          <Card className="xl:col-span-2">
            <CardHeader title="Checklist" />
            <div className="p-5 sm:p-6">
              <Checklist taskId={task.id} items={checklistItems} canEdit={canEditList} canTick={canTick} />
            </div>
          </Card>

        <aside className="space-y-6 xl:col-start-3 xl:row-span-2 xl:row-start-1" aria-label="Task details">
          <Card>
            <CardHeader title="Progress" />
            <div className="p-5">
              {progress.steps.length > 0 || progress.options ? (
                <StatusControl taskId={task.id} status={task.status} steps={progress.steps} options={progress.options} note={progress.note} />
              ) : (
                <div className="space-y-2">
                  <StatusBadge status={task.status} />
                  <p className="text-xs text-muted">{progress.note}</p>
                </div>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Labels" />
            <div className="p-5">
              <TaskLabels
                taskId={task.id}
                labels={labels}
                allLabels={allLabels.map((l) => ({ id: l.id, name: l.name, color: l.color }))}
                canEdit={canEditList}
                canManage={canManageLabels(actor)}
              />
            </div>
          </Card>

          <Card>
            <CardHeader title="Details" />
            <dl className="divide-y divide-line px-5">
              <Row icon={UserRound} label="Assignee">
                <Person id={task.assigneeId} name={task.assigneeName} />
              </Row>
              {(canAssignAny || canClaim) && (
                // A <dl> may only hold dt/dd groups: the control is the "dd" of a hidden label.
                <div className="py-3">
                  <dt className="sr-only">Change assignee</dt>
                  <dd>
                  <AssigneeControl
                    taskId={task.id}
                    assigneeId={task.assigneeId}
                    members={memberOptions}
                    canAssignAny={canAssignAny}
                    canClaim={canClaim}
                  />
                  </dd>
                </div>
              )}
              <Row icon={CalendarClock} label="Due">
                {task.dueDate ? <DueText due={task.dueDate} today={today} open={isOpen(task.status)} /> : <span className="text-subtle">No due date</span>}
              </Row>
              <Row icon={FolderKanban} label="Project">
                <Link href={`/projects/${task.projectId}`} className="hover:underline">{task.projectName}</Link>
              </Row>
              <Row icon={UserRound} label="Reporter">
                <Person id={task.reporterId} name={task.reporterName} />
              </Row>
              <Row icon={CalendarPlus} label="Created">{fmtDate(task.createdAt)}</Row>
              {task.completedAt && <Row icon={CalendarCheck} label="Completed">{fmtDate(task.completedAt)}</Row>}
            </dl>
            {canDeleteTask(actor) && (
              <div className="border-t border-line p-3">
                <DeleteTask taskId={task.id} projectId={task.projectId} label={key} />
              </div>
            )}
          </Card>
        </aside>

          <Card className="xl:col-span-2">
            <CardHeader
              title="Attachments"
              description={`${attachments.length} ${attachments.length === 1 ? "file" : "files"}`}
            />
            <div className="p-5 sm:p-6">
              <Attachments taskId={task.id} items={attachmentItems} canUpload={canAttach(actor, ref)} />
            </div>
          </Card>

          <Card className="xl:col-span-2">
            <CardHeader title="Comments" description={`${comments.length} ${comments.length === 1 ? "comment" : "comments"}`} />
            <div className="p-5 sm:p-6">
              <Comments
                taskId={task.id}
                comments={commentViews}
                names={Object.fromEntries(mentionNames)}
                mentionable={activeMembers.filter((m) => m.userId !== user.id)}
              />
            </div>
          </Card>

          <Card className="xl:col-span-2">
            <CardHeader title="Activity" description="Everything that changed on this task, oldest first." />
            <div className="p-5 sm:p-6">
              <ActivityTimeline scope={{ kind: "task", taskId: task.id }} initial={activity} />
            </div>
          </Card>
      </div>
    </div>
  );
}

export default function TaskPage(props: PageProps<"/tasks/[taskId]">) {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-4 w-32" />
          <div className="grid gap-6 xl:grid-cols-3">
            <Skeleton className="h-96 rounded-xl xl:col-span-2" />
            <Skeleton className="h-96 rounded-xl" />
          </div>
        </div>
      }
    >
      <TaskView params={props.params} />
    </Suspense>
  );
}
