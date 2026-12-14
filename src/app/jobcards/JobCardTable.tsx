"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { deptLabel, formatReceived, priorityLabel, type JobCardRow } from "@/lib/jobCardConfig";

// How many cards one request may carry. The server refuses more.
const BATCH = 50;

// The job card list. The rows come from the server already narrowed; this adds
// the admin's tick boxes and the delete, and nothing else.
export default function JobCardTable({
  rows,
  seesOrders,
  isAdmin,
  goneParents,
}: {
  rows: JobCardRow[];
  seesOrders: boolean;
  isAdmin: boolean;
  // Card numbers this list's split cards came from that have been deleted.
  goneParents: string[];
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const gone = new Set(goneParents);
  const busy = progress !== "";

  // Only the ticked cards on this page count, so the button's number is
  // always what the admin can see ticked.
  const chosen = rows.filter((r) => picked.has(r.id));
  const allPicked = rows.length > 0 && chosen.length === rows.length;

  const pick = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });

  async function deleteMany() {
    const list = chosen;
    const n = list.length;
    if (!n) return;
    const names = list.slice(0, 5).map((r) => r.cardNo).join(", ");
    const rest = n > 5 ? ` and ${n - 5} more` : "";
    if (!window.confirm(
      `Delete ${n} job ${n === 1 ? "card" : "cards"}?\n\n${names}${rest}\n\n` +
      "This cannot be undone. Their numbers will not be used again."
    )) return;

    setError("");
    setDone("");
    let deleted = 0;
    try {
      // Fifty to a request: the server refuses more.
      for (let i = 0; i < n; i += BATCH) {
        setProgress(`Deleting ${i + 1} to ${Math.min(i + BATCH, n)} of ${n}...`);
        const res = await fetch("/api/jobcards/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: list.slice(i, i + BATCH).map((r) => r.id) }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error || "Could not delete.");
        deleted += data.deleted.length;
      }
    } catch (err) {
      // What went before the failure is still said, so a stop half-way never
      // reads as "nothing happened".
      setError(err instanceof Error ? err.message : "Could not delete.");
    } finally {
      setProgress("");
      setDone(`${deleted} job ${deleted === 1 ? "card" : "cards"} deleted.`);
      setPicked(new Set());
      router.refresh();
    }
  }

  return (
    <>
      {error && <p className="save-error">{error}</p>}
      {done && <p className="notice jc-bulk-done">{done}</p>}

      {isAdmin && (
        <div className="jg-pick jc-bulk">
          <label className="jg-pick-all sb-tick-wide">
            <input
              type="checkbox"
              checked={allPicked}
              disabled={busy}
              onChange={(ev) => setPicked(ev.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
            />
            <span>Select all shown</span>
          </label>
          <span className="jg-pick-count">
            {progress || (chosen.length ? `${chosen.length} selected` : "")}
          </span>
          {chosen.length > 0 && (
            <button type="button" className="btn sb-bulk-del" disabled={busy} onClick={deleteMany}>
              Delete {chosen.length} job {chosen.length === 1 ? "card" : "cards"}
            </button>
          )}
        </div>
      )}

      <table className="history orders-table jc-table">
        <thead>
          <tr>
            {isAdmin && <th className="jc-pickcell" />}
            <th>Job card</th><th>Where it is</th><th>Parcel</th><th>Received</th>
            <th>Priority</th><th>Pieces</th><th>Client / order</th><th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={picked.has(r.id) ? "jg-on" : undefined}>
              {isAdmin && (
                <td className="jc-pickcell">
                  <label className="sb-tick">
                    <input type="checkbox" checked={picked.has(r.id)} disabled={busy}
                      onChange={(ev) => pick(r.id, ev.target.checked)}
                      aria-label={`Select ${r.cardNo}`} />
                  </label>
                </td>
              )}
              <td className="memono">
                <Link href={`/jobcards/${encodeURIComponent(r.id)}`}>{r.cardNo}</Link>
                <div className="ev-meta">
                  {r.splitFrom
                    ? `QC split from ${r.splitFrom}${gone.has(r.splitFrom) ? " (deleted)" : ""}`
                    : `Box ${r.boxNo} of ${r.boxCount}`}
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
  );
}
