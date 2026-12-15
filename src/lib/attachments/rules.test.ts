import { describe, expect, it } from "vitest";

import { ATTACHMENT_TYPES } from "@/db/schema";

import { MAX_BYTES, TYPE_BY_EXTENSION, canAttach, canDeleteAttachment, checkFile, cleanFileName, contentTypeFor, formatBytes } from "./rules";

describe("cleanFileName", () => {
  it("drops folders, control and header-breaking characters", () => {
    expect(cleanFileName("C:\\Users\\me\\Report.pdf")).toBe("Report.pdf");
    expect(cleanFileName("../../etc/passwd.txt")).toBe("passwd.txt");
    expect(cleanFileName('a"b<c>d|e*f?g:h\u0007.pdf')).toBe("abcdefgh.pdf");
    expect(cleanFileName("  many   spaces .pdf ")).toBe("many spaces .pdf");
    expect(cleanFileName("...hidden.txt")).toBe("hidden.txt");
    expect(cleanFileName("///")).toBe("");
  });
  it("keeps the extension when shortening long names", () => {
    const out = cleanFileName(`${"x".repeat(400)}.docx`);
    expect(out).toHaveLength(255);
    expect(out.endsWith(".docx")).toBe(true);
  });
});

describe("types and limits", () => {
  it("decides the type from the extension, case-insensitively", () => {
    expect(contentTypeFor("Budget.XLSX")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(contentTypeFor("data.csv")).toBe("text/csv");
    expect(contentTypeFor("logo.svg")).toBeNull();
    expect(contentTypeFor("page.html")).toBeNull();
    expect(contentTypeFor("archive.zip")).toBeNull();
    expect(contentTypeFor("macro.docm")).toBeNull();
    expect(contentTypeFor("noextension")).toBeNull();
  });
  it("matches the database's allowed list exactly", () => {
    expect([...new Set(Object.values(TYPE_BY_EXTENSION))].sort()).toEqual([...ATTACHMENT_TYPES].sort());
  });
  it("checks size", () => {
    expect(checkFile({ name: "a.pdf", size: MAX_BYTES })).toMatchObject({ ok: true, contentType: "application/pdf" });
    expect(checkFile({ name: "a.pdf", size: MAX_BYTES + 1 })).toMatchObject({ ok: false });
    expect(checkFile({ name: "a.pdf", size: 0 })).toMatchObject({ ok: false });
    expect(checkFile({ name: "a.exe", size: 10 })).toMatchObject({ ok: false });
  });
  it("formats sizes", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10 MB");
  });
});

describe("permissions", () => {
  const me = "u1";
  it("only owners, admins and the task's assignee attach (0013)", () => {
    expect(canAttach({ userId: me, role: "member" }, { assigneeId: me, status: "in_progress" })).toBe(true);
    expect(canAttach({ userId: me, role: "member" }, { assigneeId: "someone-else", status: "in_progress" })).toBe(false);
    expect(canAttach({ userId: me, role: "member" }, { assigneeId: null, status: "in_progress" })).toBe(false);
    expect(canAttach({ userId: me, role: "manager" }, { assigneeId: "someone-else", status: "in_progress" })).toBe(false);
    expect(canAttach({ userId: me, role: "admin" }, { assigneeId: "someone-else", status: "in_progress" })).toBe(true);
  });
  it("uploader or admin+ can delete", () => {
    expect(canDeleteAttachment({ userId: me, role: "member" }, { uploadedBy: me }, { status: "in_progress" })).toBe(true);
    expect(canDeleteAttachment({ userId: me, role: "member" }, { uploadedBy: "u2" }, { status: "in_progress" })).toBe(false);
    expect(canDeleteAttachment({ userId: me, role: "manager" }, { uploadedBy: "u2" }, { status: "in_progress" })).toBe(false);
    expect(canDeleteAttachment({ userId: me, role: "admin" }, { uploadedBy: "u2" }, { status: "in_progress" })).toBe(true);
    expect(canDeleteAttachment({ userId: me, role: "admin" }, { uploadedBy: null }, { status: "in_progress" })).toBe(true);
  });
  it("files are locked while the task is in review, except for owners and admins (0024)", () => {
    for (const role of ["member", "manager"] as const) {
      expect(canAttach({ userId: me, role }, { assigneeId: me, status: "in_review" })).toBe(false);
      expect(canDeleteAttachment({ userId: me, role }, { uploadedBy: me }, { status: "in_review" })).toBe(false);
      for (const status of ["todo", "in_progress"] as const) {
        expect(canAttach({ userId: me, role }, { assigneeId: me, status })).toBe(true);
        expect(canDeleteAttachment({ userId: me, role }, { uploadedBy: me }, { status })).toBe(true);
      }
    }
    for (const role of ["owner", "admin"] as const) {
      expect(canAttach({ userId: me, role }, { assigneeId: "u2", status: "in_review" })).toBe(true);
      expect(canDeleteAttachment({ userId: me, role }, { uploadedBy: "u2" }, { status: "in_review" })).toBe(true);
    }
  });
});
