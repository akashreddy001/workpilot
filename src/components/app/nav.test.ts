import { describe, expect, it } from "vitest";

import { NAV_ITEMS, navFor, type NavItem } from "./nav";

const items: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/projects", label: "Projects", icon: "projects" },
  { href: "/settings", label: "Settings", icon: "settings", minRole: "admin" },
  { href: "/admin", label: "Admin console", icon: "admin", superAdminOnly: true },
];

const hrefs = (list: NavItem[]) => list.map((i) => i.href);

describe("navFor", () => {
  it("employees and managers don't see admin-only items", () => {
    expect(hrefs(navFor("member", false, items).workspace)).toEqual(["/dashboard", "/projects"]);
    expect(hrefs(navFor("manager", false, items).workspace)).toEqual(["/dashboard", "/projects"]);
  });

  it("admins and owners see admin items", () => {
    expect(hrefs(navFor("admin", false, items).workspace)).toContain("/settings");
    expect(hrefs(navFor("owner", false, items).workspace)).toContain("/settings");
  });

  it("platform section only for Super Admins, whatever their workspace role", () => {
    expect(navFor("owner", false, items).platform).toEqual([]);
    expect(hrefs(navFor("member", true, items).platform)).toEqual(["/admin"]);
  });

  it("platform items never leak into the workspace section", () => {
    expect(hrefs(navFor("owner", true, items).workspace)).not.toContain("/admin");
  });

  it("the workspace activity feed is listed for managers, admins and owners only", () => {
    expect(hrefs(navFor("member", false, NAV_ITEMS).workspace)).not.toContain("/activity");
    for (const role of ["manager", "admin", "owner"] as const) {
      expect(hrefs(navFor(role, false, NAV_ITEMS).workspace)).toContain("/activity");
    }
  });

  it("reports are listed for managers, admins and owners only", () => {
    expect(hrefs(navFor("member", false, NAV_ITEMS).workspace)).not.toContain("/reports");
    for (const role of ["manager", "admin", "owner"] as const) {
      expect(hrefs(navFor(role, false, NAV_ITEMS).workspace)).toContain("/reports");
    }
  });
});
