import Link from "next/link";
import { notFound } from "next/navigation";
import { getOrder, type Order } from "@/lib/memoStore";
import { currentSession } from "@/lib/currentUser";
import { approvalOf } from "@/lib/memoFormat";
import { canEditOrder } from "@/lib/orderEdit";
import NewOrderForm from "../../new/NewOrderForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit Order — Seyaa Solitaire" };

// The New order form, filled in with the order as it stands. Who may open it
// is the same rule the save route enforces; checked here as well so somebody
// who may not edit is told so in words instead of being shown a form that
// will refuse them.
export default async function EditOrderPage(props: { params: Promise<{ id: string }> }) {
  // The session first, unconditionally: it reads the cookie, which is what
  // keeps this page rendered per request.
  const session = await currentSession();
  const params = await props.params;

  // "Not there" and "could not be read" are different answers, and only the
  // first is a missing page.
  let order: Order | null = null;
  let problem = "";
  try {
    order = await getOrder(params.id);
  } catch (err) {
    problem = `The order could not be read. ${err instanceof Error ? err.message : ""} Try again in a moment.`;
  }
  if (!problem && !order) notFound();

  if (!problem && order && !canEditOrder(order, session)) {
    problem = !session
      ? "Sign in to edit an order."
      : order.enteredBy !== session.username
      ? "Only the owner can change somebody else's order."
      : "This order is in. Ask the owner to change it.";
  }

  if (problem || !order) {
    return (
      <div className="wrap">
        <div className="page-head">
          <h1>Edit order</h1>
          <Link href={order ? `/orders/${order.id}` : "/orders"} className="btn">
            ← Back
          </Link>
        </div>
        <div className="notice">{problem}</div>
      </div>
    );
  }

  const isAdmin = session?.role === "admin";
  return (
    <NewOrderForm
      prefill={{
        productName: order.productName || "",
        category: order.category || "",
        subCategory: order.subCategory || "",
        subSubCategory: order.subSubCategory || "",
        goldColor: order.goldColor || "",
        pcs: String(order.pcs || 1),
        size: order.size || "",
        // The form splits this line into the ticks and the written box.
        diaShape: order.diaShape || "",
        diamondCts: order.diamondCts ? String(order.diamondCts) : "",
        diaCertification: order.diaCertification || "",
        sieveSize: order.sieveSize || "",
        stonePcs: order.stonePcs ? String(order.stonePcs) : "",
        stockNo: order.stockNo || "",
        photoPath: order.photoPath || "",
        photoPublicId: order.photoPublicId || "",
        instructions: order.instructions || "",
      }}
      edit={{
        id: order.id,
        orderNo: order.orderNo,
        updatedAt: order.updatedAt || order.createdAt,
        // A seller's save sends it in again; an admin's only saves.
        resubmit: !isAdmin,
        sentBackReason: approvalOf(order) === "sent_back" ? order.sentBackReason || "" : "",
        // The party is the owner's to put on, so only an admin sees its box.
        customer: isAdmin ? order.customer || "" : undefined,
      }}
    />
  );
}
