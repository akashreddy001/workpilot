"use client";

import { useEffect, useRef, type ComponentProps } from "react";

/** A row that scrolls sideways on narrow screens, starting where the current choice is in view. */
export function ScrollRow(props: ComponentProps<"nav">) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = ref.current;
    const current = row?.querySelector("[aria-current]");
    if (!row || !current) return;
    const r = row.getBoundingClientRect();
    const c = current.getBoundingClientRect();
    row.scrollLeft += c.left - r.left - (r.width - c.width) / 2;
  });
  return <nav ref={ref} {...props} className="ui-scroll" />;
}
