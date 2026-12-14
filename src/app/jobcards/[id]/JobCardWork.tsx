"use client";
// The two jobs done on a card after it is printed: data entry writing the
// stock numbers, and QC ticking the pieces that failed.
//
// Written for a phone at a bench. The numbers are pasted or typed into one
// box, and the line under it says at once whether the count matches the box,
// using the server's own reading (readStockNos), so the screen and the server
// cannot disagree. Whether each number is in the Stock Book, and on no other
// open card, only the server can say; it answers on save.
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  MAX_REASON, canSplit, jobCardStatus, readSplit, readStockNos, stockNosEditable, type JobCard,
} from "@/lib/jobCardConfig";
import { readReply } from "@/lib/readReply";

export default function JobCardWork({ card }: { card: JobCard }) {
  const status = jobCardStatus(card);
  return (
    <>
      <StockNos card={card} />
      <Qc card={card} status={status} />
    </>
  );
}

async function send(id: string, body: Record<string, unknown>, fallback: string) {
  const res = await fetch(`/api/jobcards/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readReply(res, fallback);
}

function StockNos({ card }: { card: JobCard }) {
  const router = useRouter();
  const nos = card.stockNos || [];
  const editable = stockNosEditable(card);
  const [editing, setEditing] = useState(nos.length === 0 && editable);
  const [text, setText] = useState(nos.join("\n"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const read = readStockNos(text, card.pcs);
  const counted = read.ok ? read.nos.length : read.written;

  async function save() {
    setError("");
    if (!read.ok) {
      setError(read.error);
      return;
    }
    setSaving(true);
    try {
      await send(card.id, { action: "stock", text, rev: card.rev || 0 }, "Could not save the stock numbers.");
      setEditing(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the stock numbers.");
    } finally {
      setSaving(false);
    }
  }

  const failedWhy = new Map((card.qcFailed || []).map((f) => [f.stockNo, f.reason]));

  return (
    <section className="ord-facts jc-facts jc-work">
      <h2>Stock numbers</h2>
      {nos.length === 0 && !editing && <p className="jc-missing">Stock numbers missing.</p>}

      {editing ? (
        <>
          <label className="field" htmlFor="jc-stock">
            <span>
              One for each of the {card.pcs} pieces in the box. Paste or type them, one to a
              line, or with commas or spaces between.
            </span>
            <textarea
              id="jc-stock"
              className="jc-stock-box"
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              rows={6}
            />
          </label>
          <p className={`jc-sum${read.ok ? "" : counted ? " off" : " idle"}`}>
            {read.ok
              ? `${counted} of ${card.pcs} written. The count matches the box.`
              : counted
                ? read.error
                : `0 of ${card.pcs} written.`}
          </p>
          <p className="hint">
            On save, every number is checked in the Stock Book and against the other open
            job cards.
          </p>
          {error && <p className="save-error" role="alert">{error}</p>}
          <div className="jc-btns">
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? "Saving…" : "Save the stock numbers"}
            </button>
            {nos.length > 0 && (
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setText(nos.join("\n"));
                  setError("");
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </>
      ) : nos.length > 0 ? (
        <>
          {failedWhy.size > 0 ? (
            <ul className="jc-nos jc-nos-why">
              {nos.map((n) => (
                <li key={n}>
                  <b>{n}</b>
                  <span>{failedWhy.get(n) || ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="jc-nos">
              {nos.map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
          <p className="hint">
            {nos.length} {nos.length === 1 ? "number" : "numbers"}.
            {!editable && " Locked, because QC has been recorded on this card."}
          </p>
          {editable && (
            <div className="jc-btns">
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Correct the stock numbers
              </button>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

function Qc({ card, status }: { card: JobCard; status: ReturnType<typeof jobCardStatus> }) {
  const router = useRouter();
  const nos = card.stockNos || [];
  const [open, setOpen] = useState(false);
  // Stock number to reason, for the pieces ticked.
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const failedCount = Object.keys(ticked).length;
  const allFail = failedCount === nos.length && nos.length > 0;
  const failed = nos.filter((n) => n in ticked).map((n) => ({ stockNo: n, reason: ticked[n] }));

  async function save() {
    setError("");
    const read = readSplit(failed, nos);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    setSaving(true);
    try {
      const data = await send(card.id, { action: "qc", failed, rev: card.rev || 0 }, "Could not save the QC result.");
      const child = data.child as { id?: string } | undefined;
      if (child?.id) {
        router.push(`/jobcards/${encodeURIComponent(card.id)}?split=${encodeURIComponent(child.id)}`);
        return;
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the QC result.");
    } finally {
      setSaving(false);
    }
  }

  if (status === "split" || status === "failed") return null;

  return (
    <section className="ord-facts jc-facts jc-work">
      <h2>QC</h2>
      {!canSplit(card) ? (
        <p className="hint">QC can be recorded once the stock numbers are written.</p>
      ) : !open ? (
        <>
          <p className="hint">All pieces passed? Nothing to record here.</p>
          <div className="jc-btns">
            <button type="button" className="btn" onClick={() => setOpen(true)}>
              Some pieces failed QC
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="hint">Tick each piece that failed and write why.</p>
          <ul className="jc-qc">
            {nos.map((n) => {
              const on = n in ticked;
              const fid = `jc-qc-${n.replace(/[^A-Za-z0-9]/g, "_")}`;
              return (
                <li key={n} className={on ? "on" : ""}>
                  <label className="jc-qc-tick" htmlFor={fid}>
                    <input
                      id={fid}
                      type="checkbox"
                      checked={on}
                      onChange={(e) =>
                        setTicked((cur) => {
                          const next = { ...cur };
                          if (e.target.checked) next[n] = "";
                          else delete next[n];
                          return next;
                        })
                      }
                    />
                    {n}
                  </label>
                  {on && (
                    <input
                      className="jc-qc-why"
                      aria-label={`Why ${n} failed`}
                      placeholder="Why it failed"
                      maxLength={MAX_REASON}
                      value={ticked[n]}
                      onChange={(e) => setTicked((cur) => ({ ...cur, [n]: e.target.value }))}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <p className={`jc-sum${failedCount ? " off" : " idle"}`}>
            {failedCount === 0
              ? "Nothing ticked yet."
              : allFail
                ? "Every piece is ticked. This card will be marked QC failed, back to manufacturer. No new card is made."
                : `${failedCount} failed, ${nos.length - failedCount} passed. The failed pieces move to a new job card.`}
          </p>
          {error && <p className="save-error" role="alert">{error}</p>}
          <div className="jc-btns">
            <button
              type="button"
              className="btn btn-primary"
              onClick={save}
              disabled={saving || failedCount === 0}
            >
              {saving ? "Saving…" : "Save the QC result"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => {
                setOpen(false);
                setTicked({});
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}
    </section>
  );
}
