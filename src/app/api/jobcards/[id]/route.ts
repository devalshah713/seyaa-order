// One job card after it is printed: data entry writing its stock numbers, and
// QC recording the pieces that failed.
//
// Open to every signed-in account, like the rest of the job card book (see
// access.ts), and each handler asks for the session itself. Who did it is read
// off the session and goes into the card's trail.
//
// Every check is made here, on the card as it is stored, whatever the page
// already said: the page can be out of date or bypassed.
import { NextRequest, NextResponse } from "next/server";
import {
  CARD_CHANGED, CARD_LOCKED, QC_DONE, getJobCard, jobCardClashes, qcJobCard, writeJobCardStock,
} from "@/lib/memoStore";
import { stockRowsForNos } from "@/lib/stockBookStore";
import {
  canSplit, heldElsewhere, jobCardStatus, notInStockBook, readSplit, readStockNos,
  stockNosEditable, type JobCard,
} from "@/lib/jobCardConfig";
import { stockKey } from "@/lib/memoFormat";
import { currentSession } from "@/lib/currentUser";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  if (!(await currentSession())) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const { id } = await ctx.params;
  try {
    const card = await getJobCard(id);
    if (!card) return NextResponse.json({ error: "This job card was not found." }, { status: 404 });
    return NextResponse.json({ card });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

// { action: "stock", text, rev }  the stock numbers, as typed or pasted
// { action: "qc", failed: [{ stockNo, reason }], rev }  the pieces that failed
//
// `rev` is the change count the page was drawn at. A card changed since is
// refused rather than overwritten, so nobody undoes a change they never saw.
export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const { id } = await ctx.params;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // "Not found" and "could not be read" are different answers.
  let card: JobCard | null;
  try {
    card = await getJobCard(id);
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
  if (!card) return NextResponse.json({ error: "This job card was not found." }, { status: 404 });
  // Checked after what the card's state allows, which is the more useful
  // thing to be told: "QC has already been recorded" rather than "changed".
  const stale = typeof body.rev === "number" && body.rev !== (card.rev || 0);

  if (body.action === "stock") return saveStock(card, body.text, stale, session.username);
  if (body.action === "qc") return recordQc(card, body.failed, stale, session.username);
  return NextResponse.json({ error: "Invalid request." }, { status: 400 });
}

async function saveStock(card: JobCard, text: unknown, stale: boolean, by: string): Promise<NextResponse> {
  if (!stockNosEditable(card)) return NextResponse.json({ error: CARD_LOCKED }, { status: 409 });
  if (stale) return NextResponse.json({ error: CARD_CHANGED }, { status: 409 });

  const read = readStockNos(text, card.pcs);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
  const keys = read.nos.map((n) => n.key);

  // Every number has to be a piece the Stock Book has. Asked for just these
  // numbers, never the book. A book that cannot be read is said, never taken
  // as "none of them is there".
  let book: Map<string, string>;
  try {
    const rows = await stockRowsForNos(keys);
    book = new Map();
    for (const r of rows) if (!book.has(stockKey(r.stockNo))) book.set(stockKey(r.stockNo), r.stockNo);
  } catch (err) {
    return NextResponse.json(
      { error: `The Stock Book could not be read, so the numbers could not be checked. Nothing was saved. ${msg(err)}` },
      { status: 503 }
    );
  }
  const missing = read.nos.filter((n) => !book.has(n.key)).map((n) => n.asked);
  if (missing.length) return NextResponse.json({ error: notInStockBook(missing) }, { status: 400 });

  // Spelt as the Stock Book spells them, so the card and the book agree.
  const stockNos = read.nos.map((n) => book.get(n.key)!);

  try {
    // Said here with the card it is on. The save asks again in the statement
    // that writes, for a card saved with the same number at the same moment.
    const clashes = await jobCardClashes(keys, card.id);
    if (clashes.length) {
      const spelt = new Map(stockNos.map((n) => [stockKey(n), n]));
      return NextResponse.json(
        { error: heldElsewhere(clashes.map((c) => ({ stockNo: spelt.get(c.key) || c.key, cardNo: c.cardNo }))) },
        { status: 400 }
      );
    }
    const done = await writeJobCardStock(card, stockNos, by);
    if (!done.ok) return NextResponse.json({ error: done.error }, { status: done.code });
    return NextResponse.json({ card: done.value });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

async function recordQc(card: JobCard, failedRaw: unknown, stale: boolean, by: string): Promise<NextResponse> {
  if (!canSplit(card)) {
    const error = jobCardStatus(card) === "missing"
      ? "Write the stock numbers on this card before QC."
      : QC_DONE;
    return NextResponse.json({ error }, { status: 409 });
  }
  if (stale) return NextResponse.json({ error: CARD_CHANGED }, { status: 409 });
  const read = readSplit(failedRaw, card.stockNos || []);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
  try {
    const done = await qcJobCard(card, read.failed, read.passed, by);
    if (!done.ok) return NextResponse.json({ error: done.error }, { status: done.code });
    return NextResponse.json(done.value);
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}
