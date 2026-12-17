"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";

import { createTaskAction } from "@/app/(app)/tasks/actions";
import { DueList, PRIORITIES, PeopleList, first, matchPeople, showDay, type Priority } from "@/app/(app)/tasks/[taskId]/panel-controls";
import { Avatar } from "@/components/ui/display";
import { PopItem, Popover } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import type { AssigneeOption } from "@/lib/projects/queries";
import type { CreateOptions } from "@/lib/tasks/create-options";

import { Modal, useCloseModal } from "./modal";
import { useAct } from "./toast";

export type ProjectRef = { id: string; name: string };

// What the dialog offers, loaded before it's first opened so it opens ready.
// Every opening loads it again; the server checks the choice in any case.
let loaded: CreateOptions | null = null;

export async function loadCreateOptions(): Promise<CreateOptions> {
  const r = await fetch("/tasks/options", { cache: "no-store" });
  if (!r.ok || !r.headers.get("content-type")?.includes("application/json")) throw new Error(`options: ${r.status}`);
  loaded = (await r.json()) as CreateOptions;
  return loaded;
}

const AT = /(^|\s)@([\p{L}\p{N}]*)$/u;
/** Due dates are calendar dates; "today" is the UTC date, as everywhere else. */
const utcToday = () => new Date().toISOString().slice(0, 10);

/** Create a task from anywhere: a title, then what matters as chips. */
export function QuickCreate({ me, project, projectId, onClosed }: {
  me: string;
  /** Start in this project. */
  project: ProjectRef | null;
  /** The project on screen, if any. */
  projectId: string | null;
  onClosed: () => void;
}) {
  return (
    <Modal label="New task" onClosed={onClosed}>
      <CreateForm me={me} project={project} projectId={projectId} />
    </Modal>
  );
}

function CreateForm({ me, project, projectId }: { me: string; project: ProjectRef | null; projectId: string | null }) {
  const close = useCloseModal();
  const act = useAct();
  const title = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState<CreateOptions | "failed" | null>(() => (loaded?.me === me ? loaded : null));
  const [chosen, setChosen] = useState<ProjectRef | null>(project);
  const [assignee, setAssignee] = useState<AssigneeOption | null>(null);
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<Priority>("medium");
  const [details, setDetails] = useState(false);
  const [at, setAt] = useState<{ q: string; index: number } | null>(null);
  const [pending, start] = useTransition();
  const busy = useRef(false); // two quick clicks create one task
  const today = utcToday();

  useEffect(() => {
    let on = true;
    loadCreateOptions()
      .then((o) => on && setOptions(o))
      .catch(() => on && setOptions((had) => had ?? "failed"));
    return () => {
      on = false;
    };
  }, []);

  const ready = options !== null && options !== "failed" ? options : null;
  const into = chosen ?? ready?.projects.find((p) => p.id === projectId) ?? ready?.projects[0] ?? null;
  const matches = at && ready ? matchPeople(ready.people, at.q).slice(0, 5) : [];
  const listed = matches.length > 0;

  function readAt() {
    const el = title.current;
    const m = el?.value.slice(0, el.selectionStart ?? 0).match(AT);
    setAt(m ? { q: m[2], index: 0 } : null);
  }
  function assign(p: AssigneeOption) {
    const el = title.current!;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret).replace(AT, "");
    el.value = before + el.value.slice(caret);
    el.setSelectionRange(before.length, before.length);
    el.focus();
    setAssignee(p);
    setAt(null);
  }
  function onTitleKey(e: KeyboardEvent<HTMLInputElement>) {
    if (!listed || !at) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAt({ ...at, index: (at.index + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length });
    } else if ((e.key === "Enter" && !e.nativeEvent.isComposing) || e.key === "Tab") {
      e.preventDefault();
      assign(matches[at.index]);
    } else if (e.key === "Escape") {
      e.preventDefault(); // only the list, not the dialog
      setAt(null);
    }
  }

  function create(form: HTMLFormElement) {
    const el = title.current!;
    if (!el.value.trim()) return el.focus();
    if (!into || busy.current) return;
    busy.current = true;
    const fd = new FormData(form);
    const another = fd.get("another") === "on";
    for (const [k, v] of Object.entries({ projectId: into.id, assigneeId: assignee?.userId ?? "", dueDate: due, priority })) fd.set(k, v);
    start(async () => {
      const r = await act(() => createTaskAction(undefined, fd), assignee ? `Created for ${first(assignee.name)}` : "Created");
      // Once created, only "Create another" may send again.
      if (!r?.ok || another) busy.current = false;
      if (!r?.ok) return;
      if (!another) return close();
      form.reset();
      (form.elements.namedItem("another") as HTMLInputElement).checked = true;
      setAssignee(null);
      el.focus();
    });
  }

  if (ready && ready.projects.length === 0 && !project) {
    return (
      <div className="wp-cempty">
        <p><b>Tasks live in projects</b>Create a project first, then add its tasks.</p>
        <Link href="/projects/new" className="wp-cgo" data-autofocus>New project</Link>
      </div>
    );
  }
  return (
    <form
      className="wp-create"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        create(e.currentTarget);
      }}
    >
      <input
        ref={title}
        data-autofocus
        name="title"
        className="wp-ctitle"
        maxLength={200}
        autoComplete="off"
        aria-label="Task title"
        placeholder="New task. Type @ to assign"
        role="combobox"
        aria-expanded={listed}
        aria-controls="create-people"
        aria-autocomplete="list"
        aria-activedescendant={listed ? `create-person-${at!.index}` : undefined}
        onChange={readAt}
        onKeyDown={onTitleKey}
        onBlur={() => setAt(null)}
      />
      <div id="create-people" role="listbox" aria-label="Assign to" className="wp-cat" hidden={!listed}>
        {matches.map((p, i) => (
          <div
            key={p.userId}
            id={`create-person-${i}`}
            role="option"
            aria-selected={i === at!.index}
            className="wp-it"
            onPointerDown={(e) => {
              e.preventDefault(); // keep the cursor in the title
              assign(p);
            }}
          >
            <Avatar name={p.name} seed={p.userId} size="sm" />
            <span className="min-w-0 truncate">{p.name}{p.userId === ready?.me ? " (you)" : ""}</span>
            <small>{p.open} open</small>
          </div>
        ))}
      </div>

      <div className="wp-chips">
        <Popover name="Project" field="Project" disabled={!ready} triggerClassName="wp-chip" trigger={<span className="truncate">{into?.name ?? (options === "failed" ? "Not available" : "Loading…")}</span>}>
          {(shut) => (
            <div className="max-h-72 overflow-y-auto">
              <p className="wp-ttl">Project</p>
              {ready?.projects.map((p) => (
                <PopItem key={p.id} checked={p.id === into?.id} onClick={() => { shut(); setChosen(p); }}>
                  <span className="min-w-0 truncate">{p.name}</span>
                </PopItem>
              ))}
            </div>
          )}
        </Popover>
        <Popover
          role="dialog"
          name="Assign to"
          field="Assignee"
          disabled={!ready}
          triggerClassName={cn("wp-chip", assignee && "set")}
          trigger={assignee ? <><Avatar name={assignee.name} seed={assignee.userId} size="sm" className="-ml-1.5 size-[18px]! text-[8px]!" /><span className="truncate">{assignee.name}</span></> : "Assignee"}
        >
          {(shut) => (
            <PeopleList
              people={ready?.people ?? []}
              meId={ready?.me ?? ""}
              current={assignee?.userId ?? null}
              pick={(p) => {
                shut();
                setAssignee(p);
                title.current?.focus();
              }}
            />
          )}
        </Popover>
        <Popover name="Due date" field="Due date" triggerClassName={cn("wp-chip", due && "set")} trigger={due ? showDay(due) : "Due date"}>
          {(shut) => <DueList due={due || null} today={today} set={(to) => { shut(); setDue(to); }} />}
        </Popover>
        <Popover name="Priority" triggerClassName={cn("wp-chip", priority !== "medium" && "set")} trigger={`${PRIORITIES.find(([v]) => v === priority)![1]} priority`}>
          {(shut) => (
            <>
              <p className="wp-ttl">Priority</p>
              {PRIORITIES.map(([v, l]) => <PopItem key={v} checked={v === priority} onClick={() => { shut(); setPriority(v); }}>{l}</PopItem>)}
            </>
          )}
        </Popover>
      </div>

      {details && <textarea name="description" autoFocus aria-label="Description" maxLength={5000} placeholder="Details, links, what done looks like" />}
      {options === "failed" && <p role="alert" className="mt-3 text-sm text-danger">Couldn’t load your projects. Close this and try again.</p>}

      <div className="wp-cfoot">
        <button type="button" className="wp-cmore" aria-expanded={details} onClick={() => setDetails((d) => !d)}>{details ? "Hide details" : "Add details"}</button>
        <label><input type="checkbox" name="another" /> Create another</label>
        <button type="submit" className="wp-cgo" disabled={pending || !into}>{pending ? "Creating…" : "Create"}</button>
      </div>
    </form>
  );
}
