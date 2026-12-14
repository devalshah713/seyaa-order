import Link from "next/link";
import { listJobCardRows } from "@/lib/memoStore";
import {
  JOB_CARD_LIST_CAP, JOB_DEPTS, JOB_PRIORITIES, JOB_STATES, deptLabel, formatReceived,
  priorityLabel, readJobCardFilter, type JobCardRow,
} from "@/lib/jobCardConfig";
import { currentSession } from "@/lib/currentUser";
import { canUseModule } from "@/lib/access";

export const metadata = { title: "Job Cards — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// The job card book. Open boxes first, in the order a department takes them:
// urgent, then medium, then low, the longest waiting first. Then the cards
// finished with, newest first.
//
// Narrowed by the database rather than in the browser: a busy year is a few
// thousand cards, and the page is handed only the ones it shows, each as the
// list's own columns. The search is a plain form, so it works the same on a
// phone with a weak signal as on the office PC.
export default async function JobCardsPage(props: {
  searchParams: Promise<{
    q?: string; date?: string; priority?: string; status?: string; dept?: string; state?: string;
  }>;
}) {
  // Read first and unconditionally, so this page is always rendered per
  // request. See currentSession().
  const session = await currentSession();
  // The order a box is for is a link only for those who can open orders;
  // everyone else reads its number.
  const seesOrders = !!session && canUseModule(session, "orders");
  const filter = readJobCardFilter(await props.searchParams);
  const narrowed = !!(
    filter.q || filter.date || filter.priority || filter.status || filter.dept || filter.state
  );

  // A store that cannot be read says so; it is never shown as an empty book.
  let rows: JobCardRow[] = [];
  let error = "";
  try {
    rows = await listJobCardRows(filter);
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not load the job cards.";
  }
  const more = rows.length > JOB_CARD_LIST_CAP;
  if (more) rows = rows.slice(0, JOB_CARD_LIST_CAP);

  return (
    <div className="wrap jc-list">
      <div className="page-head">
        <h1>Job Cards</h1>
        <Link href="/jobcards/new" className="btn btn-primary">New parcel</Link>
      </div>

      <form className="jc-filters" method="get" action="/jobcards">
        <label className="field" htmlFor="jc-q">
          <span>Job card no., manufacturer or challan no.</span>
          <input id="jc-q" name="q" defaultValue={filter.q} placeholder="JC/26-27/004" />
        </label>
        <label className="field" htmlFor="jc-date">
          <span>Received on</span>
          <input id="jc-date" name="date" type="date" defaultValue={filter.date} />
        </label>
        <label className="field" htmlFor="jc-pri">
          <span>Priority</span>
          <select id="jc-pri" name="priority" defaultValue={filter.priority}>
            <option value="">All</option>
            {JOB_PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor="jc-dept">
          <span>Department</span>
          <select id="jc-dept" name="dept" defaultValue={filter.dept}>
            <option value="">All</option>
            {JOB_DEPTS.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor="jc-state">
          <span>Open or closed</span>
          <select id="jc-state" name="state" defaultValue={filter.state}>
            <option value="">All</option>
            {JOB_STATES.map((s) => (
              <option key={s.value} value={s.value}>{s.label}</option>
            ))}
          </select>
        </label>
        {/* Kept so a link made before departments still narrows the same way. */}
        {filter.status && <input type="hidden" name="status" value={filter.status} />}
        <div className="jc-filter-btns">
          <button type="submit" className="btn btn-primary">Search</button>
          {narrowed && <Link href="/jobcards" className="btn">Show all</Link>}
        </div>
      </form>

      {error ? (
        <div className="notice">
          The job cards could not be read, so nothing is shown. {error}
        </div>
      ) : rows.length === 0 ? (
        <p className="empty-state">
          {narrowed ? "No job cards match." : "No job cards yet."}
        </p>
      ) : (
        <>
          <p className="hint">
            {more
              ? `Showing the first ${JOB_CARD_LIST_CAP}. Search or filter to find another card.`
              : `${rows.length} ${rows.length === 1 ? "card" : "cards"}. Open cards first: urgent, then medium, then low, the oldest first.`}
          </p>
          <table className="history orders-table jc-table">
            <thead>
              <tr>
                <th>Job card</th><th>Where it is</th><th>Parcel</th><th>Received</th>
                <th>Priority</th><th>Pieces</th><th>Client / order</th><th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="memono">
                    <Link href={`/jobcards/${encodeURIComponent(r.id)}`}>{r.cardNo}</Link>
                    <div className="ev-meta">
                      {r.splitFrom ? `QC split from ${r.splitFrom}` : `Box ${r.boxNo} of ${r.boxCount}`}
                    </div>
                  </td>
                  <td data-label="Where it is">
                    <span className={`jc-state jc-dept-${r.dept}`}>{deptLabel(r.dept)}</span>
                  </td>
                  <td>
                    <strong>{r.mfg}</strong>
                    <div className="ev-meta">Challan {r.challanNo}</div>
                  </td>
                  <td data-label="Received">{formatReceived(r.receivedAt)}</td>
                  <td data-label="Priority">
                    <span className={`jc-pri-tag jc-pri-${r.priority}`}>{priorityLabel(r.priority)}</span>
                  </td>
                  <td data-label="Pieces" className="num">
                    {r.pcs} <span className="ev-meta">of {r.parcelPcs} in the parcel</span>
                  </td>
                  <td data-label="Client / order">
                    {r.orderId && seesOrders ? (
                      <Link href={`/orders/${encodeURIComponent(r.orderId)}`}>{r.ref}</Link>
                    ) : (
                      r.ref || <span className="hint">None</span>
                    )}
                  </td>
                  <td className="row-actions">
                    <Link
                      href={`/jobcards/print?card=${encodeURIComponent(r.id)}&print=1`}
                      className="btn rowbtn"
                    >
                      Reprint
                    </Link>
                    {r.boxCount > 1 && !r.splitFrom && (
                      <Link
                        href={`/jobcards/print?parcel=${encodeURIComponent(r.parcelId)}&print=1`}
                        className="btn rowbtn"
                      >
                        Print whole parcel
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
