import Link from "next/link";
import {
  isStorageConfigured, listOrderRefs, listPartyNames, peekNextJobCardNo,
} from "@/lib/memoStore";
import { indiaNowInput, type OrderRef } from "@/lib/jobCardConfig";
import { currentSession } from "@/lib/currentUser";
import JobCardForm from "./JobCardForm";

export const metadata = { title: "New Parcel — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// The manufacturer list and the orders are read here and handed to the form,
// rather than fetched by the browser afterwards, so a list that cannot be read
// is said on this page instead of showing as an empty dropdown.
export default async function NewJobCardsPage() {
  await currentSession();

  if (!isStorageConfigured()) {
    return (
      <div className="wrap">
        <div className="page-head"><h1>New Parcel</h1></div>
        <div className="notice">
          Storage isn&rsquo;t configured yet. Set the four <code>R2_*</code>{" "}
          environment variables and redeploy.
        </div>
      </div>
    );
  }

  let mfgs: string[] = [];
  let error = "";
  try {
    mfgs = ((await listPartyNames(["mfg"])).mfg || []).map((e) => e.name);
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not read the manufacturer list.";
  }

  // The orders are a help, not a must: a box can name its client by hand. So
  // orders that cannot be read are said on the form, and the form still works.
  let orders: OrderRef[] = [];
  let ordersError = "";
  if (!error) {
    try {
      orders = await listOrderRefs();
    } catch (err) {
      ordersError = err instanceof Error ? err.message : "Could not read the orders.";
    }
  }

  const now = indiaNowInput();
  // A guess, shown so the person can say the number. The save takes its own.
  const nextNo = error ? "" : await peekNextJobCardNo(now).catch(() => "");

  return (
    <div className="wrap">
      <div className="page-head">
        <h1>New Parcel</h1>
        <Link href="/jobcards" className="btn">← All job cards</Link>
      </div>
      {error ? (
        <div className="notice">
          The manufacturer list could not be read, so job cards cannot be made yet. {error}
        </div>
      ) : (
        <JobCardForm
          mfgs={mfgs}
          orders={orders}
          ordersError={ordersError}
          now={now}
          nextNo={nextNo}
        />
      )}
    </div>
  );
}
