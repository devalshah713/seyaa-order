// Who may open an order's Edit page, in one place for the screens: the order's
// page, the Orders list and the Edit page itself all ask this, so the button is
// offered to exactly the people the save route lets through.
//
// The save route enforces the same rule on its own; this only decides what is
// shown, so nobody is offered a button that answers back.
import { approvalOf, type OrderApproval } from "./memoFormat";

export function canEditOrder(
  order: { enteredBy?: string; approval?: OrderApproval },
  viewer: { username: string; role: string } | null | undefined
): boolean {
  if (!viewer) return false;
  if (viewer.role === "admin") return true;
  return (
    !!order.enteredBy &&
    order.enteredBy === viewer.username &&
    approvalOf(order) === "sent_back"
  );
}
