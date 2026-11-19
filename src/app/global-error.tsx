"use client";

import { errorReference } from "@/components/app/error-panel";

// Last resort when even the root layout fails. It replaces the whole document
// and gets none of the app's styles, so it's styled inline and kept minimal.
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const ref = errorReference(error);
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", minHeight: "100vh", margin: 0, padding: 16, color: "#111", background: "#fafafa" }}>
        <title>Something went wrong · WorkPilot</title>
        <main role="alert" style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ color: "#555", margin: "0 0 12px" }}>WorkPilot couldn&apos;t load. Try again in a moment.</p>
          {ref && <p style={{ color: "#777", fontSize: 13 }}>Reference: <code>{ref}</code></p>}
          <button type="button" onClick={() => retry()} style={{ marginTop: 12, padding: "8px 16px", borderRadius: 8, border: "1px solid #ccc", background: "#fff", cursor: "pointer" }}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
