"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};
const partOfDay = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

/** Goes by the reader's own clock, which the server doesn't know. */
export function Greeting({ name }: { name: string }) {
  return <>{useSyncExternalStore(never, partOfDay, () => "Hello")}, {name}</>;
}
