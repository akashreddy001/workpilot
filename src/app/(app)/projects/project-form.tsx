"use client";

import { useActionState, useState } from "react";

import { Button, ButtonLink } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { PROJECT_STATUSES, PROJECT_STATUS_LABEL, suggestKey } from "@/lib/projects/schemas";

import type { ProjectFormState } from "./actions";

type Values = {
  name: string;
  key: string;
  description: string;
  status: string;
  ownerId: string;
  startDate: string;
  dueDate: string;
  departmentId: string;
};

export function ProjectForm({
  action: serverAction,
  initial,
  members,
  departments,
  projectId,
  submitLabel,
  cancelHref,
}: {
  action: (prev: ProjectFormState, fd: FormData) => Promise<ProjectFormState>;
  initial: Values;
  members: { userId: string; name: string }[];
  departments: { id: string; name: string }[];
  projectId?: string;
  submitLabel: string;
  cancelHref: string;
}) {
  const [state, action, pending] = useActionState(serverAction, undefined);
  // After an error, show what was submitted (React resets the form otherwise).
  const v: Values = { ...initial, ...(state?.values as Partial<Values> | undefined) };
  const err = state?.fieldErrors ?? {};
  const isNew = !projectId;

  // New projects: suggest a key from the name until the user edits the key.
  const [name, setName] = useState(v.name);
  const [key, setKey] = useState(v.key);
  const [keyTouched, setKeyTouched] = useState(!isNew || Boolean(v.key));

  return (
    <form
      key={JSON.stringify(state?.values ?? {})}
      action={action}
      className="space-y-5"
      noValidate
    >
      {projectId && <input type="hidden" name="projectId" value={projectId} />}
      <ActionMessage state={state?.error ? { error: state.error } : undefined} />

      <div className="grid gap-5 sm:grid-cols-[1fr_10rem]">
        <Field id="name" label="Project name" error={err.name}>
          <Input
            id="name"
            name="name"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!keyTouched) setKey(suggestKey(e.target.value));
            }}
            maxLength={120}
            placeholder="Website relaunch"
            invalid={err.name}
            autoFocus={isNew}
          />
        </Field>
        <Field id="key" label="Key" hint="Prefix for task IDs" error={err.key}>
          <Input
            id="key"
            name="key"
            value={key}
            onChange={(e) => {
              setKeyTouched(true);
              setKey(e.target.value.toUpperCase());
            }}
            maxLength={10}
            placeholder="WEB"
            className="font-mono uppercase"
            invalid={err.key}
            hasHint
          />
        </Field>
      </div>

      <Field id="description" label="Description" error={err.description}>
        <Textarea
          id="description"
          name="description"
          defaultValue={v.description}
          maxLength={2000}
          rows={4}
          placeholder="What is this project about?"
          invalid={err.description}
        />
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="status" label="Status" error={err.status}>
          <Select id="status" name="status" defaultValue={v.status} invalid={err.status}>
            {PROJECT_STATUSES.map((s) => (
              <option key={s} value={s}>{PROJECT_STATUS_LABEL[s]}</option>
            ))}
          </Select>
        </Field>
        <Field id="ownerId" label="Owner" error={err.ownerId}>
          <Select id="ownerId" name="ownerId" defaultValue={v.ownerId} invalid={err.ownerId}>
            <option value="">No owner</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>{m.name}</option>
            ))}
          </Select>
        </Field>
        <Field
          id="departmentId"
          label="Department"
          hint="Its manager sees this project and its tasks. Without one, only owners, admins and the people assigned to its tasks see it."
          error={err.departmentId}
          className="sm:col-span-2"
        >
          <Select id="departmentId" name="departmentId" defaultValue={v.departmentId} invalid={err.departmentId} hasHint>
            <option value="">No department</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        </Field>
        <Field id="startDate" label="Start date" error={err.startDate}>
          <Input id="startDate" name="startDate" type="date" defaultValue={v.startDate} invalid={err.startDate} />
        </Field>
        <Field id="dueDate" label="Due date" error={err.dueDate}>
          <Input id="dueDate" name="dueDate" type="date" defaultValue={v.dueDate} invalid={err.dueDate} />
        </Field>
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-line pt-5 sm:flex-row sm:justify-end">
        <ButtonLink href={cancelHref} variant="secondary">Cancel</ButtonLink>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
