import { NextRequest, NextResponse } from "next/server";
import {
  PartlyDeletedError, deleteStockEntries, normalizeStockInput, updateStockEntry,
} from "@/lib/stockBookStore";
import { currentSession } from "@/lib/currentUser";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const params = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    const entry = await updateStockEntry(params.id, normalizeStockInput(body));
    if (!entry) return NextResponse.json({ error: "Entry not found." }, { status: 404 });
    return NextResponse.json({ entry });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save the entry." },
      { status: 503 }
    );
  }
}

// Admin only, and through the same rules as the bulk delete: an entry whose
// stock number is on a job card, a memo or a QC record is not deleted, and a
// lookup that cannot be read stops the delete rather than counting as unused.
export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can delete a Stock Book entry." }, { status: 403 });
  }
  const params = await ctx.params;
  try {
    const result = await deleteStockEntries([params.id]);
    const kept = result.kept[0];
    if (kept) {
      return NextResponse.json(
        { error: `${kept.stockNo} was not deleted, because it is ${kept.why}.` },
        { status: 409 }
      );
    }
    if (!result.deleted.length) return NextResponse.json({ error: "Entry not found." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const why = err instanceof Error ? err.message : "Could not delete.";
    return NextResponse.json(
      { error: err instanceof PartlyDeletedError ? why : `Nothing was deleted. ${why}` },
      { status: 503 }
    );
  }
}
