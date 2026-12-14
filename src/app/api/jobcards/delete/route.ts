// Deleting job cards, one or several. Admin only.
//
// The card page sends one id, the list up to fifty at a time. At most
// JOB_CARD_DELETE_MAX per request keeps each request small; the list sends a
// bigger selection in steps.
import { NextRequest, NextResponse } from "next/server";
import { currentSession } from "@/lib/currentUser";
import { JOB_CARD_DELETE_MAX, deleteJobCards } from "@/lib/memoStore";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest): Promise<NextResponse> {
  // The middleware already turns away anyone signed out; a handler must not
  // rely on that, and a missing session is not the same answer as "not admin".
  const session = await currentSession();
  if (!session) return bad("Please sign in again.", 401);
  if (session.role !== "admin") return bad("Only an admin can delete job cards.", 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid request.");
  }
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((x) => typeof x !== "string" || !x || x.length > 60)) {
    return bad("Invalid request.");
  }
  if (ids.length > JOB_CARD_DELETE_MAX) {
    return bad(`At most ${JOB_CARD_DELETE_MAX} job cards can be deleted in one request.`);
  }

  try {
    return NextResponse.json(await deleteJobCards(ids as string[]));
  } catch (err) {
    // On D1 it is one statement and on R2 one write, so a failure means
    // nothing went.
    return bad(`Nothing was deleted. ${err instanceof Error ? err.message : String(err)}`, 503);
  }
}
