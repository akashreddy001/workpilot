"use client";

import {
  BarChart3,
  CalendarDays,
  ChevronsUpDown,
  FolderKanban,
  History,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu as MenuIcon,
  Settings,
  ShieldCheck,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { signOut } from "@/app/(auth)/actions";
import { Avatar, Badge } from "@/components/ui/display";
import { Menu, MenuLabel, MenuSeparator, menuItemClass } from "@/components/ui/menu";
import { cn } from "@/lib/cn";

import type { NavIcon, NavItem } from "./nav";
import { NotificationBell, useUnreadCount } from "./notification-bell";

const ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  projects: FolderKanban,
  tasks: ListChecks,
  people: Users,
  settings: Settings,
  activity: History,
  week: CalendarDays,
  reports: BarChart3,
  admin: ShieldCheck,
};

export type FrameProps = {
  workspace: { name: string; roleLabel: string };
  user: { id: string; name: string; email: string };
  nav: { workspace: NavItem[]; platform: NavItem[] };
  unread: number;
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

function NavLinks({
  items,
  pathname,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  onNavigate?: () => void;
}) {
  return (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150",
                active
                  ? "bg-surface text-fg shadow-sm ring-1 ring-line"
                  : "text-muted hover:bg-surface-hover hover:text-fg",
              )}
            >
              <Icon
                aria-hidden
                className={cn(
                  "size-4 shrink-0 transition-colors",
                  active ? "text-accent" : "text-subtle group-hover:text-fg",
                )}
              />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Sidebar({
  workspace,
  user,
  nav,
  pathname,
  onNavigate,
  unread,
  setUnread,
  inDrawer = false,
}: Omit<FrameProps, "children"> & {
  pathname: string;
  setUnread: (n: number) => void;
  onNavigate?: () => void;
  inDrawer?: boolean;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center justify-between px-4">
        <Link href="/dashboard" onClick={onNavigate}>
          <Logo />
          <span className="sr-only">, dashboard</span>
        </Link>
        {/* In the mobile drawer the bell lives in the top bar instead. */}
        {!inDrawer && <NotificationBell unread={unread} setUnread={setUnread} />}
      </div>

      <div className="px-3">
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5 shadow-sm">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-sm font-semibold text-accent-soft-fg">
            {workspace.name.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-fg">{workspace.name}</p>
            <p className="text-xs text-muted">{workspace.roleLabel}</p>
          </div>
        </div>
      </div>

      <nav aria-label="Main" className="mt-5 flex-1 space-y-6 overflow-y-auto px-3">
        <NavLinks items={nav.workspace} pathname={pathname} onNavigate={onNavigate} />
        {nav.platform.length > 0 && (
          <div>
            <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">
              Platform
            </p>
            <NavLinks items={nav.platform} pathname={pathname} onNavigate={onNavigate} />
          </div>
        )}
      </nav>

      <div className="border-t border-line p-3">
        {/* No separate label: the visible name and email name the button. */}
        <Menu
          align="start"
          side="top"
          className="w-full"
          trigger={
            <span className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-hover">
              <Avatar name={user.name} seed={user.id} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-fg">{user.name}</span>
                <span className="block truncate text-xs text-muted" title={user.email}>{user.email}</span>
              </span>
              <ChevronsUpDown className="size-4 text-subtle" aria-hidden />
            </span>
          }
        >
          <MenuLabel>
            Signed in as <span className="font-medium wrap-anywhere text-fg">{user.email}</span>
          </MenuLabel>
          <MenuSeparator />
          <Link href="/account" role="menuitem" className={menuItemClass} onClick={onNavigate}>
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
    </div>
  );
}

/**
 * Responsive app layout: fixed sidebar from lg (1024px) up; below that a top
 * bar with a slide-out drawer.
 */
export function AppFrame({ workspace, user, nav, unread, children }: FrameProps) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Close the drawer on Escape; lock page scroll while it's open.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawerOpen(false);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [drawerOpen]);

  const [liveUnread, setUnread] = useUnreadCount(unread);
  const sidebarProps = { workspace, user, nav, unread: liveUnread, setUnread, pathname };

  return (
    <div className="min-h-dvh bg-bg">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:shadow-md"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-surface-2/60 backdrop-blur lg:block">
        <Sidebar {...sidebarProps} />
      </aside>

      {/* Mobile / tablet top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-surface/85 px-4 backdrop-blur lg:hidden">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="Open navigation"
          aria-expanded={drawerOpen}
          className="-ml-2 inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-fg"
        >
          <MenuIcon className="size-5" aria-hidden />
        </button>
        <Link href="/dashboard">
          <Logo />
          <span className="sr-only">, dashboard</span>
        </Link>
        <div className="-mr-2 flex items-center gap-1">
          <span className="hidden min-[400px]:contents"><Badge tone="accent">{workspace.roleLabel}</Badge></span>
          <NotificationBell unread={liveUnread} setUnread={setUnread} align="end" />
        </div>
      </header>

      {/* Mobile / tablet drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-[2px] animate-fade-in"
            onClick={() => setDrawerOpen(false)}
            aria-hidden
          />
          <div className="absolute inset-y-0 left-0 w-[min(18rem,85vw)] border-r border-line bg-surface-2 shadow-lg animate-slide-in-left">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Close navigation"
              className="absolute right-3 top-3 inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-fg"
            >
              <X className="size-4" aria-hidden />
            </button>
            <Sidebar {...sidebarProps} inDrawer onNavigate={() => setDrawerOpen(false)} />
          </div>
        </div>
      )}

      {/* tabIndex -1: the skip link can move focus here (not a tab stop itself). */}
      <main id="main" tabIndex={-1} className="lg:pl-64 focus:outline-none">
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {children}
        </div>
      </main>
    </div>
  );
}
