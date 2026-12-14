"use client";
// The card's six steps on screen, the same rows as the printed card: each one
// done shows what was counted, held, by whom and when; the next one is a short
// form; the rest wait. Data entry carries the stock number box, and QC is the
// pass and fail screen.
//
// Written for a phone at a bench. Every count is checked as it is typed with
// the server's own reading (readStep, readStockNos, readSplit), so the screen
// and the server cannot disagree. Whether a number is in the Stock Book, on no
// other open card, or whether somebody else got there first, only the server
// can say; it answers on save.
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  DATA_ENTRY, JOB_STEPS, LAST_STEP, MAX_HELD_WHAT, MAX_REASON, MAX_REMARKS, QC_STEP,
  allHeld, canSplit, dataEntryProblem, destLabel, expectedPcs, formatMoment, inBoxNos, jobCardStatus, nextStep,
  readSplit, readStep, readStockNos, stepLabel, stepsOf, stockBoxOpen, stockCountWanted,
  stockNosEditable, undoProblem, type JobCard, type JobDest, type JobStep,
} from "@/lib/jobCardConfig";
import { readReply } from "@/lib/readReply";

const pcsWord = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;

export default function JobCardWork({ card, isAdmin }: { card: JobCard; isAdmin: boolean }) {
  // The card made for failed pieces is not tracked through the steps: it is
  // going back. Its numbers and why each failed are all there is to show.
  if (card.splitFrom) return <StockNos card={card} />;

  const steps = stepsOf(card);
  const next = nextStep(card);
  const last = steps[steps.length - 1];
  const stopped = jobCardStatus(card) === "failed";
  const canUndo = isAdmin && !undoProblem(card);

  return (
    <>
      <section className="ord-facts jc-facts jc-work">
        <h2>Steps</h2>
        <p className="hint">The same six rows as the printed card. Each is marked done in order.</p>
        <ol className="jc-wsteps">
          {JOB_STEPS.map((s) => {
            const done = steps.find((x) => x.step === s.no);
            const isNext = next === s.no;
            const state = done ? "done" : isNext ? "next" : "later";
            return (
              <li key={s.no} className={`jc-wstep jc-step-${state}`}>
                <div className="jc-step-head">
                  <span className="jc-step-no">{s.no}</span>
                  <b>{s.label}</b>
                  <span className="jc-step-state">
                    {done ? "Done" : isNext ? "Next" : stopped ? "Not reached" : "Waiting"}
                  </span>
                </div>
                {done && <DoneStep st={done} />}
                {done && last?.step === s.no && canUndo && <Undo card={card} step={s.no} />}
                {isNext && s.no === DATA_ENTRY && <StockNos card={card} inStep />}
                {isNext && s.no === QC_STEP && <Qc card={card} />}
                {isNext && s.no !== QC_STEP && <StepForm card={card} no={s.no} />}
                {!done && !isNext && (
                  <p className="jc-step-wait">
                    {stopped
                      ? "This card went back to the manufacturer at QC."
                      : `Waiting for ${stepLabel(next || s.no - 1)}.`}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <HeldList card={card} />
      {next !== DATA_ENTRY && <StockNos card={card} />}
    </>
  );
}

// --- A step done ---------------------------------------------------------------

function DoneStep({ st }: { st: JobStep }) {
  if (st.legacy) return <p className="jc-step-wait">Recorded before step tracking.</p>;
  return (
    <dl className="jc-step-grid">
      <div><dt>{st.step === LAST_STEP ? "Pcs sent" : "Pcs count"}</dt><dd>{st.counted}</dd></div>
      <div><dt>Pcs held</dt><dd>{st.held.length}</dd></div>
      {st.step === QC_STEP && <div><dt>Failed QC</dt><dd>{st.failed || 0}</dd></div>}
      {st.step === LAST_STEP && <div><dt>Sent to</dt><dd>{destLabel(st.dest)}</dd></div>}
      <div><dt>Name</dt><dd>{st.by}</dd></div>
      <div><dt>Date / time</dt><dd>{formatMoment(st.at)}</dd></div>
      {st.remarks && <div className="jc-step-wide"><dt>Remarks</dt><dd>{st.remarks}</dd></div>}
    </dl>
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

// --- The next step ---------------------------------------------------------------

type HeldRow = { what: string; stockNo: string; reason: string };

function StepForm({ card, no }: { card: JobCard; no: number }) {
  const router = useRouter();
  const [counted, setCounted] = useState("");
  const [held, setHeld] = useState<HeldRow[]>([]);
  const [remarks, setRemarks] = useState("");
  const [dest, setDest] = useState<JobDest | "">("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Before data entry a held piece is described in words; from it on it is one
  // of the card's numbers.
  const byNumber = no >= DATA_ENTRY;
  const choices = inBoxNos(card);
  const want = expectedPcs(card);
  const heldBefore = allHeld(card).length;
  const isLast = no === LAST_STEP;

  const body = {
    step: no,
    counted,
    held: held.map((h) => (byNumber ? { stockNo: h.stockNo, reason: h.reason } : { what: h.what, reason: h.reason })),
    remarks,
    ...(isLast ? { dest } : {}),
  };
  const read = readStep(card, body);
  const typed = counted.trim() !== "";
  const n = Number(counted) || 0;

  async function save() {
    setError("");
    if (!read.ok) {
      setError(read.error);
      return;
    }
    setSaving(true);
    try {
      await send(card.id, { action: "step", ...body, rev: card.rev || 0 }, "Could not mark the step done.");
      setCounted("");
      setHeld([]);
      setRemarks("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark the step done.");
    } finally {
      setSaving(false);
    }
  }

  const setRow = (i: number, patch: Partial<HeldRow>) =>
    setHeld((cur) => cur.map((h, k) => (k === i ? { ...h, ...patch } : h)));

  // Data entry cannot be marked until the numbers are right; say only that.
  const numbersProblem = no === DATA_ENTRY ? dataEntryProblem(card) : "";

  return (
    <div className="jc-step-form">
      {isLast && (
        <fieldset className="jc-dest">
          <legend>Where the pieces go</legend>
          <div className="jc-dest-pick">
            {(["export", "stock"] as const).map((d) => (
              <label key={d} className={dest === d ? "on" : ""}>
                <input
                  type="radio"
                  name={`jc-dest-${card.id}`}
                  value={d}
                  checked={dest === d}
                  onChange={() => setDest(d)}
                />
                {destLabel(d)}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <label className="field" htmlFor={`jc-count-${no}`}>
        <span>{isLast ? "Pieces sent" : "Pieces counted"}</span>
        <input
          id={`jc-count-${no}`}
          className="jc-count"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          value={counted}
          onChange={(e) => setCounted(e.target.value.replace(/[^0-9]/g, ""))}
          placeholder={String(want)}
        />
      </label>

      <div className="jc-held-rows">
        {held.map((h, i) => {
          const taken = new Set(held.filter((_, k) => k !== i).map((x) => x.stockNo));
          return (
            <div key={i} className="jc-held-row">
              <p className="jc-held-title">Held piece {i + 1}</p>
              {byNumber ? (
                <select
                  aria-label={`Held piece ${i + 1}: stock number`}
                  value={h.stockNo}
                  onChange={(e) => setRow(i, { stockNo: e.target.value })}
                >
                  <option value="">Choose the stock number</option>
                  {choices.filter((c) => !taken.has(c)).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label={`Held piece ${i + 1}: tag or design no.`}
                  placeholder="Tag or design no."
                  maxLength={MAX_HELD_WHAT}
                  value={h.what}
                  onChange={(e) => setRow(i, { what: e.target.value })}
                />
              )}
              <input
                aria-label={`Held piece ${i + 1}: why it is held`}
                placeholder="Why it is held"
                maxLength={MAX_REASON}
                value={h.reason}
                onChange={(e) => setRow(i, { reason: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                onClick={() => setHeld((cur) => cur.filter((_, k) => k !== i))}
              >
                Remove
              </button>
            </div>
          );
        })}
        {(!byNumber || choices.length > held.length) && (
          <button
            type="button"
            className="btn jc-wide"
            onClick={() => setHeld((cur) => [...cur, { what: "", stockNo: "", reason: "" }])}
          >
            Hold a piece
          </button>
        )}
      </div>

      <label className="field" htmlFor={`jc-remarks-${no}`}>
        <span>Remarks (if any)</span>
        <input
          id={`jc-remarks-${no}`}
          maxLength={MAX_REMARKS}
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
        />
      </label>

      {isLast ? (
        <div className={`jc-sum${!typed ? " idle" : read.ok ? "" : " off"}`}>
          <p>The box has {pcsWord(card.pcs)}{card.splitTo ? ", after QC" : ""}.</p>
          <p>Held in all: {heldBefore + held.length}.</p>
          <p>Sent: {typed ? n : "not entered yet"}.</p>
          <p>
            {!typed
              ? `Sent and held must come to ${card.pcs}.`
              : read.ok
                ? `${n} + ${heldBefore + held.length} = ${card.pcs}. The card will close.`
                : read.error}
          </p>
        </div>
      ) : (
        <p className={`jc-sum${numbersProblem ? " off" : !typed ? " idle" : read.ok ? "" : " off"}`}>
          {numbersProblem
            ? numbersProblem
            : !typed
              ? `The box should have ${pcsWord(want)} here.`
              : read.ok
                ? `${n} counted and ${held.length} held makes ${want}. The count matches.`
                : read.error}
        </p>
      )}

      {error && <p className="save-error" role="alert">{error}</p>}
      <div className="jc-btns">
        <button
          type="button"
          className="btn btn-primary"
          onClick={save}
          disabled={saving || !!numbersProblem}
        >
          {saving ? "Saving…" : isLast ? "Mark done and close the card" : `Mark ${stepLabel(no)} done`}
        </button>
      </div>
    </div>
  );
}

// --- Stock numbers -----------------------------------------------------------------

function StockNos({ card, inStep = false }: { card: JobCard; inStep?: boolean }) {
  const router = useRouter();
  const nos = card.stockNos || [];
  const editable = stockNosEditable(card);
  const open = stockBoxOpen(card);
  const wanted = stockCountWanted(card);
  const [editing, setEditing] = useState(nos.length === 0 && open);
  const [text, setText] = useState(nos.join("\n"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const read = readStockNos(text, wanted);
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
  const heldAt = new Map(
    allHeld(card).filter((h) => h.stockNo).map((h) => [h.stockNo!, stepLabel(h.step)])
  );
  const freeHeld = card.pcs - wanted;
  const why = (n: string) =>
    failedWhy.get(n) || (heldAt.has(n) ? `Held at ${heldAt.get(n)}` : "");

  const body = (
    <>
      {!inStep && <h2>Stock numbers</h2>}
      {inStep && <p className="jc-held-title">Stock numbers</p>}
      {nos.length === 0 && !editing && (
        <p className={open || !editable ? "jc-missing" : "hint"}>
          {open || !editable
            ? "Stock numbers missing."
            : "Written at Data entry, once Weight check is done."}
        </p>
      )}

      {editing ? (
        <>
          <label className="field" htmlFor="jc-stock">
            <span>
              One for each of the {wanted} pieces in the box
              {freeHeld > 0 ? ` (${pcsWord(freeHeld)} held at Weight check have none)` : ""}.
              Paste or type them, one to a line, or with commas or spaces between.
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
              ? `${counted} of ${wanted} written. The count matches the box.`
              : counted
                ? read.error
                : `0 of ${wanted} written.`}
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
          {failedWhy.size > 0 || heldAt.size > 0 ? (
            <ul className="jc-nos jc-nos-why">
              {nos.map((n) => (
                <li key={n}>
                  <b>{n}</b>
                  <span>{why(n)}</span>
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
            {!editable && !card.splitFrom && " Locked, because QC has been recorded on this card."}
            {editable && !open && " They can be corrected once Weight check is done."}
          </p>
          {open && (
            <div className="jc-btns">
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Correct the stock numbers
              </button>
            </div>
          )}
        </>
      ) : null}
    </>
  );

  return inStep
    ? <div className="jc-step-stock">{body}</div>
    : <section className="ord-facts jc-facts jc-work">{body}</section>;
}

// --- QC: step 5 ----------------------------------------------------------------------

function Qc({ card }: { card: JobCard }) {
  const router = useRouter();
  // QC looks at the pieces in the box; a held piece is not there to pass.
  const nos = inBoxNos(card);
  const [open, setOpen] = useState(false);
  // Stock number to reason, for the pieces ticked.
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [remarks, setRemarks] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const failedCount = Object.keys(ticked).length;
  const allFail = failedCount === nos.length && nos.length > 0;
  const failed = nos.filter((n) => n in ticked).map((n) => ({ stockNo: n, reason: ticked[n] }));

  async function pass() {
    setError("");
    setSaving(true);
    try {
      await send(card.id, { action: "qcpass", remarks, rev: card.rev || 0 }, "Could not save the QC result.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the QC result.");
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    setError("");
    const read = readSplit(failed, nos);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    setSaving(true);
    try {
      const data = await send(card.id, { action: "qc", failed, remarks, rev: card.rev || 0 }, "Could not save the QC result.");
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

  if (!canSplit(card)) return null;

  const remarksBox = (
    <label className="field" htmlFor="jc-qc-remarks">
      <span>Remarks (if any)</span>
      <input
        id="jc-qc-remarks"
        maxLength={MAX_REMARKS}
        value={remarks}
        onChange={(e) => setRemarks(e.target.value)}
      />
    </label>
  );

  return (
    <div className="jc-step-form">
      {!open ? (
        <>
          <p className="hint">The box should have {pcsWord(nos.length)} for QC.</p>
          {remarksBox}
          {error && <p className="save-error" role="alert">{error}</p>}
          <div className="jc-btns">
            <button type="button" className="btn btn-primary" onClick={pass} disabled={saving}>
              {saving ? "Saving…" : "All passed"}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(true)} disabled={saving}>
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
          {remarksBox}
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
    </div>
  );
}

// --- Held pieces ---------------------------------------------------------------------

function HeldList({ card }: { card: JobCard }) {
  const held = allHeld(card);
  return (
    <section className="ord-facts jc-facts">
      <h2>Held pieces</h2>
      {held.length === 0 ? (
        <p className="hint">No pieces held.</p>
      ) : (
        <>
          <ul className="jc-held-list">
            {held.map((h, i) => (
              <li key={i}>
                <b>{h.what}</b>
                <span>{h.reason}</span>
                <span className="jc-held-at">Held at {stepLabel(h.step)}</span>
              </li>
            ))}
          </ul>
          <p className="hint">{pcsWord(held.length)} held in all.</p>
        </>
      )}
    </section>
  );
}

// --- Undo, for an admin --------------------------------------------------------------

function Undo({ card, step }: { card: JobCard; step: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function undo() {
    setError("");
    if (!reason.trim()) {
      setError("Write why the step is being undone.");
      return;
    }
    setSaving(true);
    try {
      await send(card.id, { action: "undo", step, reason, rev: card.rev || 0 }, "Could not undo the step.");
      setOpen(false);
      setReason("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not undo the step.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="jc-btns">
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Undo this step
        </button>
      </div>
    );
  }
  return (
    <div className="jc-step-form jc-undo">
      <p className="hint">
        This takes back {stepLabel(step)}, with its counts and held pieces.
        The trail keeps a note of it.
      </p>
      <label className="field" htmlFor="jc-undo-why">
        <span>Why it is being undone</span>
        <input
          id="jc-undo-why"
          maxLength={MAX_REMARKS}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {error && <p className="save-error" role="alert">{error}</p>}
      <div className="jc-btns">
        <button type="button" className="btn btn-primary" onClick={undo} disabled={saving}>
          {saving ? "Saving…" : `Undo ${stepLabel(step)}`}
        </button>
        <button
          type="button"
          className="btn"
          disabled={saving}
          onClick={() => {
            setOpen(false);
            setReason("");
            setError("");
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
