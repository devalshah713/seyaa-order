// Inward job cards: one printed card for every box of a parcel from a
// manufacturer.
//
// A parcel arrives, the first team splits it into one to three boxes by
// priority, and each box gets a card that travels with it through the six
// departments. Every team counts the pieces against the number on the card
// before it takes the box, which is the whole point: today boxes skip steps
// and counts are not checked at handover.
//
// Its own book with its own numbers, JC/26-27/001, per financial year, one
// number per box. The boxes of one parcel take consecutive numbers in the same
// save, so a parcel's cards read as a run.
//
// Each card carries the parcel's details itself rather than pointing at a
// separate parcel record. A card is what gets printed, listed, searched and
// reprinted, and it has to be able to do all of that on its own; the parcel is
// only ever wanted as "its cards", which is the shared parcelId. A second
// record would be a second write in the save and a second place for the
// manufacturer or the challan number to disagree with the card on the box.
//
// Pure on purpose: no store, no session, no "server-only". The form and the
// route read the same rules from here, so the screen and the server cannot
// disagree about what is allowed.
import { pad, parseStockList, stockKey } from "./memoFormat";

// --- Numbering ---------------------------------------------------------------

export function jobCardNoFor(fy: string, seq: number): string {
  return `JC/${fy}/${pad(seq)}`;
}

export function jobCardIdFor(fy: string, seq: number): string {
  return `JC-${fy}-${pad(seq)}`;
}

// Its own key in the memo book's counter table. "J:" is used by nothing else:
// memos count under "26-27" and "G:", orders "O:", quotations "Q:", CAD "C:".
export function jobCardCounterKey(fy: string): string {
  return `J:${fy}`;
}

// --- Priority ----------------------------------------------------------------
//
// The office's own three words. Kept in the order a department works through
// boxes: urgent first, then medium, then low.
export type JobPriority = "urgent" | "medium" | "low";

export const JOB_PRIORITIES: { value: JobPriority; label: string }[] = [
  { value: "urgent", label: "Urgent" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

export function isJobPriority(v: unknown): v is JobPriority {
  return typeof v === "string" && JOB_PRIORITIES.some((p) => p.value === v);
}

export function priorityLabel(v: string | undefined): string {
  return JOB_PRIORITIES.find((p) => p.value === v)?.label || "";
}

// --- The card ----------------------------------------------------------------

export const MAX_BOXES = 3;

export type JobCard = {
  id: string; // URL-safe, e.g. "JC-26-27-001"
  cardNo: string; // printed, e.g. "JC/26-27/001"
  fy: string;
  seq: number;

  // The parcel this box came out of. Every box of one parcel shares it, and it
  // is how the whole parcel is printed again in one go.
  parcelId: string;
  mfg: string; // from the manufacturer list
  challanNo: string; // as typed
  receivedAt: string; // India time, "yyyy-mm-ddThh:mm"
  parcelPcs: number; // the whole parcel

  boxNo: number; // 1-based
  boxCount: number; // how many boxes the parcel was split into
  priority: JobPriority;
  pcs: number; // in this box

  // The client the box is for. Either an order picked from the portal, kept by
  // id with its number and what it is beside it so the card can say which
  // without reading the order, or a client name typed because there is no
  // order. Never both.
  orderId?: string;
  orderNo?: string;
  orderWhat?: string;
  client?: string;

  enteredBy: string;
  createdAt: string; // ISO
  updatedAt: string; // ISO

  // --- After data entry, and QC. All absent on a card nobody has touched
  // since it was printed, which reads as "Stock numbers missing".

  // Where the card stands. Absent on cards written before this existed; read
  // it through jobCardStatus(), never directly.
  status?: JobCardStatus;
  // One per piece in the box, spelt as the Stock Book spells them.
  stockNos?: string[];
  // Moves by one on every change, so a change made from a page that was
  // opened before somebody else's change can be refused instead of undoing it.
  rev?: number;
  // QC: the pieces that failed, each with why. On the card that went back to
  // the manufacturer, whether it was split off or failed whole.
  qcFailed?: QcFailure[];
  // On the box that kept its passed pieces: how many it held before QC, and
  // the card the failed ones moved to.
  receivedPcs?: number;
  splitTo?: { id: string; cardNo: string; pcs: number };
  // On the card made for the failed pieces: the box they came out of.
  splitFrom?: { id: string; cardNo: string };
  // The six departments, in order, each as it was marked done on the card's
  // page. Absent on a card nobody has marked a step on; read it through
  // stepsOf(), never directly.
  steps?: JobStep[];
  // Who did what after the card was made. Making it is enteredBy/createdAt.
  trail?: JobCardEvent[];
};

// --- Where a card stands -----------------------------------------------------
//
// missing  printed, but data entry has not written the stock numbers yet
// ready    every piece has its stock number
// split    QC failed some pieces; they moved to a card of their own
// failed   going back to the manufacturer: the card made for failed pieces,
//          or a box where every piece failed
// closed   step 6 done and the pieces reconciled; nothing more happens to it
//
// A failed card does not hold its stock numbers. Those pieces come back from
// the manufacturer later as a new parcel with a new card, and that card must
// be able to take the same numbers. A closed card does not hold them either:
// its pieces have gone to export or into stock.
//
// Which department a box is at is not this; it is the steps (below). The two
// are kept apart because a Worker still running the code before steps existed
// writes this field and knows nothing of steps.
export type JobCardStatus = "missing" | "ready" | "split" | "failed" | "closed";

export const JOB_CARD_STATUSES: { value: JobCardStatus; label: string }[] = [
  { value: "missing", label: "Stock numbers missing" },
  { value: "ready", label: "Ready" },
  { value: "split", label: "QC split" },
  { value: "failed", label: "QC failed, back to manufacturer" },
  { value: "closed", label: "Closed" },
];

export function isJobCardStatus(v: unknown): v is JobCardStatus {
  return typeof v === "string" && JOB_CARD_STATUSES.some((s) => s.value === v);
}

export function statusLabel(v: string | undefined): string {
  return JOB_CARD_STATUSES.find((s) => s.value === v)?.label || "";
}

export function jobCardStatus(c: Pick<JobCard, "status" | "stockNos">): JobCardStatus {
  if (isJobCardStatus(c.status)) return c.status;
  return c.stockNos && c.stockNos.length > 0 ? "ready" : "missing";
}

type StepView = Pick<JobCard, "status" | "stockNos" | "steps" | "splitFrom">;

// Corrections are allowed until QC has acted on the numbers. After that the
// numbers are what QC ticked, and changing them would change what was sent
// back.
export function stockNosEditable(c: StepView): boolean {
  const s = jobCardStatus(c);
  return (s === "missing" || s === "ready") && stepsOf(c).length < 5;
}

// The stock number box opens once the weight check is done: data entry is the
// second step, and nobody writes numbers for pieces that have not been
// weighed.
export function stockBoxOpen(c: StepView): boolean {
  return stockNosEditable(c) && stepsOf(c).length >= 1;
}

// QC is the fifth step: only once the four before it are done.
export function canSplit(c: StepView): boolean {
  return jobCardStatus(c) === "ready" && nextStep(c) === 5;
}

export type QcFailure = { stockNo: string; reason: string };

export type JobCardEvent = { at: string; by: string } & (
  | { kind: "stock"; count: number; corrected: boolean }
  | { kind: "split"; failed: number; passed: number }
  | { kind: "failed"; failed: number }
  | { kind: "splitFrom"; failed: number }
  | { kind: "passed"; passed: number }
  | { kind: "step"; step: number; counted: number; held: number; dest?: JobDest }
  | { kind: "undo"; step: number; reason: string }
);

// What the card prints in its "Client / order ref." box, and what the list
// shows and searches. A card made for failed pieces says where they came from
// first, because that is what the manufacturer's man needs to read.
export function jobCardRef(
  c: Pick<JobCard, "orderNo" | "orderWhat" | "client"> & { splitFrom?: { cardNo: string } }
): string {
  const own = c.orderNo
    ? c.orderWhat ? `${c.orderNo} · ${c.orderWhat}` : c.orderNo
    : (c.client || "").trim();
  if (!c.splitFrom?.cardNo) return own;
  return own ? `From ${c.splitFrom.cardNo} · ${own}` : `From ${c.splitFrom.cardNo}`;
}

// --- Stock numbers -----------------------------------------------------------
//
// What data entry writes, read the way memos read a pasted list: any mix of
// lines, commas and spaces, compared without case or punctuation (stockKey).
// Unlike a memo, a number written twice is a mistake to point at rather than
// to fold away, because the count has to match the box exactly.
export type StockNoRead =
  | { ok: true; nos: { asked: string; key: string }[] }
  | { ok: false; error: string; written: number };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function readStockNos(raw: unknown, pcs: number): StockNoRead {
  const text = typeof raw === "string" ? raw.slice(0, 20000) : "";
  // Split the same way parseStockList() does, but one entry per piece written,
  // so a repeat is still there to be found.
  const written = text
    .split(/[\s,;]+/)
    .flatMap((piece) => parseStockList(piece));
  if (written.length === 0) {
    return { ok: false, error: "Write the stock numbers, one for each piece in the box.", written: 0 };
  }

  const seen = new Set<string>();
  const twice: string[] = [];
  for (const n of written) {
    if (seen.has(n.key) && !twice.includes(n.asked)) twice.push(n.asked);
    seen.add(n.key);
  }
  if (twice.length) {
    return {
      ok: false,
      error: `Written twice: ${twice.join(", ")}. Each number goes in once.`,
      written: written.length,
    };
  }

  if (written.length < pcs) {
    return {
      ok: false,
      error: `The box has ${pcs} pieces but ${written.length} numbers are written. ${plural(pcs - written.length, "number is", "numbers are")} missing.`,
      written: written.length,
    };
  }
  if (written.length > pcs) {
    return {
      ok: false,
      error: `The box has ${pcs} pieces but ${written.length} numbers are written. That is ${plural(written.length - pcs, "number", "numbers")} too many.`,
      written: written.length,
    };
  }
  return { ok: true, nos: written };
}

// The Stock Book's answer, said plainly. Every missing number is named, so
// nobody has to find them one save at a time.
export function notInStockBook(missing: string[]): string {
  return missing.length === 1
    ? `${missing[0]} is not in the Stock Book. Check the number, or take the piece into the Stock Book first.`
    : `These are not in the Stock Book: ${missing.join(", ")}. Check the numbers, or take the pieces into the Stock Book first.`;
}

// Numbers another open card already holds, named with that card.
export function heldElsewhere(clashes: { stockNo: string; cardNo: string }[]): string {
  const byCard = new Map<string, string[]>();
  for (const c of clashes) byCard.set(c.cardNo, [...(byCard.get(c.cardNo) || []), c.stockNo]);
  const parts = [...byCard].map(([card, nos]) => `${nos.join(", ")} ${nos.length === 1 ? "is" : "are"} on ${card}`);
  return `${parts.join(". ")}. A piece can be on one open job card only.`;
}

// --- QC ----------------------------------------------------------------------

export const MAX_REASON = 80;

export type SplitRead =
  | { ok: true; failed: QcFailure[]; passed: string[] }
  | { ok: false; error: string };

// The pieces QC ticked as failed, each with its reason, checked against the
// numbers on the card as it stands. `failed` is what was sent: a list of
// { stockNo, reason }.
//
// `held` are the card's held pieces: not in the box, so not QC's to tick, and
// said so rather than "not on this card".
export function readSplit(
  failedRaw: unknown,
  cardNos: string[],
  held: { stockNo?: string; step: number }[] = []
): SplitRead {
  const raw = Array.isArray(failedRaw) ? failedRaw : [];
  if (raw.length === 0) return { ok: false, error: "Tick the pieces that failed QC." };
  const onCard = new Map(cardNos.map((n) => [stockKey(n), n]));
  const heldAt = new Map(held.filter((h) => h.stockNo).map((h) => [stockKey(h.stockNo!), h]));
  const failed: QcFailure[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const asked = typeof o.stockNo === "string" ? o.stockNo.trim() : "";
    const key = stockKey(asked);
    const no = onCard.get(key);
    const h = heldAt.get(key);
    if (!no && h) {
      return { ok: false, error: `${h.stockNo} is held, at ${stepLabel(h.step)}. It is not in the box for QC.` };
    }
    if (!no) return { ok: false, error: `${asked || "A ticked piece"} is not on this card.` };
    if (seen.has(key)) return { ok: false, error: `${no} is ticked twice.` };
    seen.add(key);
    const reason = typeof o.reason === "string" ? o.reason.trim() : "";
    if (!reason) return { ok: false, error: `Write why ${no} failed.` };
    if (reason.length > MAX_REASON) {
      return { ok: false, error: `The reason for ${no} is too long. Keep it under ${MAX_REASON} letters.` };
    }
    failed.push({ stockNo: no, reason });
  }
  const passed = cardNos.filter((n) => !seen.has(stockKey(n)));
  return { ok: true, failed, passed };
}

// --- The six steps -----------------------------------------------------------
//
// The printed card stays the physical record, signed by hand. The same six
// rows are also marked done on the card's page, in order, and the portal
// writes who and when itself.
//
// At every step the person counts the box. A piece with a problem is taken out
// and noted as held, with why; the rest of the box moves on. So the pieces a
// step should find are the box's pieces less every piece held at an earlier
// step, and what it counts plus what it holds must come to exactly that.
// QC is the one step that takes pieces off the card instead (see readSplit):
// after a split the box's pieces are the passed ones plus those held.
export const JOB_STEPS = [
  { no: 1, label: "Weight check" },
  { no: 2, label: "Data entry" },
  { no: 3, label: "Gold check" },
  { no: 4, label: "Photo shoot" },
  { no: 5, label: "QC" },
  { no: 6, label: "Export or Stock" },
] as const;

export const STEP_COUNT = 6;
export const DATA_ENTRY = 2;
export const QC_STEP = 5;
export const LAST_STEP = 6;

export function stepLabel(no: number): string {
  return JOB_STEPS.find((s) => s.no === no)?.label || `Step ${no}`;
}

export type JobDest = "export" | "stock";

export function isJobDest(v: unknown): v is JobDest {
  return v === "export" || v === "stock";
}

export function destLabel(v: string | undefined): string {
  return v === "export" ? "Export" : v === "stock" ? "Stock" : "";
}

// A piece taken out of the box. Before data entry there are no stock numbers,
// so it is described in words (`what`, a tag or design number). From data
// entry on it is one of the card's stock numbers, kept in `stockNo` as well,
// and it stays on the card's list of numbers marked as held.
export type HeldPiece = { what: string; stockNo?: string; reason: string };

export type JobStep = {
  step: number; // 1 to 6
  counted: number; // at step 6, the pieces sent
  held: HeldPiece[]; // held at this step
  remarks?: string;
  dest?: JobDest; // step 6 only
  failed?: number; // step 5 only: the pieces QC sent back
  by: string;
  at: string; // ISO
  // Done before the portal kept steps, so who and when are not known.
  legacy?: boolean;
};

// The steps done, in order.
//
// A card QC split, or failed whole, before steps were kept on the page has
// been through QC on paper, so steps 1 to 5 read as done before step tracking
// and the box carries on at step 6. The same is true of a card a Worker still
// on the old code splits during a deploy: whatever steps were marked stand,
// and the rest up to QC are filled in the same way. Nothing is written by
// reading; the filled-in steps are saved only with the next real step.
//
// The card made for failed pieces is not tracked: it goes back.
export function stepsOf(c: StepView): JobStep[] {
  const own = Array.isArray(c.steps) ? c.steps : [];
  const s = jobCardStatus(c);
  if (c.splitFrom || !(s === "split" || s === "failed") || own.length >= QC_STEP) return own;
  const filled: JobStep[] = [];
  for (let no = own.length + 1; no <= QC_STEP; no++) {
    filled.push({ step: no, counted: 0, held: [], by: "", at: "", legacy: true });
  }
  return [...own, ...filled];
}

// The step to do next, or null when the card goes no further.
export function nextStep(c: StepView): number | null {
  const s = jobCardStatus(c);
  if (s === "failed" || s === "closed" || c.splitFrom) return null;
  const done = stepsOf(c).length;
  return done >= STEP_COUNT ? null : done + 1;
}

export function allHeld(c: StepView): (HeldPiece & { step: number })[] {
  return stepsOf(c).flatMap((st) => (st.held || []).map((h) => ({ ...h, step: st.step })));
}

// What a step should find in the box: its pieces less every piece held so far.
// `pcs` is already less the pieces QC split off.
export function expectedPcs(c: StepView & Pick<JobCard, "pcs">): number {
  return c.pcs - allHeld(c).length;
}

// How many stock numbers the card should carry: one per piece, less the pieces
// held before data entry, which were described in words and never numbered.
export function stockCountWanted(c: StepView & Pick<JobCard, "pcs">): number {
  return c.pcs - allHeld(c).filter((h) => !h.stockNo).length;
}

// The numbers of the pieces still in the box: the card's numbers less those
// held. QC ticks from these, and a piece is held from these.
export function inBoxNos(c: StepView): string[] {
  const held = new Set(allHeld(c).filter((h) => h.stockNo).map((h) => stockKey(h.stockNo!)));
  return (c.stockNos || []).filter((n) => !held.has(stockKey(n)));
}

// --- Where a box is, for the list --------------------------------------------
//
// Worked out from two columns the list already reads, status and the number of
// steps done, so the list never opens a card. A split card is always at step 6
// whatever the count says: a card split before steps were kept has none.
export type JobDept = "s1" | "s2" | "s3" | "s4" | "s5" | "s6" | "closed" | "failed";

export const JOB_DEPTS: { value: JobDept; label: string }[] = [
  ...JOB_STEPS.map((s) => ({ value: `s${s.no}` as JobDept, label: `At ${s.label}` })),
  { value: "closed", label: "Closed" },
  { value: "failed", label: "QC failed, back to manufacturer" },
];

export function isJobDept(v: unknown): v is JobDept {
  return typeof v === "string" && JOB_DEPTS.some((d) => d.value === v);
}

export function deptLabel(v: string | undefined): string {
  return JOB_DEPTS.find((d) => d.value === v)?.label || "";
}

export function deptOf(status: JobCardStatus, stepsDone: number): JobDept {
  if (status === "failed") return "failed";
  if (status === "closed") return "closed";
  if (status === "split") return "s6";
  return `s${Math.min(Math.max(stepsDone, 0), STEP_COUNT - 1) + 1}` as JobDept;
}

export function jobCardDept(c: StepView): JobDept {
  return deptOf(jobCardStatus(c), stepsOf(c).length);
}

// Open: still moving through the steps. Closed: finished with here, whether
// it reconciled at step 6 or went back to the manufacturer.
export type JobState = "open" | "closed";

export const JOB_STATES: { value: JobState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed or sent back" },
];

export function isJobState(v: unknown): v is JobState {
  return v === "open" || v === "closed";
}

export function isOpenStatus(s: JobCardStatus): boolean {
  return s !== "closed" && s !== "failed";
}

// --- Reading a step that was sent ---------------------------------------------

export const MAX_REMARKS = 120;
export const MAX_HELD_WHAT = 60;

const pcsWord = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;

// A count of pieces: a whole number, nought allowed (every piece may be held).
function countOf(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n <= 100000 ? n : null;
}

export type StepRead =
  | { ok: true; step: Omit<JobStep, "by" | "at"> }
  | { ok: false; error: string };

// One step as sent, checked against the card as it stands: the order, the
// count, the held pieces and, for data entry, the stock numbers. The page asks
// the same question as the person types, so it and the server cannot
// disagree. QC is not read here; it has its own screen (readSplit).
//
// `body`: { step, counted, held: [{ what | stockNo, reason }], remarks, dest }
export function readStep(
  c: StepView & Pick<JobCard, "pcs">,
  body: Record<string, unknown>
): StepRead {
  const status = jobCardStatus(c);
  if (status === "failed") {
    return { ok: false, error: "This card failed QC and is going back to the manufacturer. It goes no further." };
  }
  if (status === "closed") return { ok: false, error: "This card is closed. Nothing more can be marked on it." };
  const next = nextStep(c);
  if (next === null) return { ok: false, error: "This card goes no further." };

  const no = typeof body.step === "number" ? body.step : Number(body.step);
  if (!Number.isInteger(no) || no < 1 || no > STEP_COUNT) return { ok: false, error: "Choose a step." };
  if (no < next) return { ok: false, error: `${stepLabel(no)} is already done.` };
  if (no > next) {
    return { ok: false, error: `${stepLabel(next)} has to be done first. Steps go in order and none can be skipped.` };
  }
  if (no === QC_STEP) {
    return { ok: false, error: "QC is marked done by recording the QC result." };
  }

  // Data entry is done when the numbers are on the card and their count is
  // the box as it now is.
  if (no === DATA_ENTRY) {
    const problem = dataEntryProblem(c);
    if (problem) return { ok: false, error: problem };
  }

  const counted = countOf(body.counted);
  if (counted === null) {
    return {
      ok: false,
      error: no === LAST_STEP
        ? "Enter the pieces sent as a whole number."
        : "Enter the pieces counted as a whole number.",
    };
  }

  const dest = no === LAST_STEP ? body.dest : undefined;
  if (no === LAST_STEP && !isJobDest(dest)) return { ok: false, error: "Choose Export or Stock." };

  // The held pieces: words before data entry, a stock number from it on.
  const raw = Array.isArray(body.held) ? body.held : [];
  if (raw.length > 100) return { ok: false, error: "Too many held pieces." };
  const free = inBoxNos(c);
  const onCard = new Map(free.map((n) => [stockKey(n), n]));
  const heldBefore = new Map(
    allHeld(c).filter((h) => h.stockNo).map((h) => [stockKey(h.stockNo!), h.step])
  );
  const seen = new Set<string>();
  const held: HeldPiece[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = (raw[i] && typeof raw[i] === "object" ? raw[i] : {}) as Record<string, unknown>;
    const reason = typeof o.reason === "string" ? o.reason.trim() : "";
    if (no < DATA_ENTRY) {
      const what = typeof o.what === "string" ? o.what.trim() : "";
      if (!what) return { ok: false, error: `Held piece ${i + 1}: write its tag or design no.` };
      if (what.length > MAX_HELD_WHAT) {
        return { ok: false, error: `Held piece ${i + 1}: the tag or design no. is too long.` };
      }
      if (!reason) return { ok: false, error: `Write why ${what} is held.` };
      if (reason.length > MAX_REASON) {
        return { ok: false, error: `The reason for ${what} is too long. Keep it under ${MAX_REASON} letters.` };
      }
      held.push({ what, reason });
      continue;
    }
    const asked = typeof o.stockNo === "string" ? o.stockNo.trim() : "";
    if (!asked) return { ok: false, error: `Held piece ${i + 1}: choose its stock number.` };
    const key = stockKey(asked);
    const was = heldBefore.get(key);
    if (was) return { ok: false, error: `${asked} is already held, at ${stepLabel(was)}.` };
    const n = onCard.get(key);
    if (!n) return { ok: false, error: `${asked} is not on this card.` };
    if (seen.has(key)) return { ok: false, error: `${n} is held twice.` };
    seen.add(key);
    if (!reason) return { ok: false, error: `Write why ${n} is held.` };
    if (reason.length > MAX_REASON) {
      return { ok: false, error: `The reason for ${n} is too long. Keep it under ${MAX_REASON} letters.` };
    }
    held.push({ what: n, stockNo: n, reason });
  }

  const remarks = typeof body.remarks === "string" ? body.remarks.trim() : "";
  if (remarks.length > MAX_REMARKS) {
    return { ok: false, error: `The remarks are too long. Keep them under ${MAX_REMARKS} letters.` };
  }

  const off = countProblem(c, no, counted, held.length);
  if (off) return { ok: false, error: off };

  return {
    ok: true,
    step: {
      step: no, counted, held,
      ...(remarks ? { remarks } : {}),
      ...(no === LAST_STEP ? { dest: dest as JobDest } : {}),
    },
  };
}

// Why data entry cannot be marked done yet, or "": the numbers have to be on
// the card, one for each piece now in the box.
export function dataEntryProblem(c: StepView & Pick<JobCard, "pcs">): string {
  const have = (c.stockNos || []).length;
  const want = stockCountWanted(c);
  if (have === 0) return "Save the stock numbers first.";
  if (have !== want) {
    return `The box has ${pcsWord(want)} now, but ${have} stock numbers are saved. Correct the stock numbers first.`;
  }
  return "";
}

// The count rule, said plainly with how far out it is. At step 6 it is the
// card's reconciliation: sent plus every piece held must be the box.
export function countProblem(
  c: StepView & Pick<JobCard, "pcs">,
  no: number,
  counted: number,
  heldNow: number
): string {
  const want = expectedPcs(c);
  const got = counted + heldNow;
  if (got === want) return "";
  const d = Math.abs(want - got);
  if (no === LAST_STEP) {
    const heldAll = allHeld(c).length + heldNow;
    return got < want
      ? `The box has ${pcsWord(c.pcs)}. ${counted} sent and ${heldAll} held makes ${counted + heldAll}. ${pcsWord(d)} not accounted for, so the card cannot close.`
      : `The box has ${pcsWord(c.pcs)}. ${counted} sent and ${heldAll} held makes ${counted + heldAll}. That is ${pcsWord(d)} too many, so the card cannot close.`;
  }
  return got < want
    ? `The box should have ${pcsWord(want)} here. ${counted} counted and ${heldNow} held makes ${got}. That is ${pcsWord(d)} short.`
    : `The box should have ${pcsWord(want)} here. ${counted} counted and ${heldNow} held makes ${got}. That is ${pcsWord(d)} too many.`;
}

// --- Undoing a step -----------------------------------------------------------
//
// An admin may take back the last step done on an open card, with a reason.
// Not a step done before step tracking, which nobody here recorded, and not a
// QC that moved pieces to a card of their own: that card may already be
// printed and in a box going back.
export type UndoRead = { ok: true; step: number; reason: string } | { ok: false; error: string };

// Why the last step cannot be undone, or "" when it can.
export function undoProblem(c: StepView): string {
  const status = jobCardStatus(c);
  if (status === "closed") return "This card is closed. A step on a closed card cannot be undone.";
  if (status === "failed" || c.splitFrom) {
    return "This card is going back to the manufacturer. Its steps cannot be undone.";
  }
  const steps = stepsOf(c);
  const last = steps[steps.length - 1];
  if (!last) return "No step has been marked done yet.";
  if (last.legacy) return `${stepLabel(last.step)} was recorded before step tracking. It cannot be undone here.`;
  if (last.step === QC_STEP && status === "split") {
    return "QC moved the failed pieces to a card of their own. That cannot be undone here.";
  }
  return "";
}

export function readUndo(c: StepView, body: Record<string, unknown>): UndoRead {
  const problem = undoProblem(c);
  if (problem) return { ok: false, error: problem };
  const steps = stepsOf(c);
  const last = steps[steps.length - 1];
  const asked = typeof body.step === "number" ? body.step : Number(body.step);
  if (asked !== last.step) {
    return { ok: false, error: `Only the last step done can be undone. That is ${stepLabel(last.step)}.` };
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) return { ok: false, error: "Write why the step is being undone." };
  if (reason.length > MAX_REMARKS) {
    return { ok: false, error: `The reason is too long. Keep it under ${MAX_REMARKS} letters.` };
  }
  return { ok: true, step: last.step, reason };
}

// --- The list ----------------------------------------------------------------
//
// What the list shows and nothing more. The order id is the one field kept
// beside the printed reference, so a row can link to the order it is for.
export type JobCardRow = Pick<
  JobCard,
  | "id" | "cardNo" | "parcelId" | "mfg" | "challanNo" | "receivedAt" | "parcelPcs"
  | "boxNo" | "boxCount" | "priority" | "pcs" | "orderId" | "enteredBy" | "createdAt"
> & {
  ref: string;
  status: JobCardStatus;
  // The card number the failed pieces came out of, or blank.
  splitFrom: string;
  // Where the box is: the next step, closed, or gone back.
  dept: JobDept;
};

export function jobCardRowOf(c: JobCard): JobCardRow {
  return {
    id: c.id,
    cardNo: c.cardNo,
    parcelId: c.parcelId,
    mfg: c.mfg,
    challanNo: c.challanNo,
    receivedAt: c.receivedAt,
    parcelPcs: c.parcelPcs,
    boxNo: c.boxNo,
    boxCount: c.boxCount,
    priority: c.priority,
    pcs: c.pcs,
    orderId: c.orderId || "",
    enteredBy: c.enteredBy,
    createdAt: c.createdAt,
    ref: jobCardRef(c),
    status: jobCardStatus(c),
    splitFrom: c.splitFrom?.cardNo || "",
    dept: jobCardDept(c),
  };
}

// What the list is narrowed by. Text is matched against the card number, the
// manufacturer and the challan number; the date is the day it was received.
export type JobCardFilter = {
  q: string; date: string; priority: JobPriority | ""; status?: JobCardStatus | "";
  dept?: JobDept | ""; state?: JobState | "";
};

// The list opens on this many and says so. A busy year is a few thousand
// cards, and handing the browser all of them is what made other lists time out.
export const JOB_CARD_LIST_CAP = 300;

export function readJobCardFilter(params: {
  q?: unknown; date?: unknown; priority?: unknown; status?: unknown; dept?: unknown; state?: unknown;
}): JobCardFilter {
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const date =
    typeof params.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : "";
  const priority = isJobPriority(params.priority) ? params.priority : "";
  const status = isJobCardStatus(params.status) ? params.status : "";
  const dept = isJobDept(params.dept) ? params.dept : "";
  const state = isJobState(params.state) ? params.state : "";
  return { q, date, priority, status, dept, state };
}

// The same narrowing as the database's, for the document path. Case is ignored
// the way SQLite's LIKE ignores it.
export function matchesJobCard(r: JobCardRow, f: JobCardFilter): boolean {
  if (f.priority && r.priority !== f.priority) return false;
  if (f.status && r.status !== f.status) return false;
  if (f.dept && r.dept !== f.dept) return false;
  if (f.state && isOpenStatus(r.status) !== (f.state === "open")) return false;
  if (f.date && !r.receivedAt.startsWith(f.date)) return false;
  if (!f.q) return true;
  const q = f.q.toLowerCase();
  return [r.cardNo, r.mfg, r.challanNo].some((v) => v.toLowerCase().includes(q));
}

// The order the list reads in, the same as the database's. Open boxes first,
// urgent before medium before low, and the one waiting longest first within
// each, because that is the order every department takes them. Then the
// cards finished with, newest first.
const PRIORITY_RANK: Record<string, number> = { urgent: 0, medium: 1, low: 2 };

export function compareJobCardRows(a: JobCardRow, b: JobCardRow): number {
  const ao = isOpenStatus(a.status), bo = isOpenStatus(b.status);
  if (ao !== bo) return ao ? -1 : 1;
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  if (ao) {
    const pr = (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3);
    if (pr) return pr;
    const rc = cmp(a.receivedAt, b.receivedAt) || cmp(a.createdAt, b.createdAt);
    if (rc) return rc;
  } else {
    const nc = cmp(b.createdAt, a.createdAt);
    if (nc) return nc;
  }
  return cmp(a.parcelId, b.parcelId) || a.boxNo - b.boxNo;
}

// --- India time --------------------------------------------------------------
//
// The office is in India and so is every clock it reads. The server runs on
// UTC, so "now" is worked out at India's fixed offset rather than taken from
// whichever machine happens to answer.
const IST_MS = 5.5 * 60 * 60 * 1000;

export function indiaNowInput(now: Date = new Date()): string {
  const d = new Date(now.getTime() + IST_MS);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}` +
    `T${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}`
  );
}

// The same, for a moment stored as an ISO time: when something was done.
export function formatMoment(iso: string): string {
  const t = new Date(iso);
  return isNaN(t.getTime()) ? iso || "" : formatReceived(indiaNowInput(t));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "14 Dec 2026, 3:05 pm". Read straight off the stored text, so it prints the
// time that was written and never shifts with the zone of the screen.
export function formatReceived(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v || "");
  if (!m) return v || "";
  const h = Number(m[4]);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}, ${hour}:${m[5]} ${h < 12 ? "am" : "pm"}`;
}

function isRealMoment(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return (
    t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d &&
    h < 24 && mi < 60 && y >= 2020
  );
}

// --- Reading what was sent ---------------------------------------------------

export type BoxInput = {
  priority: JobPriority;
  pcs: number;
  orderId: string; // picked from the portal's orders, or blank
  client: string; // typed, or blank
};

export type ParcelInput = {
  mfg: string;
  challanNo: string;
  receivedAt: string;
  parcelPcs: number;
  boxes: BoxInput[];
};

// A whole number of at least one, or nothing. "12" and 12 are both twelve; 12.5,
// "12 pcs", 0 and a minus are not a count of pieces.
export function wholePieces(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 100000 ? n : null;
}

// "Box 2", or just "The box" when there is only one, so the message reads the
// way the person sees the form.
function boxName(i: number, count: number): string {
  return count === 1 ? "the box" : `box ${i + 1}`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The sum rule, said plainly with how far out it is.
export function sumProblem(parcelPcs: number, boxPcs: number[]): string {
  const sum = boxPcs.reduce((n, p) => n + p, 0);
  if (sum === parcelPcs) return "";
  const off = Math.abs(parcelPcs - sum);
  const pieces = `${off} ${off === 1 ? "piece" : "pieces"}`;
  return sum < parcelPcs
    ? `The boxes add up to ${sum} pieces, but the parcel has ${parcelPcs}. ${pieces} not in any box.`
    : `The boxes add up to ${sum} pieces, but the parcel has only ${parcelPcs}. That is ${pieces} too many.`;
}

// Everything checked, here, for both the form and the server. The form can be
// bypassed, so the server asks the same questions again of what arrives.
//
// `mfgs` is the manufacturer list as it stands. A list that could not be read
// is never passed in as empty: the caller says so instead.
export function readParcel(
  body: Record<string, unknown>,
  lists: { mfgs: string[] }
): { ok: true; parcel: ParcelInput } | { ok: false; error: string } {
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

  const mfg = str(body.mfg);
  if (!mfg) return { ok: false, error: "Choose the manufacturer." };
  if (!lists.mfgs.includes(mfg)) return { ok: false, error: "Choose the manufacturer from the list." };

  const challanNo = str(body.challanNo).slice(0, 60);
  if (!challanNo) return { ok: false, error: "Write the challan or invoice number." };

  const receivedAt = str(body.receivedAt);
  if (!isRealMoment(receivedAt)) {
    return { ok: false, error: "Enter the date and time the parcel was received." };
  }

  const parcelPcs = wholePieces(body.parcelPcs);
  if (parcelPcs === null) {
    return { ok: false, error: "Enter the total pieces in the parcel as a whole number, 1 or more." };
  }

  const raw = Array.isArray(body.boxes) ? body.boxes : null;
  if (!raw || raw.length === 0) return { ok: false, error: "Add at least one box." };
  if (raw.length > MAX_BOXES) return { ok: false, error: `A parcel can be split into ${MAX_BOXES} boxes at most.` };

  const boxes: BoxInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = (raw[i] && typeof raw[i] === "object" ? raw[i] : {}) as Record<string, unknown>;
    const name = boxName(i, raw.length);
    if (!isJobPriority(b.priority)) return { ok: false, error: `Choose the priority for ${name}.` };
    const pcs = wholePieces(b.pcs);
    if (pcs === null) {
      return { ok: false, error: `${cap(name)}: enter the pieces as a whole number, 1 or more.` };
    }
    const orderId = str(b.orderId).slice(0, 60);
    const client = orderId ? "" : str(b.client).slice(0, 80);
    if (b.priority === "urgent" && !orderId && !client) {
      return {
        ok: false,
        error: `${cap(name)} is urgent, so it needs a client. Pick the order, or write the client's name.`,
      };
    }
    boxes.push({ priority: b.priority, pcs, orderId, client });
  }

  const off = sumProblem(parcelPcs, boxes.map((b) => b.pcs));
  if (off) return { ok: false, error: off };

  return { ok: true, parcel: { mfg, challanNo, receivedAt, parcelPcs, boxes } };
}

// --- Orders, for the picker --------------------------------------------------
//
// The few fields an order is picked by: its number, what is being made and for
// whom. Never the order whole.
export type OrderRef = { id: string; orderNo: string; customer: string; productName: string };

export function orderWhatOf(o: Pick<OrderRef, "customer" | "productName">): string {
  return [o.productName, o.customer].map((s) => (s || "").trim()).filter(Boolean).join(" · ");
}

export function searchOrderRefs(refs: OrderRef[], needle: string, max = 8): OrderRef[] {
  const q = needle.trim().toLowerCase();
  if (!q) return [];
  return refs
    .filter((o) =>
      [o.orderNo, o.customer, o.productName].some((v) => (v || "").toLowerCase().includes(q))
    )
    .slice(0, max);
}
