import "server-only";

import { NextResponse } from "next/server";

/** A CSV download response that's never cached and can't be sniffed as HTML. */
export function csvResponse(body: string, fileName: string): NextResponse {
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
