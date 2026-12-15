import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { Avatar, Skeleton } from "@/components/ui/display";
import { withRls } from "@/db/rls";
import { requireActiveWorkspace } from "@/lib/auth/workspace";
import { listChecklist } from "@/lib/checklists/data";
import { SETUP_DISMISSED_COOKIE, dashboardVariant, firstName, setupSteps, showSetupChecklist, todayIso } from "@/lib/dashboard/logic";
import { countPendingInvites, getSetupProgress } from "@/lib/dashboard/queries";
import { URGENCY_GROUPS, byUrgency, formatDay, urgency, type TaskGroup } from "@/lib/dashboard/today";
import {
  getProfile,
  getProgress,
  lastComments,
  listMine,
  listOpenWork,
  listTeamLate,
  listTeamWeek,
  listToReview,
  listUnassigned,
  listWithReviewer,
  type OpenWork,
  type Progress,
} from "@/lib/dashboard/today-queries";
import { listNotifications } from "@/lib/notifications/queries";
import { listAssignees, type AssigneeOption } from "@/lib/projects/queries";

import { FocusCard, QuietCard } from "./focus-card";
import { Glide } from "./glide";
import { Greeting } from "./greeting";
import { ProgressRing } from "./progress-ring";
import { RecentCard } from "./recent";
import { ReviewQueue } from "./review-card";
import { Group } from "./rows";
import { SetupChecklist } from "./setup-checklist";
import { WeekCard } from "./week-card";
import "./today.css";

export const metadata: Metadata = { title: "Today · WorkPilot" };

type Session = Awaited<ReturnType<typeof requireActiveWorkspace>>;

async function Today() {
  // Memoized per request (the app layout resolved it already).
  const session = await requireActiveWorkspace();
  // Due dates are calendar dates; "today" is the UTC date.
  const today = todayIso();
  return dashboardVariant(session.actor.role) === "employee" ? <MyDay session={session} today={today} /> : <TeamDay session={session} today={today} />;
}

/** Employees: what to do now, then the rest by urgency. */
async function MyDay({ session: { user, workspace }, today }: { session: Session; today: string }) {
  const { profile, mine, progress, recent, focus, items } = await withRls(user, async (tx) => {
    const [profile, mine, progress, recent] = await Promise.all([
      getProfile(tx, workspace.id, user.id),
      listMine(tx, workspace.id, user.id),
      getProgress(tx, workspace.id, user.id),
      listNotifications(tx, user.id, workspace.id, { limit: 3 }),
    ]);
    const focus = mine.tasks.filter((t) => t.status !== "in_review").sort(byUrgency(today))[0];
    const items = focus?.status === "in_progress" ? await listChecklist(tx, workspace.id, focus.id) : [];
    return { profile, mine, progress, recent, focus, items };
  });

  const ordered = [...mine.tasks].sort(byUrgency(today));
  const count = (u: number) => ordered.filter((t) => urgency(t, today) === u).length;
  const open = progress.byStatus.todo + progress.byStatus.in_progress;
  const inReview = progress.byStatus.in_review;

  return (
    <Glide>
      <Head
        today={today}
        name={firstName(profile.name, user.email)}
        summary={
          open === 0 ? (
            "You’re all caught up."
          ) : (
            <>
              <b>{open} open</b>
              {count(0) > 0 && ` · ${count(0)} overdue`}
              {count(1) > 0 && ` · ${count(1)} due today`}
              {inReview > 0 && ` · ${inReview} in review`}
            </>
          )
        }
        progress={progress}
        mine
      />
      <div className="td-cols">
        <div className="td-stack">
          {focus ? (
            <FocusCard key={focus.id} task={focus} items={items.map(({ id, body, isDone }) => ({ id, body, isDone }))} today={today} />
          ) : (
            <QuietCard title="You’re all caught up" text="New work assigned to you will appear here." />
          )}
          {URGENCY_GROUPS.map((title, u) => {
            const tasks = ordered.filter((t) => t.id !== focus?.id && urgency(t, today) === u);
            return <Group key={title} title={title} list={{ tasks, total: tasks.length }} me={user.id} today={today} />;
          })}
          {mine.total > mine.tasks.length && (
            <p className="td-footnote">
              Showing your next {mine.tasks.length} of {mine.total}. <Link href="/tasks">See them all</Link>
            </p>
          )}
        </div>
        <aside className="td-rail" aria-label="Overview">
          <WeekCard days={progress.days} today={today} label="Your week" me={user.id} />
          <div className="max-lg:hidden"><RecentCard items={recent} /></div>
        </aside>
      </div>
    </Glide>
  );
}

const NONE: TaskGroup = { tasks: [], total: 0 };

/** Owners, admins and managers: decisions first, then what needs attention. Managers' lists cover their department. */
async function TeamDay({ session: { user, actor, workspace }, today }: { session: Session; today: string }) {
  const manager = actor.role === "manager";
  const d = await withRls(user, async (tx) => {
    const [profile, review, unassigned, late, week, withReviewer, mine, progress, people, invites, setup] = await Promise.all([
      getProfile(tx, workspace.id, user.id),
      listToReview(tx, workspace.id),
      listUnassigned(tx, workspace.id),
      listTeamLate(tx, workspace.id, user.id, today),
      manager ? listTeamWeek(tx, workspace.id, user.id, today) : NONE,
      manager ? listWithReviewer(tx, workspace.id, user.id) : NONE,
      listMine(tx, workspace.id, user.id, 8),
      getProgress(tx, workspace.id, null),
      listOpenWork(tx, workspace.id, user.id, manager),
      manager ? 0 : countPendingInvites(tx, workspace.id),
      manager ? null : getSetupProgress(tx, workspace.id),
    ]);
    // Who each unassigned task can go to. Admins: the same for every project.
    const projectIds = [...new Set(unassigned.tasks.map((t) => t.projectId))];
    const [options, comments] = await Promise.all([
      Promise.all((manager ? projectIds : projectIds.slice(0, 1)).map((id) => listAssignees(tx, workspace.id, id, !manager))),
      lastComments(tx, review.tasks.map((t) => t.id)),
    ]);
    const assign: Record<string, AssigneeOption[]> = Object.fromEntries(projectIds.map((id, i) => [id, options[manager ? i : 0]]));
    return { profile, review, unassigned, late, week, withReviewer, mine, progress, people, invites, setup, assign, comments };
  });
  const dismissed = (await cookies()).get(SETUP_DISMISSED_COOKIE)?.value === workspace.id;
  const bits = [
    manager && d.profile.department,
    d.review.total > 0 && <b>{d.review.total} to review</b>,
    d.unassigned.total > 0 && `${d.unassigned.total} unassigned`,
    d.late.total > 0 && `${d.late.total} past due`,
    manager && d.week.total > 0 && `${d.week.total} due this week`,
  ].filter(Boolean) as ReactNode[];
  const viewer = { me: user.id, today };

  return (
    <Glide>
      <Head
        today={today}
        name={firstName(d.profile.name, user.email)}
        summary={bits.length ? bits.map((b, i) => <span key={i}>{i > 0 && " · "}{b}</span>) : "Nothing needs you right now."}
        progress={d.progress}
      />
      <div className="td-cols">
        <div className="td-stack">
          {d.setup && showSetupChecklist(d.setup, dismissed) && <div className="mb-6"><SetupChecklist steps={setupSteps(d.setup)} /></div>}
          {d.review.total > 0 ? (
            <ReviewQueue queue={d.review} comments={d.comments} {...viewer} />
          ) : (
            <QuietCard title="No reviews waiting" text="Work your team submits for review appears here." />
          )}
          <Group title="Unassigned" list={d.unassigned} more="/tasks?view=unassigned" assign={d.assign} {...viewer} />
          <Group title={manager ? "Past due" : "Past due across the team"} list={d.late} more="/tasks?view=all" who {...viewer} />
          <Group title="This week" list={d.week} more="/tasks?view=all" who {...viewer} />
          <Group title="With a reviewer" list={d.withReviewer} more="/tasks?view=all" who {...viewer} />
          <Group title="Your tasks" list={{ ...d.mine, tasks: [...d.mine.tasks].sort(byUrgency(today)) }} more="/tasks" {...viewer} />
        </div>
        <aside className="td-rail" aria-label="Overview">
          <WeekCard days={d.progress.days} today={today} label="Due this week" me={user.id} />
          <OpenWorkCard people={d.people} invites={d.invites} />
        </aside>
      </div>
    </Glide>
  );
}

function Head({ today, name, summary, progress: { byStatus: s }, mine = false }: { today: string; name: string; summary: ReactNode; progress: Progress; mine?: boolean }) {
  return (
    <div className="td-head">
      <div>
        <p className="td-eyebrow">{formatDay(today, { weekday: "long", month: "long", day: "numeric" })}</p>
        <h1><Greeting name={name} /></h1>
        <p className="td-lead">{summary}</p>
      </div>
      <ProgressRing
        done={s.done}
        inReview={s.in_review}
        inProgress={s.in_progress}
        total={s.todo + s.in_progress + s.in_review + s.done}
        label={mine ? "submitted" : "complete"}
        countReview={mine}
      />
    </div>
  );
}

function OpenWorkCard({ people, invites }: { people: OpenWork[]; invites: number }) {
  if (people.length === 0 && invites === 0) return null;
  const max = Math.max(1, ...people.map((p) => p.open));
  return (
    <section className="td-card" aria-label="Open work by person">
      <h2>Open work by person <Link href="/people" className="td-tbtn ml-auto">Team</Link></h2>
      <ul>
        {people.map((p) => (
          <li key={p.userId}>
            <Link href={`/people/${p.userId}`} className="td-rrow">
              <Avatar name={p.name} seed={p.userId} size="sm" />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="td-n">{p.open}<span className="sr-only"> open</span></span>
              <span className="td-bar" aria-hidden><i style={{ width: `${(p.open / max) * 100}%` }} /></span>
            </Link>
          </li>
        ))}
      </ul>
      {invites > 0 && <Link href="/people/invites" className="td-rrow text-muted">{invites} pending {invites === 1 ? "invitation" : "invitations"}</Link>}
    </section>
  );
}

function TodaySkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading Today">
      <div className="space-y-2.5 pb-6 pt-1">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-9 w-72 max-w-full" />
        <Skeleton className="h-5 w-56" />
      </div>
      <div className="td-cols">
        <div className="space-y-6">
          <Skeleton className="h-52 rounded-3xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
        <Skeleton className="h-32 rounded-2xl" />
      </div>
    </div>
  );
}

export default function TodayPage() {
  return (
    <Suspense fallback={<TodaySkeleton />}>
      <Today />
    </Suspense>
  );
}
