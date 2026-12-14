// One inward job card, laid out exactly as the owner's sample: the header, the
// box details, the six department rows, the held pieces box and the footer
// line, inside a dashed cut line, with the printing note under it.
//
// Every size is in inches or points and none in pixels or percentages of the
// screen, because the card has to come off the printer at 8.75 x 5.75 inches
// to fit a 9 x 6 inch box. The rules are `.jc-*` in globals.css.
import {
  JOB_PRIORITIES, formatReceived, jobCardRef, jobCardStatus, type JobCard,
} from "@/lib/jobCardConfig";

// The six departments, in the order a box must pass through them.
const STEPS = ["Weight check", "Data entry", "Gold check", "Photo shoot", "QC"];

function Tick({ on }: { on?: boolean }) {
  return <span className={`jc-tick${on ? " on" : ""}`}>{on ? "X" : ""}</span>;
}

// After QC, only a few cells change; the grid, the size and the page never do.
// A card going back to the manufacturer says so beside its title, so nobody
// mistakes it for a box to work on. A box that lost pieces at QC prints the
// pieces it still has, with where the rest went, inside its own cell.
export default function JobCardSheet({ card }: { card: JobCard }) {
  const back = jobCardStatus(card) === "failed";
  return (
    <section className="jc-page">
      <div className="jc-card">
        <div className="jc-head">
          <h2>
            INWARD JOB CARD
            {back && <span className="jc-back">QC FAILED, RETURN TO MANUFACTURER</span>}
          </h2>
          <p>
            Job card no.: <b>{card.cardNo}</b>
          </p>
        </div>

        <table className="jc-details">
          <colgroup>
            <col style={{ width: "19%" }} />
            <col style={{ width: "31%" }} />
            <col style={{ width: "19%" }} />
            <col style={{ width: "31%" }} />
          </colgroup>
          <tbody>
            <tr>
              <th>Manufacturer</th>
              <td>{card.mfg}</td>
              <th>Date / time received</th>
              <td>{formatReceived(card.receivedAt)}</td>
            </tr>
            <tr>
              <th>Challan / invoice no.</th>
              <td>{card.challanNo}</td>
              <th>Box no.</th>
              <td>{card.splitFrom ? "QC split" : `${card.boxNo} of ${card.boxCount}`}</td>
            </tr>
            <tr>
              <th>Priority (tick one)</th>
              <td className="jc-pris">
                {JOB_PRIORITIES.map((p) => (
                  <span key={p.value}>
                    <Tick on={card.priority === p.value} /> {p.label}
                  </span>
                ))}
              </td>
              <th>Client / order ref.</th>
              <td><span className="jc-ref">{jobCardRef(card)}</span></td>
            </tr>
            <tr>
              <th className="jc-strong">PIECES IN THIS BOX</th>
              <td className="jc-strong jc-pcs">
                {card.pcs}
                {card.splitTo && (
                  <span className="jc-pcs-note">
                    {card.receivedPcs} received, {card.splitTo.pcs} to {card.splitTo.cardNo}
                  </span>
                )}
              </td>
              <th>Counted by (sign)</th>
              <td />
            </tr>
          </tbody>
        </table>

        <table className="jc-steps">
          <colgroup>
            <col style={{ width: "6%" }} />
            <col style={{ width: "20%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "22%" }} />
            <col style={{ width: "14%" }} />
            <col style={{ width: "19%" }} />
          </colgroup>
          <thead>
            <tr>
              <th>Step</th>
              <th>Department</th>
              <th>Pcs count</th>
              <th>Pcs held</th>
              <th>Name and sign</th>
              <th>Date / time</th>
              <th>Remarks</th>
            </tr>
          </thead>
          <tbody>
            {STEPS.map((name, i) => (
              <tr key={name}>
                <td className="jc-step">{i + 1}</td>
                <td className="jc-dept">{name}</td>
                <td /><td /><td /><td /><td />
              </tr>
            ))}
            <tr>
              <td className="jc-step">6</td>
              <td className="jc-dept">
                <Tick /> Export <Tick /> Stock
              </td>
              <td /><td /><td /><td /><td />
            </tr>
          </tbody>
        </table>

        <div className="jc-held">Held pieces (tag / design no. and reason):</div>

        <p className="jc-foot">
          Count the pieces before you accept the box. Previous row unsigned or count
          not matching: do not accept. Urgent boxes go first.
        </p>
      </div>
      <p className="jc-note">
        Print on A4 at 100% (Actual size), not Fit to page. Cut along the dashed line.
      </p>
    </section>
  );
}
