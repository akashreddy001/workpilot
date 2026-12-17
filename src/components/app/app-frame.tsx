"use client";

import {
  BarChart3,
  FolderKanban,
  History,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { signOut } from "@/app/(auth)/actions";
import { Avatar } from "@/components/ui/display";
import { Menu, MenuLabel, MenuSeparator, menuItemClass } from "@/components/ui/menu";
import { cn } from "@/lib/cn";

import { Launcher, NewTaskButton, SearchButton } from "./launcher";
import type { NavIcon, NavItem, NavTab } from "./nav";
import { ToastHost, ToastProvider } from "./toast";
import { NavTabs } from "./nav-tabs";
import { useUnreadCount } from "./use-unread-count";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  projects: FolderKanban,
  tasks: ListChecks,
  people: Users,
  settings: Settings,
  activity: History,
  reports: BarChart3,
  admin: ShieldCheck,
};

export type FrameProps = {
  workspace: { name: string; roleLabel: string };
  user: { id: string; name: string; email: string };
  tabs: NavTab[];
  /** Pages outside the tabs, for the account menu. */
  nav: { workspace: NavItem[]; platform: NavItem[] };
  unread: number;
  /** May add tasks to at least one project. */
  canCreate: boolean;
  /** A task opened over the page. */
  panel: ReactNode;
  children: ReactNode;
};

function Logo() {
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="inline-flex size-7 items-center justify-center rounded-lg bg-accent-solid text-sm font-bold text-accent-fg shadow-sm">
        W
      </span>
      <span className="text-[15px] font-semibold tracking-tight text-fg">WorkPilot</span>
    </span>
  );
}

/**
 * The app layout: a top bar with the main tabs and the account menu. On
 * phones the tabs float at the bottom. Pages outside the tabs are in the menu.
 */
export function AppFrame({ workspace, user, tabs, nav, unread, canCreate, panel, children }: FrameProps) {
  const liveUnread = useUnreadCount(unread);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <ToastProvider>
    <Launcher me={user.id} tabs={tabs} canCreate={canCreate}>
    <div className="min-h-dvh bg-bg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:shadow-md"
      >
        Skip to content
      </a>

      <header className={cn("wp-top", scrolled && "scrolled")}>
        <Link href="/dashboard" className="flex min-h-11 items-center justify-self-start">
          <Logo />
          <span className="sr-only">, go to Today</span>
        </Link>
        <NavTabs tabs={tabs} unread={liveUnread} placement="top" />
        <div className="flex items-center gap-2 justify-self-end">
          <SearchButton />
          <NewTaskButton className="wp-newb" />
          <Menu
            align="end"
            trigger={
              <span className="flex h-11 items-center gap-2 rounded-full pl-3 pr-1 text-[13px] font-medium text-fg hover:bg-surface-hover">
                <span className="hidden max-w-40 truncate lg:inline">{user.name}</span>
                <span className="hidden font-normal text-muted lg:inline">{workspace.roleLabel}</span>
                <span className="sr-only">, account menu</span>
                <Avatar name={user.name} seed={user.id} />
              </span>
            }
          >
            <MenuLabel>
              <span className="block font-medium text-fg">{workspace.name} · {workspace.roleLabel}</span>
              <span className="wrap-anywhere">{user.email}</span>
            </MenuLabel>
            <MenuSeparator />
            {[...nav.workspace, ...nav.platform].map((item) => {
              const Icon = ICONS[item.icon];
              return (
                <Link key={item.href} href={item.href} role="menuitem" className={menuItemClass}>
                  <Icon aria-hidden />
                  {item.label}
                </Link>
              );
            })}
            <MenuSeparator />
            <Link href="/account" role="menuitem" className={menuItemClass}>
              <UserRound aria-hidden />
              Your account
            </Link>
            <form action={signOut}>
              <button type="submit" role="menuitem" className={menuItemClass}>
                <LogOut aria-hidden />
                Sign out
              </button>
            </form>
          </Menu>
        </div>
      </header>

      {/* tabIndex -1: the skip link can move focus here (not a tab stop itself). */}
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <div className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 sm:px-6 md:pb-12 lg:px-8">{children}</div>
      </main>

      <div className="wp-tabwrap">
        <NavTabs tabs={tabs} unread={liveUnread} placement="bottom" />
        <NewTaskButton plus />
      </div>
      <Suspense fallback={null}>{panel}</Suspense>
      <ToastHost />
    </div>
    </Launcher>
    </ToastProvider>
  );
}
