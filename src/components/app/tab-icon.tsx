import type { NavTab } from "./nav";

const PATHS: Record<NavTab["icon"], React.ReactNode> = {
  today: <><circle cx="12" cy="12" r="8.6" /><path d="m8.4 12.3 2.6 2.6 4.8-5" /></>,
  inbox: <><path d="M3.8 13.4h4.4l1.4 2.4h4.8l1.4-2.4h4.4" /><path d="M6.2 5.2h11.6l2.4 8.2v5.4H3.8v-5.4z" /></>,
  projects: <><rect x="4" y="4" width="6.6" height="6.6" rx="1.8" /><rect x="13.4" y="4" width="6.6" height="6.6" rx="1.8" /><rect x="4" y="13.4" width="6.6" height="6.6" rx="1.8" /><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.8" /></>,
  team: <><circle cx="9" cy="8.5" r="3.3" /><path d="M3 19.5c.8-3.4 3.2-5.2 6-5.2s5.2 1.8 6 5.2" /><circle cx="17" cy="9.3" r="2.5" /><path d="M17.4 14.4c2 .3 3.3 1.9 3.7 4.3" /></>,
};

export function TabIcon({ name }: { name: NavTab["icon"] }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}
