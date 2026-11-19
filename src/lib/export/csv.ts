// CSV building (pure, unit tested).
//
// Spreadsheet formula injection: a cell that starts with = + - @ (or a tab /
// carriage return) can run as a formula when the file is opened in Excel or
// Sheets. Task titles and names come from users, so such cells get a leading
// apostrophe, which spreadsheets show as plain text (OWASP recommendation).

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A complete CSV file: UTF-8 BOM (so Excel reads accents correctly), header row, CRLF line endings. */
export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers, ...rows].map((r) => r.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** e.g. "workpilot-tasks-acme-2026-11-19.csv"; only safe characters. */
export function exportFileName(kind: string, workspaceSlug: string, today: string): string {
  const slug = workspaceSlug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "workspace";
  return `workpilot-${kind}-${slug}-${today}.csv`;
}
