"use client";

import { Check } from "lucide-react";
import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { ActionMessage } from "@/components/ui/feedback";

import { acceptInviteAction } from "./actions";

export function AcceptForm({ token, workspaceName }: { token: string; workspaceName: string }) {
  const [state, action, pending] = useActionState(acceptInviteAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="token" value={token} />
      <ActionMessage state={state} />
      <Button type="submit" disabled={pending} className="w-full">
        <Check aria-hidden />
        {pending ? "Joining…" : `Join ${workspaceName}`}
      </Button>
    </form>
  );
}
