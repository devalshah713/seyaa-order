import { NextRequest, NextResponse } from "next/server";
import {
  changeCadRequest, createOrder, getCadRequest, getQuotation, listOrders,
  updateQuotation,
} from "@/lib/memoStore";
import { ORDER_STATUSES, type OrderStatus } from "@/lib/memoFormat";
import { checkOrderFields, str } from "@/lib/orderFields";
import { currentSession } from "@/lib/currentUser";
import { approvalStartFor, approvalStartNote } from "@/lib/orderApproval";
import { orderFromQuotation } from "@/lib/quotationToOrder";
import type { Quotation } from "@/lib/quotationConfig";
import { canMakeOrder, cadStatusLabel, type CadRequest } from "@/lib/cadConfig";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const VALID = new Set<string>(ORDER_STATUSES.map((s) => s.value));

export async function GET(): Promise<NextResponse> {
  try {
    return NextResponse.json({ orders: await listOrders() });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Who entered the order is part of the record, so there is no saving one
  // without knowing. The browser never sends it and cannot change it.
  const session = await currentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // An order can arrive two ways, and only two: written on the order form, or
  // made from a quotation the customer accepted.
  //
  // A quotation's order is built from the stored quotation and never from what
  // the browser sends, so an order cannot be made to say something the
  // quotation does not. Everything below then runs over whichever of the two it
  // is, unchanged — the same checks, the same number, the same stamp and the
  // same approval chain. That is what "through the same path a seller's order
  // takes" has to mean to be worth anything.
  const fromQuotationId = str(body.fromQuotationId, 40);
  let quotation: Quotation | null = null;
  let src: Record<string, unknown> = body;
  let madeFrom = "";

  if (fromQuotationId) {
    try {
      quotation = await getQuotation(fromQuotationId);
    } catch (err) {
      return NextResponse.json({ error: msg(err) }, { status: 503 });
    }
    if (!quotation) {
      return NextResponse.json(
        { error: "That quotation could not be found." },
        { status: 404 }
      );
    }
    // Already accepted once. Said in full, with the order's own number, because
    // the answer somebody wants here is which order it became.
    if (quotation.orderId) {
      return NextResponse.json(
        {
          error:
            `Quotation ${quotation.quotationNo} already became order ` +
            `${quotation.orderNo || quotation.orderId}. Open that order instead ` +
            "of writing a second one.",
        },
        { status: 409 }
      );
    }
    const made = orderFromQuotation(quotation);
    if (!made.ok) return NextResponse.json({ error: made.error }, { status: 400 });
    src = made.body as unknown as Record<string, unknown>;
    madeFrom = `Made from quotation ${quotation.quotationNo}.`;
  }

  // An order opened from an approved CAD request. Unlike a quotation, the
  // boxes are the form's: a CAD request does not hold everything an order
  // needs, so the seller fills in the rest and every box is checked below like
  // any other order. The request is read only to make sure it is approved and
  // not already an order, and to be marked once the order is saved.
  const fromCadId = str(body.fromCadId, 40);
  let cad: CadRequest | null = null;
  if (fromCadId) {
    if (quotation) {
      return NextResponse.json(
        { error: "An order comes from a quotation or a CAD request, not both." },
        { status: 400 }
      );
    }
    try {
      cad = await getCadRequest(fromCadId);
    } catch (err) {
      return NextResponse.json({ error: msg(err) }, { status: 503 });
    }
    if (!cad) {
      return NextResponse.json({ error: "That CAD request could not be found." }, { status: 404 });
    }
    if (!canMakeOrder(cad)) {
      return NextResponse.json(
        {
          error: cad.orderId
            ? `CAD request ${cad.cadNo} already became order ${cad.orderNo || cad.orderId}. ` +
              "Open that order instead of writing a second one."
            : `CAD request ${cad.cadNo} is ${cadStatusLabel(cad.status).toLowerCase()}. ` +
              "Only an approved CAD can become an order.",
        },
        { status: 409 }
      );
    }
    madeFrom = `Made from CAD request ${cad.cadNo}.`;
  }

  // Every box is checked by the same function the edit uses, so writing an
  // order and correcting one cannot disagree. See checkOrderFields().
  const checked = await checkOrderFields(src);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: checked.status });
  }
  const fields = checked.fields;

  const status = VALID.has(String(src.status)) ? (src.status as OrderStatus) : "in_production";

  // An opening note is optional; when given it is attributed like any other.
  const note = str(body.comment, 500);

  // Who signs this off, and in what order. Worked out from the firm's own
  // shape, read off the seller's account and never from the request: an order
  // cannot be saved as already approved by sending the right field.
  // See approvalStartFor().
  let start;
  try {
    start = await approvalStartFor(session);
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }

  try {
    const order = await createOrder(
      {
        customer: str(src.customer),
        ...fields,
        stockNo: str(body.stockNo, 20).toUpperCase(),
        status,
        driveLink: "",
        // The stamp. Read off the signed session, never off the body — a
        // request that sends its own enteredBy is ignored, because nothing
        // here looks at it.
        enteredBy: session.username,
        // Saved in full whoever writes it, and numbered whoever writes it.
        // The only difference is who it is sitting with afterwards.
        ...start,
        sentBackReason: "",
        // The owner assigns these afterwards on the order's own page, and
        // only he can. A seller's save never carries them.
        mfg: "",
        designNo: "",
        // Where it came from, when it came from a price somebody was given.
        fromQuotationId: quotation?.id || "",
        fromQuotationNo: quotation?.quotationNo || "",
        // And when it came from a CAD the owner approved.
        fromCadId: cad?.id || "",
        fromCadNo: cad?.cadNo || "",
      },
      // The opening note says where it has gone, and where it came from, so the
      // trail starts with both.
      {
        text: [approvalStartNote(start, false), madeFrom, note].filter(Boolean).join(" "),
        by: session.username,
      }
    );

    // The quotation is marked with the order it became, so either record finds
    // the other and the quotation never offers to make a second.
    //
    // Reported rather than swallowed if it fails: the order is already saved and
    // carries the quotation number on itself, so nothing is lost, but somebody
    // has to know the quotation was not marked. The same reasoning, and the same
    // 207, as a PD sheet started from an order.
    if (quotation) {
      try {
        await updateQuotation(quotation.id, { orderId: order.id, orderNo: order.orderNo });
      } catch (err) {
        return NextResponse.json(
          {
            order,
            error:
              `Order ${order.orderNo} was saved, but quotation ` +
              `${quotation.quotationNo} could not be marked with it: ${msg(err)}`,
          },
          { status: 207 }
        );
      }
    }
    // The CAD request is marked with the order it became, the same way and
    // with the same 207 if it cannot be: the order is saved and carries the
    // request's number either way. Checked again inside the save, so two orders
    // made from one request in the same moment cannot both mark it.
    if (cad) {
      const cadNo = cad.cadNo;
      try {
        const done = await changeCadRequest(
          cad.id,
          () => ({ status: "ordered", orderId: order.id, orderNo: order.orderNo }),
          { action: "ordered", by: session.username, note: order.orderNo },
          (r) => (canMakeOrder(r) ? "" : `it is already ${cadStatusLabel(r.status).toLowerCase()}`)
        );
        if (!done || "refused" in done) {
          throw new Error(done ? done.refused : "it could not be found");
        }
      } catch (err) {
        return NextResponse.json(
          {
            order,
            error:
              `Order ${order.orderNo} was saved, but CAD request ${cadNo} ` +
              `could not be marked with it: ${msg(err)}`,
          },
          { status: 207 }
        );
      }
    }
    return NextResponse.json({ order }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: msg(err) }, { status: 503 });
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong.";
}
