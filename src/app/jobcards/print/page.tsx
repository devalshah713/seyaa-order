import Link from "next/link";
import { jobCardsForPrint } from "@/lib/memoStore";
import type { JobCard } from "@/lib/jobCardConfig";
import { currentSession } from "@/lib/currentUser";
import AutoPrint from "@/app/AutoPrint";
import PrintActions from "@/app/jangad/print/PrintActions";
import JobCardSheet from "./JobCardSheet";

export const metadata = { title: "Job Cards — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// The cards on paper: one card, or every box of one parcel, one card to an A4
// page turned sideways. Printed by the browser, like every sheet in the
// portal; there is no PDF made on the server.
//
//   ?card=JC-26-27-004     one card, for a reprint
//   ?parcel=<parcel id>    every box of the parcel, in box order
//   &print=1               opens the print box as soon as the page is ready
export default async function JobCardPrintPage(props: {
  searchParams: Promise<{ card?: string; parcel?: string; print?: string }>;
}) {
  // Read first and unconditionally, so this page is always rendered per
  // request. See currentSession().
  await currentSession();
  const { card, parcel, print } = await props.searchParams;

  let cards: JobCard[] = [];
  let error = "";
  if (card || parcel) {
    try {
      cards = await jobCardsForPrint(parcel ? { parcelId: parcel } : { id: card || "" });
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not read the job cards.";
    }
  }

  if (error || cards.length === 0) {
    return (
      <div className="wrap">
        <div className="page-head">
          <h1>Job cards</h1>
          <Link href="/jobcards" className="btn">← All job cards</Link>
        </div>
        <div className="notice">
          {error
            ? `The job cards could not be read, so nothing can be printed. ${error}`
            : "That job card was not found."}
        </div>
      </div>
    );
  }

  return (
    <>
      {print === "1" && <AutoPrint />}
      <div className="wrap no-print" style={{ paddingBottom: 0 }}>
        <div className="page-head">
          <Link href="/jobcards" className="btn">← All job cards</Link>
          <PrintActions />
        </div>
        <p className="hint">
          {cards.length === 1 ? "One card." : `${cards.length} cards, one to a page.`}
          <br />
          In the print box, choose A4 and set the scale to 100%, not Fit to page.
        </p>
      </div>
      <div className="stage jc-stage">
        <div className="jc-print">
          {cards.map((c) => <JobCardSheet key={c.id} card={c} />)}
        </div>
      </div>
    </>
  );
}
