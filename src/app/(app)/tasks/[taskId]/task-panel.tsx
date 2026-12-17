import Link from "next/link";
import { notFound } from "next/navigation";

import { ActivityTimeline } from "@/components/app/activity-timeline";
import { StatusDot } from "@/components/app/status-dot";
import { DueText, PriorityIcon } from "@/components/app/work-items";
import { Avatar } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { listActivity } from "@/lib/activity/queries";
import { listAttachments } from "@/lib/attachments/attachments";
import { canAttach, canDeleteAttachment } from "@/lib/attachments/rules";
import {
  allowedStatuses,
  canAssignTask,
  canDeleteComment,
  canDeleteTask,
  canEditChecklist,
  canManageLabels,
  canReopenTask,
  canReviewTask,
  canTickChecklist,
  canUpdateComment,
  canUpdateTask,
  canViewMembers,
  isAdmin,
} from "@/lib/auth/permissions";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listChecklist } from "@/lib/checklists/data";
import { PRIORITY_LABEL, STATUS_LABEL, isOpen, timeAgo, todayIso } from "@/lib/dashboard/logic";
import { labelsForTasks, listLabels } from "@/lib/labels/data";
import { extractMentionIds } from "@/lib/notifications/mentions";
import { hasUnseenAssignment, namesFor } from "@/lib/notifications/queries";
import { uuid } from "@/lib/people/schemas";
import { listAssignees, listTaskAudience } from "@/lib/projects/queries";
import { getTask, listComments } from "@/lib/tasks/queries";
import { listSubmissions, listTaskReviews } from "@/lib/tasks/reviews";

import { Attachments, type AttachmentItem } from "./attachments";
import { Checklist, type ChecklistItemView } from "./checklist";
import { Composer, Conversation, SendingComments, type CommentView } from "./comments";
import { SeenMark } from "./seen-mark";
import { AssigneePicker, DueMenu, PriorityMenu, StatusMenu, TaskActions } from "./panel-controls";
import { DetailsEditor, TaskMenu } from "./task-controls";
import { TaskLabels } from "./task-labels";

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const REVIEW = {
  submitted: ["bg-[var(--st-prog)]", "submitted it for review"],
  approved: ["bg-[var(--st-done)]", "approved it"],
  rejected: ["bg-danger", "asked for changes"],
  reopened: ["bg-[var(--st-prog)]", "reopened it"],
} as const;

/**
 * Everything about one task: the slide-over and the task's own page show the
 * same panel. What each person can do comes from the permission rules; the
 * server actions and the database check them again.
 */
export async function TaskPanel({ params, inSheet = false }: { params: Promise<{ taskId: string }>; inSheet?: boolean }) {
  const { taskId } = await params;
  const { user, actor, workspace } = await requireActiveWorkspace();
  const data = uuid.safeParse(taskId).success
    ? await withRls(user, async (tx) => {
        const task = await getTask(tx, workspace.id, taskId);
        if (!task) return null;
        const mayAssign = canAssignTask(actor, task);
        const [comments, attachments, activity, checklist, taskLabels, allLabels, reviews, submissions, audience, people, unseen] = await Promise.all([
          listComments(tx, workspace.id, taskId),
          listAttachments(tx, workspace.id, taskId),
          listActivity(tx, workspace.id, { kind: "task", taskId }),
          listChecklist(tx, workspace.id, taskId),
          labelsForTasks(tx, workspace.id, [taskId]),
          listLabels(tx, workspace.id),
          listTaskReviews(tx, workspace.id, taskId),
          listSubmissions(tx, taskId),
          listTaskAudience(tx, taskId),
          mayAssign ? listAssignees(tx, workspace.id, task.projectId, isAdmin(actor)) : Promise.resolve([]),
          hasUnseenAssignment(tx, user.id, taskId),
        ]);
        // Names for everyone mentioned, including people who have since left.
        const names = await namesFor(tx, [...new Set(comments.flatMap((c) => extractMentionIds(c.body)))]);
        return { task, mayAssign, comments, attachments, activity, checklist, labels: taskLabels.get(taskId) ?? [], allLabels, reviews, submissions, audience, people, unseen, names: Object.fromEntries(names) };
      })
    : null;
  if (!data) {
    if (!inSheet) notFound();
    return (
      <div className="px-6 py-16 text-center">
        <h1 className="text-lg font-semibold text-fg">This task isn’t available</h1>
        <p className="mt-1 text-sm text-muted">It may have been deleted, or you no longer have access to it.</p>
      </div>
    );
  }

  const { task, mayAssign, comments, attachments, activity, checklist, labels, allLabels, reviews, submissions, audience, people, unseen, names } = data;
  const today = todayIso();
  const open = isOpen(task.status);
  const finished = task.status === "done"; // approved work is locked (0018)
  const ref = { assigneeId: task.assigneeId, reporterId: task.reporterId };
  const mine = task.assigneeId === user.id;
  const canEdit = canUpdateTask(actor, ref);
  const canShape = canEditChecklist(actor, ref);
  const mayReview = canReviewTask(actor, { ...ref, status: task.status, departmentReviewer: task.departmentReviewer });
  const mayReopen = canReopenTask(actor, { status: task.status });
  const options = allowedStatuses(actor, ref, task.status);
  const step = task.status === "todo" ? "in_progress" : task.status === "in_progress" ? "in_review" : null;
  const next = mine && step && options.includes(step) ? step : null;
  const key = `${task.projectKey}-${task.number}`;
  const latest = reviews[0];
  const sentBack = latest?.decision === "rejected" && (task.status === "todo" || task.status === "in_progress") ? latest : null;
  const mentionable = audience.filter((m) => m.userId !== user.id);

  const why = finished
    ? "Approved and locked. You can still comment."
    : task.status === "in_review"
      ? mine
        ? "Awaiting review. It’s locked until another reviewer responds. You can still comment."
        : task.assigneeId
          ? "Waiting for a reviewer."
          : "Assign the task before it can be reviewed."
      : task.status === "cancelled"
        ? "Cancelled."
        : isAdmin(actor) || mayAssign
          ? null
          : "Only the assignee or an owner or admin can change this task.";

  const history = [
    ...reviews.map((r) => ({ id: r.id, kind: r.decision, who: r.reviewerId, name: r.reviewerName, at: r.createdAt, note: r.note, back: r.decision === "rejected" ? (r.returnTo ?? "in_progress") : null })),
    ...submissions.map((s) => ({ id: `s${s.id}`, kind: "submitted" as const, who: s.actorId, name: s.name, at: s.createdAt, note: null, back: null })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  const checklistItems: ChecklistItemView[] = checklist.map((c) => ({
    id: c.id,
    body: c.body,
    isDone: c.isDone,
    completedAt: c.completedAt?.toISOString() ?? null,
    completedByName: c.completedByName,
  }));
  const files: AttachmentItem[] = attachments.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
    uploaderName: a.uploaderName,
    uploadedAt: a.uploadedAt.toISOString(),
    canDelete: canDeleteAttachment(actor, a, task) && !finished,
  }));
  const mayAttach = canAttach(actor, { ...ref, status: task.status }) && !finished;
  const commentViews: CommentView[] = comments.map((c) => ({
    id: c.id,
    body: c.body,
    authorId: c.authorId,
    authorName: c.authorName,
    createdAt: c.createdAt.toISOString(),
    edited: c.updatedAt.getTime() - c.createdAt.getTime() > 1000,
    canEdit: canUpdateComment(actor, c) && !finished,
    canDelete: canDeleteComment(actor, c) && !finished,
  }));

  const person = task.assigneeId ? { id: task.assigneeId, name: task.assigneeName ?? "Former member" } : null;
  const dueText = task.dueDate ? <DueText due={task.dueDate} today={today} open={open} className="text-sm" /> : "None";
  const priority = (
    <>
      <PriorityIcon priority={task.priority} /> <span aria-hidden>{PRIORITY_LABEL[task.priority]}</span>
    </>
  );

  return (
    <SendingComments>
    <div className="wp-panel">
      {unseen && <SeenMark taskId={task.id} />}
      <div className="wp-head">
        <p className="wp-crumb">
          <Link href={`/projects/${task.projectId}`}>{task.projectName}</Link> · {key}
        </p>
        <TaskMenu taskId={task.id} projectId={task.projectId} label={key} canDelete={canDeleteTask(actor)} canReview={mayReview} canReopen={mayReopen} inSheet={inSheet} />
      </div>

      <div className="wp-body">
        <DetailsEditor
          taskId={task.id}
          task={{ title: task.title, description: task.description, priority: task.priority, dueDate: task.dueDate }}
          canEdit={canEdit}
        >
          <h1>{task.title}</h1>
          {sentBack && (
            <p className="wp-back" role="note">
              <b>{sentBack.reviewerName ?? "A reviewer"} asked for changes:</b> {sentBack.note}
            </p>
          )}
          {task.description && <p className="wp-desc">{task.description}</p>}
        </DetailsEditor>

        <section aria-label="Task details" className="wp-props">
          <dl>
            <div>
              <dt>Status</dt>
              <dd>
                {options.length > 0 ? (
                  <StatusMenu taskId={task.id} status={task.status} options={options} />
                ) : (
                  <span className="wp-pv"><StatusDot status={task.status} /> {STATUS_LABEL[task.status]}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>Assignee</dt>
              <dd>
                {mayAssign ? (
                  <AssigneePicker taskId={task.id} assignee={person} people={people} meId={user.id} profileLink={canViewMembers(actor)} />
                ) : person ? (
                  <PersonValue {...person} link={canViewMembers(actor) || mine} />
                ) : (
                  <span className="wp-pv">Unassigned</span>
                )}
              </dd>
            </div>
            <div>
              <dt>Due</dt>
              <dd>{canEdit ? <DueMenu taskId={task.id} due={task.dueDate} today={today}>{dueText}</DueMenu> : <span className="wp-pv">{dueText}</span>}</dd>
            </div>
            <div>
              <dt>Priority</dt>
              <dd>{canEdit ? <PriorityMenu taskId={task.id} priority={task.priority}>{priority}</PriorityMenu> : <span className="wp-pv">{priority}</span>}</dd>
            </div>
            {(labels.length > 0 || canShape) && (
              <div>
                <dt>Labels</dt>
                <dd>
                  <TaskLabels
                    taskId={task.id}
                    labels={labels}
                    allLabels={allLabels.map((l) => ({ id: l.id, name: l.name, color: l.color }))}
                    canEdit={canShape}
                    canManage={canManageLabels(actor)}
                  />
                </dd>
              </div>
            )}
          </dl>
        </section>

        {(checklist.length > 0 || canShape) && (
          <Checklist taskId={task.id} items={checklistItems} canEdit={canShape && !finished} canTick={canTickChecklist(actor, { ...ref, status: task.status }) && !finished} />
        )}

        {(files.length > 0 || mayAttach) && (
          <section aria-label="Files" className="wp-sec">
            <h2 className="wp-sub">Files</h2>
            <Attachments taskId={task.id} items={files} canUpload={mayAttach} />
          </section>
        )}

        {history.length > 0 && (
          <section aria-label="Review history" className="wp-sec">
            <h2 className="wp-sub">Review history</h2>
            <ol className="wp-rvh">
              {history.map((h) => (
                <li key={h.id}>
                  <i className={REVIEW[h.kind][0]} aria-hidden />
                  <span>
                    {h.who === user.id ? "You" : (h.name ?? "A former member")} {REVIEW[h.kind][1]}
                    {h.back && `, back to ${STATUS_LABEL[h.back]}`}
                    {h.note && <q>{h.note}</q>}
                  </span>
                  <time dateTime={h.at.toISOString()} title={h.at.toUTCString()}>{timeAgo(h.at)}</time>
                </li>
              ))}
            </ol>
          </section>
        )}

        <Conversation comments={commentViews} meId={user.id} names={names} mentionable={mentionable} />

        <details className="wp-sec wp-activity">
          <summary className="wp-sub">Activity</summary>
          <p className="mb-4 text-[13px] text-muted">
            Created by{" "}
            {task.reporterId && canViewMembers(actor) ? (
              <Link href={`/people/${task.reporterId}`} className="hover:underline">{task.reporterName}</Link>
            ) : (
              (task.reporterName ?? "a former member")
            )}{" "}
            on {day(task.createdAt)}
            {task.completedAt && ` · Completed ${day(task.completedAt)}`}
          </p>
          <ActivityTimeline scope={{ kind: "task", taskId: task.id }} initial={activity} />
        </details>
      </div>

      <section className="wp-foot" aria-label="Task actions">
        <TaskActions
          taskId={task.id}
          title={task.title}
          status={task.status}
          next={next}
          openItems={checklist.filter((c) => !c.isDone).length}
          canReview={mayReview}
          canReopen={mayReopen}
          assigneeName={task.assigneeName}
          why={why}
        />
        <Composer taskId={task.id} names={names} mentionable={mentionable} />
      </section>
    </div>
    </SendingComments>
  );
}

// Profiles open only for people who may see them (employees have no directory).
function PersonValue({ id, name, link }: { id: string; name: string; link: boolean }) {
  const inner = (
    <>
      <Avatar name={name} seed={id} size="sm" /> <span className="truncate">{name}</span>
    </>
  );
  return link ? <Link href={`/people/${id}`} className="wp-pv hover:underline">{inner}</Link> : <span className="wp-pv">{inner}</span>;
}
