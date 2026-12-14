// Deleting several Stock Book entries at once, from the list.
//
// Admin only, because one click can take out fifty pieces. At most
// BULK_DELETE_MAX ids per request, so each request stays inside its 10 ms of
// processor time; the page sends a bigger selection in steps.
import { NextRequest, NextResponse } from "next/server";
import { currentSession } from "@/lib/currentUser";
import {
  BULK_DELETE_MAX, PartlyDeletedError, deleteStockEntries,
} from "@/lib/stockBookStore";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest): Promise<NextResponse> {
  // The middleware already turns away anyone signed out; this says so again
  // rather than calling a missing session a non-admin.
  const session = await currentSession();
  if (!session) return bad("Please sign in again.", 401);
  if (session.role !== "admin") return bad("Only an admin can delete several entries at once.", 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid request.");
  }

  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((x) => typeof x !== "string" || !x || x.length > 60)) {
    return bad("Invalid request.");
  }
  if (ids.length > BULK_DELETE_MAX) {
    return bad(`At most ${BULK_DELETE_MAX} entries can be deleted in one request.`);
  }

  try {
    return NextResponse.json(await deleteStockEntries(ids as string[], { force: body.force === true }));
  } catch (err) {
    if (err instanceof PartlyDeletedError) return bad(err.message, 503);
    // Anything else was thrown before removing began: the book, a job card,
    // a memo or a QC record could not be read.
    return bad(`Nothing was deleted. ${msg(err)}`, 503);
  }
}
