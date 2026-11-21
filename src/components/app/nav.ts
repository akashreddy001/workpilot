import { hasRole, type Role } from "@/lib/auth/permissions";

// Icon names are strings so the list can cross the server -> client boundary.
export type NavIcon =
  | "dashboard"
  | "projects"
  | "tasks"
  | "people"
  | "settings"
  | "activity"
  | "week"
  | "reports"
  | "admin";

export type NavItem = {
  href: string;
  label: string;
  icon: NavIcon;
  /** Lowest workspace role that sees this item. */
  minRole?: Role;
  /** Platform operators only (platform_admins). */
  superAdminOnly?: boolean;
};

/**
 * Every page in the app. Each Phase 2 stage adds its entry here when the page
 * exists, so the navigation never links to something that isn't built.
 */
export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/my-week", label: "My week", icon: "week" },
  { href: "/tasks", label: "Tasks", icon: "tasks" },
  { href: "/projects", label: "Projects", icon: "projects" },
  // Employees have no directory (phase 3, D5): only the names their work needs.
  { href: "/people", label: "People", icon: "people", minRole: "manager" },
  { href: "/activity", label: "Activity", icon: "activity", minRole: "manager" },
  { href: "/reports", label: "Reports", icon: "reports", minRole: "manager" },
  { href: "/settings", label: "Settings", icon: "settings", minRole: "admin" },
  { href: "/admin", label: "Admin console", icon: "admin", superAdminOnly: true },
];

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  manager: "Manager",
  member: "Employee",
};

/** The navigation a user should see. Hiding items is UX only; every page and action still checks permissions on the server. */
export function navFor(
  role: Role,
  isSuperAdmin: boolean,
  items: NavItem[] = NAV_ITEMS,
): { workspace: NavItem[]; platform: NavItem[] } {
  const actor = { userId: "", role };
  return {
    workspace: items.filter(
      (i) => !i.superAdminOnly && (!i.minRole || hasRole(actor, i.minRole)),
    ),
    platform: isSuperAdmin ? items.filter((i) => i.superAdminOnly) : [],
  };
}
