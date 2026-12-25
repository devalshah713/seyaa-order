"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  fmtWeight,
  formatDate,
  type MemoHistoryFilters,
  type MemoHistoryPage,
  type MemoHistoryRow,
  type MemoKindTab,
  type MemoStatus,
} from "@/lib/memoFormat";

// The filters as the address bar writes them, so the page in hand and the page
// being asked for can be compared without the key order mattering.
function asQuery(f: MemoHistoryFilters): string {
  const out = new URLSearchParams();
  if (f.q.trim()) out.set("q", f.q.trim());
  if (f.kind !== "all") out.set("kind", f.kind);
  if (f.to) out.set("to", f.to);
  if (f.purpose) out.set("purpose", f.purpose);
  if (f.status) out.set("status", f.status);
  if (f.from) out.set("from", f.from);
  if (f.until) out.set("until", f.until);
  return out.toString();
}

const plain = (n: number) => n.toLocaleString("en-IN");

// The memo history. The server sends one page of rows, already narrowed and
// with each memo's status worked out, because the whole book with its stock
// events is more than one request may read. Every filter here goes into the
// address bar and the server answers with the matching page.
export default function HistoryTable({ page, filters }: { page: MemoHistoryPage; filters: MemoHistoryFilters }) {
  const router = useRouter();
  const [q, setQ] = useState(filters.q);
  const [kind, setKind] = useState<MemoKindTab>(filters.kind);
  const [fTo, setFTo] = useState(filters.to);
  const [fPurpose, setFPurpose] = useState(filters.purpose);
  const [fStatus, setFStatus] = useState<"" | MemoStatus>(filters.status);
  const [fFrom, setFFrom] = useState(filters.from);
  const [fUntil, setFUntil] = useState(filters.until);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  // The filters, into the address bar. Typing waits for a pause, so it is not
  // one request per letter; a tab, a dropdown or a date goes at once.
  const wantedFilters: MemoHistoryFilters = {
    q, kind, to: fTo, purpose: fPurpose, status: fStatus, from: fFrom, until: fUntil,
  };
  const wanted = asQuery(wantedFilters);
  const current = asQuery(filters);
  const typing = asQuery({ ...wantedFilters, q: filters.q }) === current;
  useEffect(() => {
    if (wanted === current) return;
    const timer = setTimeout(() => {
      startTransition(() => {
        router.replace(wanted ? `/memo?${wanted}` : "/memo", { scroll: false });
      });
    }, typing ? 400 : 0);
    return () => clearTimeout(timer);
  }, [wanted, current, typing, router]);

  const counts = page.counts;
  const rows = page.rows;
  // A value set in the address bar that is not in the list any more still
  // shows what it is filtering by.
  const toOptions = fTo && !page.options.to.includes(fTo) ? [fTo, ...page.options.to] : page.options.to;
  const purposeOptions = fPurpose && !page.options.purpose.includes(fPurpose)
    ? [fPurpose, ...page.options.purpose] : page.options.purpose;

  const anyFilter = fTo || fPurpose || fStatus || fFrom || fUntil;
  function clearFilters() {
    setFTo(""); setFPurpose(""); setFStatus(""); setFFrom(""); setFUntil("");
  }

  async function del(m: MemoHistoryRow) {
    if (!window.confirm(`Delete memo ${m.memoNo}? This cannot be undone.`)) return;
    setError("");
    setBusyId(m.id);
    try {
      const res = await fetch(`/api/memos/${m.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Could not delete the memo.");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the memo.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <>
      {/* The two books are kept separately elsewhere (SS/… and SG/…), so the
          history should be readable one book at a time too. */}
      <div className="kind-tabs" role="group" aria-label="Filter memos by type">
        {([
          ["all", "All"],
          ["jewellery", "Jewellery"],
          ["gold", "Gold"],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={kind === value ? "active" : ""}
            onClick={() => setKind(value)}
            aria-pressed={kind === value}
          >
            {label}<span>{counts[value]}</span>
          </button>
        ))}
      </div>

      <input
        className="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search memo no., recipient, stock number, gold description…"
      />
      {/* The book is thousands of memos and a page may only carry so many, so
          when it is cut short it says so and says what to do about it. Silence
          here would read as a book that had lost memos. */}
      {page.more && (
        <p className="jg-focus">
          {page.filtered
            ? `More than ${plain(page.cap)} memos match. Showing the latest ${plain(page.cap)}. Narrow the search or the dates to see the rest.`
            : `Showing the latest ${plain(page.cap)}. Use the search or dates to find older memos.`}
        </p>
      )}
      {pending && <p className="jg-focus">Looking&hellip;</p>}
      {error && <p className="save-error" style={{ marginTop: 0 }}>{error}</p>}
      <table className="history">
        <thead>
          <tr>
            <th>Memo No.</th>
            <th>Date</th>
            <th>To</th>
            <th>Purpose</th>
            <th className="num">Qty</th>
            <th>Status</th>
            <th className="actions-col">Actions</th>
          </tr>
          {/* Filters sit under their own column so it is obvious what each one
              acts on. Options come from the memos actually present, narrowed
              by the Jewellery/Gold tab above. */}
          <tr className="filter-row">
            <th />
            <th>
              <input type="date" value={fFrom} onChange={(e) => setFFrom(e.target.value)}
                aria-label="From date" title="From date" />
              <input type="date" value={fUntil} onChange={(e) => setFUntil(e.target.value)}
                aria-label="To date" title="To date" />
            </th>
            <th>
              <select value={fTo} onChange={(e) => setFTo(e.target.value)} aria-label="Filter by recipient">
                <option value="">All</option>
                {toOptions.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </th>
            <th>
              <select value={fPurpose} onChange={(e) => setFPurpose(e.target.value)} aria-label="Filter by purpose">
                <option value="">All</option>
                {purposeOptions.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </th>
            <th />
            <th>
              <select value={fStatus} onChange={(e) => setFStatus(e.target.value as "" | MemoStatus)}
                aria-label="Filter by status">
                <option value="">All</option>
                <option value="out">Out</option>
                <option value="partial">Part settled</option>
                <option value="closed">Closed</option>
              </select>
            </th>
            <th className="actions-col">
              {anyFilter && (
                <button type="button" className="rowbtn" onClick={clearFilters}>Clear</button>
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.id} onClick={() => router.push(`/memo/${m.id}`)}>
              <td className="memono">
                {m.memoNo}
                {m.kind === "gold" && <span className="kind-tag">Gold</span>}
              </td>
              <td>{formatDate(m.date)}</td>
              <td>{m.to || "—"}</td>
              <td>{m.purpose}</td>
              <td className="num">
                {m.kind === "gold"
                  ? `${fmtWeight(m.totalFineWt)} g fine`
                  : `${m.totalPcs} ${m.totalPcs === 1 ? "pc" : "pcs"}`}
              </td>
              <td>
                {/* status is null only for a gold memo, which is the same row
                    as the first branch; the test keeps TypeScript happy. */}
                {m.kind === "gold" || m.status === null ? (
                  <span className="status-pill closed">—</span>
                ) : (
                  <span className={`status-pill ${m.status}`}>{m.label}</span>
                )}
              </td>
              <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                <a
                  href={`/memo/${m.id}?pdf=1&print=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rowbtn"
                  title="Open the memo and print it"
                >Print</a>
                <Link href={`/memo/${m.id}/edit`} className="rowbtn">Edit</Link>
                <button
                  className="rowbtn danger"
                  onClick={() => del(m)}
                  disabled={busyId === m.id}
                >
                  {busyId === m.id ? "Deleting…" : "Delete"}
                </button>
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--panel-muted)" }}>No matches.</td></tr>
          )}
        </tbody>
      </table>
    </>
  );
}
