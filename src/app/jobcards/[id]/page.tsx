import Link from "next/link";
import { notFound } from "next/navigation";
import { getJobCard, jobCardsForPrint } from "@/lib/memoStore";
import {
  allHeld, deptLabel, destLabel, expectedPcs, formatMoment, formatReceived, jobCardDept, jobCardRef,
  jobCardStatus, priorityLabel, stepLabel, type JobCard, type JobCardEvent,
} from "@/lib/jobCardConfig";
import { currentSession } from "@/lib/currentUser";
import { canUseModule } from "@/lib/access";
import JobCardWork from "./JobCardWork";
import DeleteJobCard from "./DeleteJobCard";

export const metadata = { title: "Job Card — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="ord-row">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

// A card this one is tied to. A deleted card is named, marked "(deleted)",
// and not linked, so nobody is sent to a page that is not there.
const cardLink = (id: string, no: string, gone: Set<string>) =>
  gone.has(id) ? <>{no} (deleted)</> : <Link href={`/jobcards/${encodeURIComponent(id)}`}>{no}</Link>;

// One line of the trail, in the words the office uses.
function said(e: JobCardEvent, card: JobCard, gone: Set<string>): React.ReactNode {
  switch (e.kind) {
    case "stock":
      return e.corrected
        ? `Stock numbers corrected (${e.count})`
        : `Stock numbers entered (${e.count})`;
    case "split":
      return (
        <>
          QC: {e.failed} failed, {e.passed} passed. Failed pieces moved to{" "}
          {card.splitTo?.id ? cardLink(card.splitTo.id, card.splitTo.cardNo, gone) : "a new card"}
        </>
      );
    case "failed":
      return `QC: all ${e.failed} failed. Back to the manufacturer`;
    case "splitFrom":
      return (
        <>
          Made at QC for {e.failed} failed {e.failed === 1 ? "piece" : "pieces"} from{" "}
          {card.splitFrom ? cardLink(card.splitFrom.id, card.splitFrom.cardNo, gone) : "another card"}
        </>
      );
    case "passed":
      return `QC: all ${e.passed} passed`;
    case "step":
      return e.dest
        ? `${stepLabel(e.step)} done: ${e.counted} sent to ${destLabel(e.dest)}, ${e.held} held. Card closed`
        : `${stepLabel(e.step)} done: ${e.counted} counted, ${e.held} held`;
    case "undo":
      return `${stepLabel(e.step)} undone. Why: ${e.reason}`;
  }
}

// One job card: what it is, where it stands, its stock numbers, QC, the cards
// it is tied to, and who did what.
//
//   ?split=<id>   just split at QC; offer to print the new card for the
//                 failed pieces straight away
export default async function JobCardPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ split?: string }>;
}) {
  // Read first and unconditionally, so this page is always rendered per
  // request. See currentSession().
  const session = await currentSession();
  const seesOrders = !!session && canUseModule(session, "orders");
  const isAdmin = session?.role === "admin";
  const { id } = await props.params;
  const { split } = await props.searchParams;

  // "Not found" and "could not be read" are different sentences.
  let card: JobCard | null = null;
  let error = "";
  try {
    card = await getJobCard(id);
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not read the job card.";
  }
  if (error) {
    return (
      <div className="wrap">
        <div className="page-head">
          <h1>Job card</h1>
          <Link href="/jobcards" className="btn">← All job cards</Link>
        </div>
        <div className="notice">This job card could not be read. {error}</div>
      </div>
    );
  }
  if (!card) notFound();
  const c = card;
  const status = jobCardStatus(c);
  const dept = jobCardDept(c);
  const heldCount = allHeld(c).length;
  const closing = status === "closed" ? (c.steps || []).find((x) => x.step === 6) : undefined;

  // The other boxes of the same parcel, if it was split into more than one.
  // At most three cards. Not having them is said, not hidden.
  let siblings: JobCard[] = [];
  let siblingsError = "";
  if (c.boxCount > 1 && !c.splitFrom) {
    try {
      siblings = (await jobCardsForPrint({ parcelId: c.parcelId })).filter((s) => s.id !== c.id);
    } catch {
      siblingsError = "The other boxes of this parcel could not be read just now.";
    }
  }

  // The cards this one was split from or into may have been deleted since.
  // At most two reads. A read that fails leaves the link as it is: only a
  // card known to be gone is called deleted.
  const gone = new Set<string>();
  await Promise.all(
    [c.splitFrom?.id, c.splitTo?.id].filter((x): x is string => !!x).map(async (linked) => {
      try {
        if (!(await getJobCard(linked))) gone.add(linked);
      } catch {}
    })
  );

  const ref = jobCardRef({ ...c, splitFrom: undefined });
  const justSplit = !!split && c.splitTo?.id === split && !gone.has(split);

  return (
    <div className="wrap jc-one">
      <div className="page-head">
        <h1>{c.cardNo}</h1>
        <Link href="/jobcards" className="btn">← All job cards</Link>
      </div>

      <p className="jc-state-line">
        <span className={`jc-state jc-dept-${dept}`}>{deptLabel(dept)}</span>
      </p>

      {justSplit && c.splitTo && (
        <div className="jc-done">
          <p>
            Saved. The {c.splitTo.pcs} failed {c.splitTo.pcs === 1 ? "piece is" : "pieces are"} now
            on {c.splitTo.cardNo}.
          </p>
          <p>Print that card and put it in the box going back to the manufacturer.</p>
          <div className="jc-btns">
            <Link
              href={`/jobcards/print?card=${encodeURIComponent(c.splitTo.id)}&print=1`}
              className="btn btn-primary"
            >
              Print the failed card
            </Link>
            <Link href={`/jobcards/${encodeURIComponent(c.splitTo.id)}`} className="btn">
              Open {c.splitTo.cardNo}
            </Link>
          </div>
        </div>
      )}

      {status === "failed" && (
        <div className="notice">
          {c.splitFrom ? (
            <>These pieces failed QC on {cardLink(c.splitFrom.id, c.splitFrom.cardNo, gone)}. </>
          ) : (
            <>Every piece in this box failed QC. </>
          )}
          They go back to the manufacturer. When they come back, enter them as a new parcel.
        </div>
      )}

      {closing && (
        <div className="jc-done">
          <p>This card is closed.</p>
          <p>
            {closing.counted} sent to {destLabel(closing.dest)} and {heldCount} held
            makes {closing.counted + heldCount}, the {c.pcs} in the box.
          </p>
        </div>
      )}

      <div className="jc-btns jc-top-btns">
        <Link
          href={`/jobcards/print?card=${encodeURIComponent(c.id)}&print=1`}
          className="btn"
        >
          Reprint this card
        </Link>
        {isAdmin && <DeleteJobCard id={c.id} cardNo={c.cardNo} />}
      </div>

      <section className="ord-facts jc-facts">
        <h2>The box</h2>
        <Row label="Manufacturer">{c.mfg}</Row>
        <Row label="Challan / invoice no.">{c.challanNo}</Row>
        <Row label="Received">{formatReceived(c.receivedAt)}</Row>
        <Row label="Box">
          {c.splitFrom ? "QC split" : `${c.boxNo} of ${c.boxCount}`}
        </Row>
        <Row label="Priority">{priorityLabel(c.priority)}</Row>
        <Row label="Pieces in this box">
          {c.pcs}
          {c.splitTo && (
            <span className="jc-sub">
              {" "}({c.receivedPcs} received, {c.splitTo.pcs} to {c.splitTo.cardNo})
            </span>
          )}
        </Row>
        {heldCount > 0 && (
          <Row label="In the box now">
            {expectedPcs(c)} <span className="jc-sub">({heldCount} held)</span>
          </Row>
        )}
        <Row label="Client / order">
          {c.orderId && seesOrders ? (
            <Link href={`/orders/${encodeURIComponent(c.orderId)}`}>{ref}</Link>
          ) : (
            ref || "None"
          )}
        </Row>
      </section>

      {(c.splitFrom || c.splitTo || siblings.length > 0 || siblingsError) && (
        <section className="ord-facts jc-facts">
          <h2>Related cards</h2>
          {c.splitFrom && (
            <Row label="Split from">{cardLink(c.splitFrom.id, c.splitFrom.cardNo, gone)}</Row>
          )}
          {c.splitTo?.id && (
            <Row label="Failed pieces on">{cardLink(c.splitTo.id, c.splitTo.cardNo, gone)}</Row>
          )}
          {siblings.map((s) => (
            <Row key={s.id} label={`Box ${s.boxNo} of ${s.boxCount}`}>
              {cardLink(s.id, s.cardNo, gone)}
            </Row>
          ))}
          {siblingsError && <p className="hint">{siblingsError}</p>}
        </section>
      )}

      <JobCardWork card={c} isAdmin={isAdmin} />

      <section className="ord-facts jc-facts">
        <h2>Who did what</h2>
        <ol className="jc-trail">
          {!c.splitFrom && (
            <li>
              <span>{formatMoment(c.createdAt)} · {c.enteredBy || "not recorded"}</span>
              Parcel entered and card printed
            </li>
          )}
          {(c.trail || []).map((e, i) => (
            <li key={i}>
              <span>{formatMoment(e.at)} · {e.by}</span>
              {said(e, c, gone)}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
