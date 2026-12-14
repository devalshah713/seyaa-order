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
//
// A failed card does not hold its stock numbers. Those pieces come back from
// the manufacturer later as a new parcel with a new card, and that card must
// be able to take the same numbers.
export type JobCardStatus = "missing" | "ready" | "split" | "failed";

export const JOB_CARD_STATUSES: { value: JobCardStatus; label: string }[] = [
  { value: "missing", label: "Stock numbers missing" },
  { value: "ready", label: "Ready" },
  { value: "split", label: "QC split" },
  { value: "failed", label: "QC failed, back to manufacturer" },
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

// Corrections are allowed until QC has acted on the numbers. After that the
// numbers are what QC ticked, and changing them would change what was sent
// back.
export function stockNosEditable(c: Pick<JobCard, "status" | "stockNos">): boolean {
  const s = jobCardStatus(c);
  return s === "missing" || s === "ready";
}

export function canSplit(c: Pick<JobCard, "status" | "stockNos">): boolean {
  return jobCardStatus(c) === "ready";
}

export type QcFailure = { stockNo: string; reason: string };

export type JobCardEvent = { at: string; by: string } & (
  | { kind: "stock"; count: number; corrected: boolean }
  | { kind: "split"; failed: number; passed: number }
  | { kind: "failed"; failed: number }
  | { kind: "splitFrom"; failed: number }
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
export function readSplit(failedRaw: unknown, cardNos: string[]): SplitRead {
  const raw = Array.isArray(failedRaw) ? failedRaw : [];
  if (raw.length === 0) return { ok: false, error: "Tick the pieces that failed QC." };
  const onCard = new Map(cardNos.map((n) => [stockKey(n), n]));
  const failed: QcFailure[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const asked = typeof o.stockNo === "string" ? o.stockNo.trim() : "";
    const key = stockKey(asked);
    const no = onCard.get(key);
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
  };
}

// What the list is narrowed by. Text is matched against the card number, the
// manufacturer and the challan number; the date is the day it was received.
export type JobCardFilter = {
  q: string; date: string; priority: JobPriority | ""; status?: JobCardStatus | "";
};

// The list opens on this many and says so. A busy year is a few thousand
// cards, and handing the browser all of them is what made other lists time out.
export const JOB_CARD_LIST_CAP = 300;

export function readJobCardFilter(params: {
  q?: unknown; date?: unknown; priority?: unknown; status?: unknown;
}): JobCardFilter {
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const date =
    typeof params.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : "";
  const priority = isJobPriority(params.priority) ? params.priority : "";
  const status = isJobCardStatus(params.status) ? params.status : "";
  return { q, date, priority, status };
}

// The same narrowing as the database's, for the document path. Case is ignored
// the way SQLite's LIKE ignores it.
export function matchesJobCard(r: JobCardRow, f: JobCardFilter): boolean {
  if (f.priority && r.priority !== f.priority) return false;
  if (f.status && r.status !== f.status) return false;
  if (f.date && !r.receivedAt.startsWith(f.date)) return false;
  if (!f.q) return true;
  const q = f.q.toLowerCase();
  return [r.cardNo, r.mfg, r.challanNo].some((v) => v.toLowerCase().includes(q));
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
