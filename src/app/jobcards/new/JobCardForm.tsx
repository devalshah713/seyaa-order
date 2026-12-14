"use client";
// Recording a parcel from a manufacturer and the boxes it was split into.
//
// Written for a phone: one column, every box a thumb's target. The parcel
// first, then one block per box. The running total under the boxes says at
// once whether the pieces add up, so nobody finds out only when they press
// save.
//
// The checks are the server's own (readParcel in jobCardConfig.ts), asked here
// first so a mistake is pointed at before anything is sent.
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Picker from "@/components/Picker";
import {
  JOB_PRIORITIES, MAX_BOXES, orderWhatOf, readParcel, searchOrderRefs, sumProblem, wholePieces,
  type JobPriority, type OrderRef,
} from "@/lib/jobCardConfig";
import { readReply } from "@/lib/readReply";

type BoxForm = {
  key: number;
  priority: JobPriority | "";
  pcs: string;
  // The order picked, or blank. While blank, what is typed is the client name.
  orderId: string;
  text: string;
};

// The key names a box's own inputs. The first box is always 0, so the page the
// server draws and the page the browser takes over agree on every id.
const blankBox = (key: number): BoxForm => ({ key, priority: "", pcs: "", orderId: "", text: "" });

export default function JobCardForm({
  mfgs,
  orders,
  ordersError,
  now,
  nextNo,
}: {
  mfgs: string[];
  orders: OrderRef[];
  ordersError: string;
  now: string;
  nextNo: string;
}) {
  const router = useRouter();
  const [mfg, setMfg] = useState("");
  const [challanNo, setChallanNo] = useState("");
  const [receivedAt, setReceivedAt] = useState(now);
  const [parcelPcs, setParcelPcs] = useState("");
  const [boxes, setBoxes] = useState<BoxForm[]>(() => [blankBox(0)]);
  const keys = useRef(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const byId = new Map(orders.map((o) => [o.id, o]));

  const setBox = (i: number, patch: Partial<BoxForm>) =>
    setBoxes((cur) => cur.map((b, n) => (n === i ? { ...b, ...patch } : b)));

  // The running total, said as soon as every count is a whole number.
  const total = wholePieces(parcelPcs);
  const counts = boxes.map((b) => wholePieces(b.pcs));
  const allCounted = counts.every((c) => c !== null);
  const sumSaid =
    total !== null && allCounted ? sumProblem(total, counts as number[]) : "";

  function body() {
    return {
      mfg,
      challanNo,
      receivedAt,
      parcelPcs,
      boxes: boxes.map((b) => ({
        priority: b.priority,
        pcs: b.pcs,
        orderId: b.orderId,
        client: b.orderId ? "" : b.text,
      })),
    };
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const read = readParcel(body(), { mfgs });
    if (!read.ok) {
      setError(read.error);
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/jobcards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body()),
      });
      const data = await readReply(res, "Could not save the job cards.");
      const parcelId = typeof data.parcelId === "string" ? data.parcelId : "";
      if (!parcelId) {
        throw new Error("The cards were saved, but this page could not open them. Find them on the job card list.");
      }
      // Straight to the cards, with the print box opening on its own.
      router.push(`/jobcards/print?parcel=${encodeURIComponent(parcelId)}&print=1`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the job cards.");
      setSaving(false);
    }
  }

  return (
    <form className="ord-form jc-form" onSubmit={save} noValidate>
      <fieldset className="group">
        <legend>Parcel</legend>
        <label className="field" htmlFor="jc-mfg">
          <span>Manufacturer <em className="need">must be filled</em></span>
          <Picker
            id="jc-mfg"
            value={mfg}
            onChange={setMfg}
            options={mfgs}
            prompt="Choose the manufacturer…"
          />
        </label>
        {mfgs.length === 0 && (
          <p className="dia-note">
            Nothing on the manufacturer list yet. An admin adds them under Lists.
          </p>
        )}
        <label className="field" htmlFor="jc-challan">
          <span>Challan or invoice number <em className="need">must be filled</em></span>
          <input
            id="jc-challan"
            value={challanNo}
            onChange={(e) => setChallanNo(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="field" htmlFor="jc-when">
          <span>Date and time received <em className="need">must be filled</em></span>
          <input
            id="jc-when"
            type="datetime-local"
            value={receivedAt}
            onChange={(e) => setReceivedAt(e.target.value)}
          />
        </label>
        <label className="field" htmlFor="jc-total">
          <span>Total pieces in the parcel <em className="need">must be filled</em></span>
          <input
            id="jc-total"
            inputMode="numeric"
            value={parcelPcs}
            onChange={(e) => setParcelPcs(e.target.value)}
            placeholder="55"
          />
        </label>
      </fieldset>

      {boxes.map((b, i) => {
        const picked = b.orderId ? byId.get(b.orderId) : undefined;
        const hits = picked ? [] : searchOrderRefs(orders, b.text);
        const name = boxes.length === 1 ? "Box" : `Box ${i + 1} of ${boxes.length}`;
        return (
          <fieldset key={b.key} className="group jc-box">
            <legend>{name}</legend>

            <div className="field" role="radiogroup" aria-label={`${name} priority`}>
              <span>Priority <em className="need">must be filled</em></span>
              <div className="jc-pri-pick">
                {JOB_PRIORITIES.map((p) => (
                  <label key={p.value} className={b.priority === p.value ? "on" : ""}>
                    <input
                      type="radio"
                      name={`jc-pri-${b.key}`}
                      value={p.value}
                      checked={b.priority === p.value}
                      onChange={() => setBox(i, { priority: p.value })}
                    />
                    {p.label}
                  </label>
                ))}
              </div>
            </div>

            <label className="field" htmlFor={`jc-pcs-${b.key}`}>
              <span>Pieces in this box <em className="need">must be filled</em></span>
              <input
                id={`jc-pcs-${b.key}`}
                inputMode="numeric"
                value={b.pcs}
                onChange={(e) => setBox(i, { pcs: e.target.value })}
              />
            </label>

            <div className="field">
              <span>
                Client or order{" "}
                {b.priority === "urgent"
                  ? <em className="need">must be filled for an urgent box</em>
                  : <em>(optional)</em>}
              </span>
              {picked ? (
                <div className="jc-picked">
                  <div>
                    <strong>{picked.orderNo}</strong>
                    <span>{orderWhatOf(picked) || "Order"}</span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setBox(i, { orderId: "", text: "" })}
                  >
                    Change
                  </button>
                </div>
              ) : (
                <>
                  <input
                    id={`jc-ref-${b.key}`}
                    value={b.text}
                    onChange={(e) => setBox(i, { text: e.target.value })}
                    placeholder="Order number or client name"
                    autoComplete="off"
                  />
                  {hits.length > 0 && (
                    <div className="jc-hits">
                      {hits.map((o) => (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => setBox(i, { orderId: o.id, text: "" })}
                        >
                          <strong>{o.orderNo}</strong>
                          <span>{orderWhatOf(o)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="group-hint">
                    Tap an order to pick it.
                    <br />
                    If there is no order, what you type is kept as the client&rsquo;s name.
                  </p>
                </>
              )}
            </div>

            {boxes.length > 1 && (
              <button
                type="button"
                className="btn jc-wide"
                onClick={() => setBoxes((cur) => cur.filter((_, n) => n !== i))}
              >
                Remove this box
              </button>
            )}
          </fieldset>
        );
      })}

      {ordersError && (
        <p className="dia-note">
          The orders could not be read, so none can be picked. You can still write
          the client&rsquo;s name. {ordersError}
        </p>
      )}

      {boxes.length < MAX_BOXES && (
        <button
          type="button"
          className="btn jc-wide"
          onClick={() => setBoxes((cur) => [...cur, blankBox(keys.current++)])}
        >
          Add another box
        </button>
      )}

      {total !== null && allCounted && (
        <p className={`jc-sum${sumSaid ? " off" : ""}`} aria-live="polite">
          {sumSaid || `The boxes add up to ${total} pieces, the same as the parcel.`}
        </p>
      )}

      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving
            ? "Saving…"
            : boxes.length === 1 ? "Save and print the card" : `Save and print ${boxes.length} cards`}
        </button>
      </div>
      {error && <p className="save-error" role="alert">{error}</p>}
      <p className="hint">
        {nextNo && <>The first card will be {nextNo}.<br /></>}
        One card is printed for each box.
        <br />
        The numbers, the time and your username are added by the portal.
      </p>
    </form>
  );
}
