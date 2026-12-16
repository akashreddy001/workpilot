"use client";

import { useId, useMemo, useRef, useState } from "react";

import { Avatar } from "@/components/ui/display";
import { Textarea } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { MAX_MENTIONS, decodeMentions, encodeMentions, extractMentionIds, type Mention } from "@/lib/notifications/mentions";

// The text right before the caret, if it's an "@query" being typed.
const TRIGGER_RE = /(?:^|\s)@([^\s@<>][^@<>\n]{0,29}|)$/u;

/**
 * Comment box with @mentions. People see "@Name"; the form submits the body
 * with <@user-id> tokens (hidden input), which is what the database trigger
 * reads. Only people picked from the list (or already mentioned in the
 * comment being edited) become mentions.
 */
export function MentionTextarea({
  id,
  name,
  defaultBody = "",
  mentionable,
  names,
  invalid,
  compact = false,
  ...props
}: {
  id: string;
  name: string;
  defaultBody?: string;
  mentionable: Mention[];
  names: Record<string, string>;
  invalid?: string;
  /** One growing line; the list opens upwards and Enter sends. */
  compact?: boolean;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const nameMap = useMemo(() => new Map(Object.entries(names)), [names]);
  const [text, setText] = useState(() => decodeMentions(defaultBody, nameMap));
  // People who count as mentions: those already in the body, plus those picked.
  const [known, setKnown] = useState<Mention[]>(() =>
    extractMentionIds(defaultBody).flatMap((userId) => (nameMap.has(userId) ? [{ userId, name: nameMap.get(userId)! }] : [])),
  );
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  const matches = useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    return mentionable.filter((m) => m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || m.name.toLowerCase().startsWith(q)).slice(0, 6);
  }, [query, mentionable]);
  const open = query !== null && matches.length > 0;

  const updateQuery = (value: string, caret: number) => {
    const m = TRIGGER_RE.exec(value.slice(0, caret));
    setQuery(m ? m[1] : null);
    setActive(0);
  };

  const pick = (m: Mention) => {
    const el = ref.current;
    if (!el || query === null) return;
    const caret = el.selectionStart;
    const start = caret - query.length - 1; // position of "@"
    const next = `${text.slice(0, start)}@${m.name} ${text.slice(caret)}`;
    setText(next);
    setKnown((k) => (k.some((x) => x.userId === m.userId) ? k : [...k, m]));
    setQuery(null);
    const pos = start + m.name.length + 2;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const body = encodeMentions(text, known);
  const tooMany = extractMentionIds(body).length > MAX_MENTIONS;

  return (
    <div className="relative min-w-0 flex-1">
      <Textarea
        ref={ref}
        id={id}
        value={text}
        invalid={invalid}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          updateQuery(e.target.value, e.target.selectionStart);
        }}
        onClick={(e) => updateQuery(text, e.currentTarget.selectionStart)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={(e) => {
          if (!open) {
            if (compact && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (text.trim()) e.currentTarget.form?.requestSubmit();
            }
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => (i + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            pick(matches[active]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setQuery(null);
          }
        }}
        {...(compact && { rows: 1, className: "wp-compose-in" })}
        {...props}
      />
      <input type="hidden" name={name} value={body} />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Mention someone"
          className={cn("absolute left-0 z-40 w-64 max-w-full rounded-xl border border-line bg-surface p-1 shadow-lg animate-pop-in", compact ? "bottom-full mb-2" : "mt-1")}
        >
          {matches.map((m, i) => (
            <li
              key={m.userId}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault(); // keep focus in the textarea
                pick(m);
              }}
              onMouseEnter={() => setActive(i)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-fg", i === active && "bg-surface-hover")}
            >
              <Avatar name={m.name} seed={m.userId} size="sm" />
              <span className="truncate">{m.name}</span>
            </li>
          ))}
        </ul>
      )}
      <p className={cn("mt-1 text-xs text-subtle", compact && !tooMany && "sr-only")}>
        {tooMany ? `Only the first ${MAX_MENTIONS} people mentioned will be notified.` : "Type @ to mention someone."}
      </p>
    </div>
  );
}
