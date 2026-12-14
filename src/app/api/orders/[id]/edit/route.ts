// Saving the Edit order page.
//
// Who may: an admin, any order, any time. Anybody else: only their own order,
// and only while it is sent back to them, because correcting it is the whole
// of what sending it back is for. Decided here, not by hiding the button; the
// button is a courtesy and this is the rule.
//
// What it changes: the boxes on the order form, checked by the same function
// that checks a new order, and nothing else. The status, the manufacturer, the
// design number and the approval stay on their own controls on the order's
// page, so this route never takes them.
//
// A seller's save on a sent-back order also sends it in again. The save comes
// first and the send in second, so a save that fails never sends anything in,
// and a send in that fails says plainly that the changes are kept.
import { NextRequest, NextResponse } from "next/server";
import { currentSession } from "@/lib/currentUser";
import type { Session } from "@/lib/session";
import { editOrder, getOrder, setOrderApproval, type NewOrder, type Order } from "@/lib/memoStore";
import { approvalOf } from "@/lib/memoFormat";
import { checkOrderFields, str } from "@/lib/orderFields";
import { approvalStartNote, resubmitStartFor } from "@/lib/orderApproval";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The rule, in one function, asked twice: once before anything is checked,
// and again of the order as it is read for the save.
function refusal(order: Order, session: Session): string {
  if (session.role === "admin") return "";
  if (order.enteredBy !== session.username) return "Only the owner can change somebody else's order.";
  if (approvalOf(order) !== "sent_back") return "This order is in. Ask the owner to change it.";
  return "";
}

// Fields that are not the seller's to set. Sent by a seller, they are refused
// out loud rather than dropped, so a page that tried is noticed. The party is
// here because it is put on by the owner, like the manufacturer.
const OWNER_ONLY = [
  "status", "mfg", "designNo", "customer",
  "approval", "stage", "approverId", "approverName", "sentBackReason",
] as const;

// What the trail calls each box, in the words the form uses.
const LABELS: [keyof NewOrder, string][] = [
  ["productName", "what is being made"],
  ["photoPath", "picture"],
  ["category", "category"],
  ["subCategory", "sub-category"],
  ["subSubCategory", "sub-sub-category"],
  ["goldColor", "gold"],
  ["pcs", "pieces"],
  ["size", "size"],
  ["diaShape", "diamond shape"],
  ["diamondCts", "diamond weight"],
  ["diaCertification", "certified"],
  ["sieveSize", "sieve"],
  ["stonePcs", "stone pieces"],
  ["stockNo", "stock number"],
  ["instructions", "instructions"],
  ["customer", "party"],
];

// Blank, nothing and zero are the same answer on an order: not filled in.
const same = (a: unknown, b: unknown) =>
  String(a === undefined || a === null || a === 0 ? "" : a) ===
  String(b === undefined || b === null || b === 0 ? "" : b);

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const params = await ctx.params;
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // A store that cannot be reached is said as that, never as a missing order.
  let order: Order | null;
  try {
    order = await getOrder(params.id);
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
  if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });

  const refused = refusal(order, session);
  if (refused) return NextResponse.json({ error: refused }, { status: 403 });

  const isAdmin = session.role === "admin";
  if (!isAdmin && OWNER_ONLY.some((k) => body[k] !== undefined)) {
    return NextResponse.json({ error: "Only the owner can change that." }, { status: 403 });
  }

  // The order as the page was opened on. If somebody saved it since, this
  // save would quietly undo theirs, so it is stopped and the person told.
  const seen = str(body.updatedAt, 40);
  const stale = (cur: Order) =>
    seen && seen !== (cur.updatedAt || cur.createdAt)
      ? "Somebody else changed this order after you opened it. Open it again to see their changes, then make yours."
      : "";
  if (stale(order)) return NextResponse.json({ error: stale(order) }, { status: 409 });

  const checked = await checkOrderFields(body);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: checked.status });
  }

  // Only the form's own boxes. Everything else on the stored order (where it
  // came from, the manufacturer, the design number, the approval, the notes)
  // is kept because it is not in this patch.
  const patch: Partial<NewOrder> = {
    ...checked.fields,
    stockNo: str(body.stockNo, 20).toUpperCase(),
  };
  if (isAdmin && body.customer !== undefined) patch.customer = str(body.customer);

  const changed = LABELS.filter(
    ([k]) => k in patch && !same(patch[k], (order as Order)[k])
  ).map(([, label]) => label);

  let saved: Order = order;
  if (changed.length) {
    let result;
    try {
      result = await editOrder(params.id, patch, {
        note: { text: `Edited by ${session.username}: ${changed.join(", ")}.`, by: session.username },
        // Asked again of the order as it is read for this very save.
        refuse: (cur) => refusal(cur, session) || stale(cur),
      });
    } catch (err) {
      return NextResponse.json({ error: msg(err) }, { status: 503 });
    }
    if (!result) return NextResponse.json({ error: "Order not found." }, { status: 404 });
    if ("refused" in result) return NextResponse.json({ error: result.refused }, { status: 409 });
    saved = result;
  }

  // An admin's save is a correction and nothing more: the approval stays
  // where it was. A seller's save on his sent-back order is the correction
  // the approver asked for, so it goes back in, through the same restart the
  // Send in again button uses.
  if (isAdmin) return NextResponse.json({ order: saved, changed });

  try {
    const start = await resubmitStartFor(saved, session);
    const sent = await setOrderApproval(params.id, start, {
      text: approvalStartNote(start, true),
      by: session.username,
    });
    if (!sent) throw new Error("the order could not be found");
    return NextResponse.json({ order: sent, changed, resubmitted: true });
  } catch (err) {
    return NextResponse.json(
      {
        order: saved,
        changed,
        error:
          `Your changes are saved, but the order was not sent in again: ${msg(err)} ` +
          "Open the order and press Send in again.",
      },
      { status: 207 }
    );
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}
