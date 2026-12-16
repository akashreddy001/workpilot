"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { SearchResults } from "@/lib/search/queries";

import { Modal } from "./modal";
import type { NavTab } from "./nav";

type Item = { text: string; hint: string; run: () => void };
const WAIT_MS = 150;

/** Search or jump to: actions, tasks and projects, all from the keyboard. */
export function SearchDialog({ tabs, newTask, onClosed }: { tabs: NavTab[]; /** Only for people who may create tasks. */ newTask?: () => void; onClosed: () => void }) {
  return (
    <Modal label="Search" className="wp-pal" onClosed={onClosed}>
      <Palette tabs={tabs} newTask={newTask} leave={onClosed} />
    </Modal>
  );
}

function Palette({ tabs, newTask, leave }: { tabs: NavTab[]; newTask?: () => void; leave: () => void }) {
  const router = useRouter();
  const list = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [found, setFound] = useState<(SearchResults & { q: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const term = q.trim().toLowerCase();

  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/tasks/search?q=${encodeURIComponent(term)}`, { cache: "no-store", signal: stop.signal });
        if (!res.ok) throw new Error(String(res.status));
        setFound({ ...((await res.json()) as SearchResults), q: term });
        setFailed(false);
      } catch {
        if (!stop.signal.aborted) setFailed(true);
      }
    }, term ? WAIT_MS : 0);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [term]);

  const has = (s: string) => !term || s.toLowerCase().includes(term);
  const go = (href: string) => () => router.push(href);
  const sections: [string, Item[]][] = [
    ["Actions", [
      ...(newTask ? [{ text: "New task", hint: "N", run: newTask }] : []),
      ...tabs.map((t) => ({ text: `Go to ${t.label}`, hint: "", run: go(t.href) })),
    ].filter((i) => has(i.text))],
    // Until the answer for this text arrives, only what still matches of the last one.
    ["Tasks", (found?.tasks ?? []).filter((t) => found?.q === term || has(t.title) || has(t.key)).map((t) => ({ text: t.title, hint: t.key, run: go(`/tasks/${t.id}`) }))],
    ["Projects", (found?.projects ?? []).filter((p) => found?.q === term || has(p.name)).map((p) => ({ text: p.name, hint: "Project", run: go(`/projects/${p.id}`) }))],
  ];
  const items = sections.flatMap(([, list]) => list);
  const current = Math.min(at, Math.max(0, items.length - 1));

  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    leave();
    item.run();
  };

  let n = 0;
  return (
    <>
      <input
        data-autofocus
        role="combobox"
        aria-label="Search or jump to"
        aria-expanded
        aria-controls="search-results"
        aria-activedescendant={items.length ? `search-${current}` : undefined}
        aria-autocomplete="list"
        placeholder="Search or jump to"
        autoComplete="off"
        maxLength={100}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setAt(Math.max(0, Math.min(items.length - 1, current + (e.key === "ArrowDown" ? 1 : -1))));
          } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            choose(items[current]);
          }
        }}
      />
      <div ref={list} id="search-results" role="listbox" aria-label="Results" className="wp-plist">
        {sections.map(([name, list]) => list.length > 0 && (
          <div key={name} role="group" aria-label={name}>
            <p aria-hidden>{name}</p>
            {list.map((item) => {
              const i = n++;
              return (
                <div key={`${item.text}-${item.hint}-${i}`} id={`search-${i}`} role="option" aria-selected={i === current} onClick={() => choose(item)}>
                  <span>{item.text}</span>
                  <small>{item.hint}</small>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p role="status" className={items.length ? "sr-only" : "wp-pnone"}>
        {failed ? "Couldn’t search. Check your connection." : found?.q === term ? (items.length ? `${items.length} results` : "No matches") : ""}
      </p>
    </>
  );
}
