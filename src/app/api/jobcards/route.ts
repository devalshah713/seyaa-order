// The inward job card book's own API.
//
// At /api/jobcards, outside every module's paths in access.ts, on purpose:
// everybody who signs in makes and prints job cards, whatever else they may
// open. The middleware still turns away anyone without a session, and so does
// each handler here, because a handler must never rely on being reached only
// through the middleware.
//
// A save is a whole parcel: its manufacturer, challan number, when it came and
// how many pieces, and one to three boxes. One card is written per box, under
// consecutive numbers, in one go.
import { NextRequest, NextResponse } from "next/server";
import { createJobCards, getOrderRef, listJobCardRows, listPartyNames } from "@/lib/memoStore";
import { readJobCardFilter, readParcel, type OrderRef } from "@/lib/jobCardConfig";
import { currentSession } from "@/lib/currentUser";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!(await currentSession())) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const sp = new URL(req.url).searchParams;
  const filter = readJobCardFilter({
    q: sp.get("q") ?? undefined,
    date: sp.get("date") ?? undefined,
    priority: sp.get("priority") ?? undefined,
    status: sp.get("status") ?? undefined,
    dept: sp.get("dept") ?? undefined,
    state: sp.get("state") ?? undefined,
  });
  try {
    // The list's own columns, never the cards whole.
    return NextResponse.json({ cards: await listJobCardRows(filter) });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Who wrote the cards is part of the record and is read off the session.
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // The manufacturer list the parcel is checked against. A list that cannot be
  // read is a failure to say so, never an empty list that refuses everyone.
  let mfgs: string[];
  try {
    mfgs = ((await listPartyNames(["mfg"])).mfg || []).map((e) => e.name);
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }

  // Every box checked here as well as on the form. The form can be bypassed.
  const read = readParcel(body, { mfgs });
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });

  // A picked order is read from the store, so the card carries the order's own
  // number and words rather than whatever the request said they were.
  const orders = new Map<string, OrderRef>();
  try {
    for (const box of read.parcel.boxes) {
      if (!box.orderId || orders.has(box.orderId)) continue;
      const found = await getOrderRef(box.orderId);
      if (!found) {
        return NextResponse.json(
          { error: "An order picked for a box was not found. Pick it again, or write the client's name." },
          { status: 400 }
        );
      }
      orders.set(found.id, found);
    }
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }

  try {
    const cards = await createJobCards(read.parcel, orders, session.username);
    return NextResponse.json({ cards, parcelId: cards[0]?.parcelId || "" }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}
