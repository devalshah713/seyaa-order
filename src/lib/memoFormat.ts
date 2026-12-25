// Pure helpers shared by both client (form preview) and server (store, views).
// No server-only imports here so it can be bundled either side.
import { GOLD_PURITIES } from "./pdConfig";

// The Type dropdown on a new memo. New entries go on the end: the order is what
// staff reach for by position, so inserting in the middle moves every option
// below it under a hand that already knows where it was.
export const JEWELLERY_TYPES = [
  "Ring",
  "Earrings",
  "Pendant",
  "Pendant With Chain",
  "Bracelet",
  "Necklace",
  "Necklace Set",
  "Plain Gold Chain",
] as const;

export const PURPOSES = ["Sell", "Memo", "Repair", "Export"] as const;

// Two kinds of memo share one layout, terms and signature block. Jewellery
// moves as counted pieces with stock numbers; gold moves as weight at a purity,
// out to a factory and back again.
export type MemoKind = "jewellery" | "gold";

export const GOLD_PURPOSES = ["Issue to Factory", "Receipt from Factory"] as const;

// Common shapes sent out for casting or manufacturing. Free text is allowed
// too — this is only to save typing the usual ones.
export const GOLD_FORMS = [
  "Fine Gold Bar",
  "Casting Grain",
  "Sheet",
  "Wire",
  "Scrap / Old Gold",
  "Findings",
  "Finished Casting",
] as const;

export const COMPANY = {
  name: "Seyaa Solitaire",
  tagline: "Fine Diamond Jewellery",
  address:
    "DE-8082, Bharat Diamond Bourse, Bandra Kurla Complex, Bandra East, Mumbai – 400051",
};

export function pad(n: number, width = 3): string {
  let s = String(n);
  while (s.length < width) s = "0" + s;
  return s;
}

// Indian fiscal year (April–March) as "26-27" from a yyyy-mm-dd string.
export function fyFromInput(dateInput: string): string {
  const d = parseInput(dateInput);
  const y = d.getFullYear();
  const start = d.getMonth() >= 3 ? y : y - 1; // April = month 3
  return String(start).slice(2) + "-" + String(start + 1).slice(2);
}

export function memoNoFor(fy: string, seq: number): string {
  return `SS/${fy}/${pad(seq)}`;
}

export function memoIdFor(fy: string, seq: number): string {
  return `SS-${fy}-${pad(seq)}`;
}

// Gold runs its own book: SG/26-27/001 alongside SS/26-27/001, so the two
// sequences stay independent and separately auditable.
export function goldMemoNoFor(fy: string, seq: number): string {
  return `SG/${fy}/${pad(seq)}`;
}

export function goldMemoIdFor(fy: string, seq: number): string {
  return `SG-${fy}-${pad(seq)}`;
}

export function memoNoForKind(kind: MemoKind, fy: string, seq: number): string {
  return kind === "gold" ? goldMemoNoFor(fy, seq) : memoNoFor(fy, seq);
}

export function memoIdForKind(kind: MemoKind, fy: string, seq: number): string {
  return kind === "gold" ? goldMemoIdFor(fy, seq) : memoIdFor(fy, seq);
}

// Counter key for a kind. Jewellery keeps the bare fiscal year it has always
// used so existing numbering is untouched; gold gets its own namespace.
export function counterKey(kind: MemoKind, fy: string): string {
  return kind === "gold" ? `G:${fy}` : fy;
}

// Touch is written either as a percentage (91.60) or per mille (916). Accept
// both: anything above 100 is read as per mille.
export function normalizeTouch(raw: string | number): number {
  const n = typeof raw === "number" ? raw : parseFloat(String(raw).replace(/[^0-9.]/g, ""));
  if (!isFinite(n) || n <= 0) return 0;
  return n > 100 ? n / 10 : n;
}

export function parseWeight(raw: string | number): number {
  const n = typeof raw === "number" ? raw : parseFloat(String(raw).replace(/[^0-9.]/g, ""));
  return isFinite(n) && n > 0 ? n : 0;
}

// Fine (pure) weight = gross x touch. Rounded to milligrams, which is the
// finest a trade scale reads.
export function fineWeight(gross: string | number, touch: string | number): number {
  const g = parseWeight(gross);
  const t = normalizeTouch(touch);
  if (!g || !t) return 0;
  return Math.round(((g * t) / 100) * 1000) / 1000;
}

// Weights print to 3 decimals; blank rather than "0.000" when empty.
export function fmtWeight(n: number): string {
  return n > 0 ? n.toFixed(3) : "";
}

export function fmtTouch(n: number): string {
  return n > 0 ? n.toFixed(2) : "";
}

// Parse a yyyy-mm-dd input into a local Date (falls back to today).
export function parseInput(dateInput: string): Date {
  if (dateInput) {
    const p = dateInput.split("-");
    if (p.length === 3) return new Date(+p[0], +p[1] - 1, +p[2]);
  }
  return new Date();
}

export function todayInput(): string {
  const d = new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2);
}

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
export function formatDate(dateInput: string): string {
  const d = parseInput(dateInput);
  return pad(d.getDate(), 2) + " " + MONTHS[d.getMonth()] + " " + d.getFullYear();
}

// ---------------------------------------------------------------------------
// Parties
//
// The people and firms goods are issued to. Kept as a controlled list because
// free text produced "Ghanshyam bhai" and "Ghamshyam bhai" as separate parties,
// which makes a ledger impossible to total honestly. Admins curate the list;
// everyone else picks from it.
// ---------------------------------------------------------------------------

// The controlled lists — every set of names staff may choose from but not
// invent. They are all the same shape, so they are all one thing with a kind
// rather than six separate stores and six separate admin screens.
//
// A party saved before kinds existed has none, and is a memo party.
export type PartyKind =
  | "party" | "mfg" | "category" | "subCategory" | "subSubCategory" | "type"
  | "qcCheck";

export type Party = {
  id: string;
  name: string;
  kind?: PartyKind;
  // The entry this one sits under, for the lists that are a tree rather than a
  // flat set: a sub-category belongs to a category, a sub-sub to a sub. Held by
  // id so renaming a parent keeps its children.
  parentId?: string;
  // The short form this level contributes to a design number — BR for Bracelet,
  // TN for Tennis. Only the three category levels use one.
  code?: string;
  createdAt: string;
  createdBy: string;
};

// `parent` is the list an entry hangs off. Three of these are one chain —
// Bracelet, then Tennis Bracelet, then All Mix Fancy — so choosing a category
// on a PD sheet narrows what the next box offers.
export const PARTY_KINDS: {
  key: PartyKind; label: string; noun: string; blurb: string;
  parent?: PartyKind;
}[] = [
  { key: "party", label: "Memo parties", noun: "party",
    blurb: "Who a memo can be issued to." },
  { key: "mfg", label: "Manufacturers", noun: "manufacturer",
    blurb: "Who a PD sheet can be assigned to." },
  { key: "category", label: "Categories", noun: "category",
    blurb: "The top of the chain on a PD sheet — Bracelet, Necklace, Ring." },
  { key: "subCategory", label: "Sub-categories", noun: "sub-category",
    parent: "category",
    blurb: "Under a category: Bracelet → Tennis Bracelet. Only the ones under the chosen category are offered." },
  { key: "subSubCategory", label: "Sub-sub-categories", noun: "sub-sub-category",
    parent: "subCategory",
    blurb: "Under a sub-category: Tennis Bracelet → All Mix Fancy (AMF)." },
  { key: "type", label: "Types", noun: "type",
    blurb: "The Type box on a PD sheet." },
  // Per category, because a bracelet is not checked for its ring size and a
  // ring is not checked for its length. Most of the checks repeat across
  // categories; each category still keeps its own list of them.
  { key: "qcCheck", label: "QC checks", noun: "QC check",
    parent: "category",
    blurb: "What a piece of this category is checked for. Only these appear when it is QC'd." },
];

export const parentKindOf = (kind: PartyKind): PartyKind | undefined =>
  PARTY_KINDS.find((k) => k.key === kind)?.parent;

// The lists whose entries carry a code, because they are the ones a design
// number is built out of.
export const CODED_KINDS: PartyKind[] = ["category", "subCategory", "subSubCategory"];
export const hasCode = (kind: PartyKind) => CODED_KINDS.includes(kind);

// A code is written as it prints: no spaces, no punctuation, upper case.
export function normalizeCode(raw: string): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Seyaa's own shorthand, so adding "Bracelet" offers "BR" rather than leaving
// somebody to remember it. Only a suggestion — the box is typed into freely.
const KNOWN_CODES: Record<string, string> = {
  necklace: "NK", bracelet: "BR", earrings: "ER", earring: "ER",
  pendant: "PEND", ring: "RG", bangle: "BN", chain: "CH",
  "straight line": "SL", "all mix fancy": "AMF", hoops: "HP", hoop: "HP",
  "hip hop": "HIP", fancy: "FN", solitaire: "SLT", studs: "STUD", stud: "STUD",
  korean: "KO", tennis: "TN", oval: "OV", pear: "PE", marquise: "MQ",
  emerald: "EM", round: "RD", princess: "PR", cushion: "CU", heart: "HE",
  baguette: "BG", radiant: "RAD",
};

export function suggestCode(name: string): string {
  const key = partyKey(name);
  if (KNOWN_CODES[key]) return KNOWN_CODES[key];
  // Anything else: the initials of a multi-word name, or its first letters.
  const words = key.split(" ").filter(Boolean);
  if (words.length > 1) return normalizeCode(words.map((w) => w[0]).join(""));
  return normalizeCode(key.slice(0, 3));
}

export const isPartyKind = (v: unknown): v is PartyKind =>
  typeof v === "string" && PARTY_KINDS.some((k) => k.key === v);

export const partyKindOf = (p: Party): PartyKind => p.kind || "party";

// What each list starts as. Written in the first time that list is read, so
// every screen works from day one; after that the list is the admin's, and a
// name removed is not put back.
export const SEED_MFGS = [
  "Seyaa Factory",
  "Pratik C6",
  "Rajkumar - Zaveri Bazaar",
  "Rakesh Babu - Zaveri Bazaar",
  "Sky Jewels",
  "Anthem Jewels",
];

// Only the lists that start with something. Products, categories and types
// start empty on purpose: Seyaa's own are being entered, and a built-in set
// would have to be cleared out first.
export const SEED_LISTS: Partial<Record<PartyKind, readonly string[]>> = {
  mfg: SEED_MFGS,
};

// Names are compared with case, spacing and punctuation ignored, so
// "seyya soli ( hardik)" cannot be added alongside "Seyya Soli (Hardik)".
export function partyKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// --- Matching a typed name to one on the list --------------------------------
// Memos written before the list existed carry whatever was typed that day:
// "ghanshyambhai", "Ghanshyam bhai ", "GHANSHYAMBHAI JI". Sorting them out by
// eye across years of memos is the job nobody does, so the likely match is
// worked out and offered.

// Spacing is the commonest difference, so it is taken out entirely.
const squash = (name: string) => partyKey(name).replace(/ /g, "");

// How many single-character edits turn one string into the other. Bounded
// work: these are names, not documents.
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = row;
  }
  return prev[b.length];
}

// 1 is the same name, 0 is nothing in common.
export function nameCloseness(a: string, b: string): number {
  const x = squash(a);
  const y = squash(b);
  if (!x || !y) return 0;
  if (x === y) return 1;

  const [short, long] = x.length <= y.length ? [x, y] : [y, x];

  // The shorter is how the longer starts: "Rakesh Babu" written on an old memo
  // against "Rakesh Babu - Zaveri Bazaar" on the list. Scored on the match
  // rather than on the tail, because a long suffix is exactly what was left
  // off. Six characters in, so initials and single words like "Bhai" do not
  // reach for a name that merely begins with them.
  if (long.startsWith(short) && short.length >= 6) return 0.85;

  // Otherwise contained but not from the start, which is weaker.
  if (long.includes(short) && short.length >= 4) {
    return 0.9 * (short.length / long.length) + 0.1;
  }

  const distance = editDistance(x, y);
  return Math.max(0, 1 - distance / Math.max(x.length, y.length));
}

// The listed name a typed one most likely meant, or null when nothing is close
// enough to suggest. Deliberately shy: a wrong suggestion acted on in bulk is
// worse than no suggestion.
export function closestName(
  typed: string,
  listed: readonly string[],
  floor = 0.72
): { name: string; score: number } | null {
  let best: { name: string; score: number } | null = null;
  for (const name of listed) {
    const score = nameCloseness(typed, name);
    if (!best || score > best.score) best = { name, score };
  }
  return best && best.score >= floor ? best : null;
}

// ---------------------------------------------------------------------------
// Orders
//
// Orders arrive over WhatsApp and are keyed in here. They are separate from
// memos: a memo moves existing stock, an order is something still being made.
// ---------------------------------------------------------------------------

export type OrderStatus = "in_production" | "shipped" | "delivered";

export const ORDER_STATUSES: { value: OrderStatus; label: string }[] = [
  { value: "in_production", label: "In Production" },
  { value: "shipped", label: "Shipped" },
  { value: "delivered", label: "Delivered" },
];

export function orderStatusLabel(s: OrderStatus): string {
  return ORDER_STATUSES.find((x) => x.value === s)?.label ?? "In Production";
}

// Delivered orders leave the shared board; these are the ones still live.
export const OPEN_STATUSES: OrderStatus[] = ["in_production", "shipped"];

// One tall image of everything becomes unreadable once WhatsApp scales it to
// a phone's width, so the board is split into parts of this size.
export const ORDERS_PER_IMAGE = 9;

export function imagePartCount(openOrders: number): number {
  return Math.max(1, Math.ceil(openOrders / ORDERS_PER_IMAGE));
}

export const GOLD_COLORS = [
  "Yellow",
  "White",
  "Rose",
  "Two Tone",
  "Three Tone",
] as const;

// What a seller picks in the one "Gold details" box on the order form.
//
// The office writes the purity and the colour together, "14KT YELLOW", and
// treats that as one fact about the piece, so it is one box rather than two.
//
// Written out rather than built from the purity and colour lists crossed
// together, which is what this was at first. Crossing them offered every
// combination those two lists can make, including ones the factory does not
// work in, and an order can only be taken in metal that can actually be made.
// Platinum and silver are on the list because a customer does sometimes ask
// for them, and they are not a purity and a colour at all, which is the other
// reason this is its own list.
export const GOLD_DETAILS: string[] = [
  "14KT WHITE",
  "14KT YELLOW",
  "14KT ROSE",
  "18KT WHITE",
  "18KT YELLOW",
  "18KT ROSE",
  "PLATINUM",
  "SILVER",
];

// --- Certified or not -------------------------------------------------------
//
// A design is either certified or it is not, and the person quoting it and the
// person making it both need to know, so it is asked for on the order form and
// on the quotation form alike and neither will save without an answer.
//
// It records a fact about the piece and moves no figure. The price list's codes
// are by sieve and by shape and it holds no certified and non-certified rates,
// so there is nothing here to multiply a price by, and nothing in the pricing
// reads it.
export type DiaCertification = "certified" | "non_certified";

export const DIA_CERTIFICATIONS: { value: DiaCertification; label: string }[] = [
  { value: "certified", label: "Certified" },
  { value: "non_certified", label: "Non-certified" },
];

export const DIA_CERTIFICATION_LABELS: readonly string[] =
  DIA_CERTIFICATIONS.map((c) => c.label);

export function isDiaCertification(v: unknown): v is DiaCertification {
  return typeof v === "string" && DIA_CERTIFICATIONS.some((c) => c.value === v);
}

// The label a form shows, back to the stored value. The forms offer the words,
// because "Non-certified" is what the office says, and the record keeps the
// value, because that is what everything else compares.
export function diaCertificationValue(label: string): DiaCertification | "" {
  const found = DIA_CERTIFICATIONS.find(
    (c) => c.label.toLowerCase() === (label || "").trim().toLowerCase()
  );
  return found ? found.value : "";
}

// An order or a quotation written before this was asked for has no answer, and
// is never guessed into one of the two: it reads as not stated, on every screen
// and in every list.
export function diaCertificationLabel(v: string | undefined | null): string {
  return DIA_CERTIFICATIONS.find((c) => c.value === v)?.label || "Not stated";
}

// --- Approval ---------------------------------------------------------------
//
// Deliberately separate from the production status. An order waiting for its
// manager is not "In Production" — it is not anything yet — and folding the
// two together would make the board lie about what the factory is working on.
//
// Every order now ends with the owner's own say-so, so no order is approved the
// moment it is entered: a seller with a manager waits for that manager and then
// for an admin, and a seller without one waits for an admin straight away.
export type OrderApproval = "approved" | "waiting" | "sent_back";

export const APPROVAL_LABELS: Record<OrderApproval, string> = {
  approved: "Approved",
  waiting: "Waiting for approval",
  sent_back: "Sent back",
};

// An order saved before approvals existed has no mark and is approved: it was
// already going ahead, and stopping it now would be the portal inventing work.
export function approvalOf(o: { approval?: OrderApproval }): OrderApproval {
  return o.approval === "waiting" || o.approval === "sent_back" ? o.approval : "approved";
}

export function approvalLabel(o: { approval?: OrderApproval }): string {
  return APPROVAL_LABELS[approvalOf(o)];
}

// --- The two stages ---------------------------------------------------------
//
// There are two decisions, not one, and the screen has to say which of them is
// outstanding. `manager` is the seller's own manager; `owner` is any admin,
// which is the last word.
//
// Kept beside `approval` rather than folded into it, so `approvalOf` still
// answers the only question most of the portal asks — may this go ahead — and
// nothing that reads it had to learn a second vocabulary.
export type OrderApprovalStage = "manager" | "owner";

type Staged = { approval?: OrderApproval; stage?: OrderApprovalStage };

// Which decision an order is sitting on. An order marked waiting before stages
// existed was waiting for its manager, which is what it is read as.
export function stageOf(o: Staged): OrderApprovalStage {
  return o.stage === "owner" ? "owner" : "manager";
}

// An admin approving at the manager's stage does not thereby give the final
// approval, so this is asked of the stage and never of the person.
export function needsOwner(o: Staged): boolean {
  return approvalOf(o) === "waiting" && stageOf(o) === "owner";
}

// The one line a screen prints about where an order stands, by name where there
// is a name. Written here so the list, the order's page and the WhatsApp board
// cannot word it three different ways.
export function approvalLine(o: Staged & { approverName?: string }): string {
  const mark = approvalOf(o);
  if (mark === "approved") return "Approved";
  if (mark === "sent_back") return "Sent back";
  if (stageOf(o) === "owner") return "Waiting for the owner's approval";
  return o.approverName
    ? `Waiting for approval from ${o.approverName}`
    : "Waiting for approval";
}

// A note against an order — "customer wants 18 inch", "delayed, stones short".
// Append-only, like the stock trail: a later note supersedes an earlier one in
// meaning, but never erases it.
export type OrderComment = {
  id: string;
  text: string;
  at: string; // ISO
  by: string; // username
};

export function orderNoFor(fy: string, seq: number): string {
  return `ORD/${fy}/${pad(seq)}`;
}

export function orderIdFor(fy: string, seq: number): string {
  return `ORD-${fy}-${pad(seq)}`;
}

// ---------------------------------------------------------------------------
// Quotations
//
// A price asked for is not an order placed, so it is counted in its own book:
// QT/26-27/001 alongside ORD/26-27/001, per financial year, exactly as the memo
// books are. Most quotations never become orders, and a book that mixed the two
// could not answer how many of either there were.
// ---------------------------------------------------------------------------

export function quotationNoFor(fy: string, seq: number): string {
  return `QT/${fy}/${pad(seq)}`;
}

export function quotationIdFor(fy: string, seq: number): string {
  return `QT-${fy}-${pad(seq)}`;
}

// The quotation book's running number, kept under its own key so it can never
// be confused with the order book's.
export function quotationCounterKey(fy: string): string {
  return `Q:${fy}`;
}

// ---------------------------------------------------------------------------
// Stock movement
//
// A memo records goods going out. What became of each individual piece is kept
// as an append-only list of events: correcting a mistake adds another event
// rather than editing the old one, so the trail always shows what was recorded,
// when, and by whom. A piece with no event is still out.
// ---------------------------------------------------------------------------

export type StockOutcome = "returned" | "delivered" | "sold" | "exchanged" | "lost";

export type StockEvent = {
  id: string;
  memoId: string;
  memoNo: string;
  stockNo: string;
  outcome: StockOutcome;
  replacedBy?: string; // for "exchanged": the stock number given instead
  note?: string;
  onDate?: string; // yyyy-mm-dd — when the goods actually moved
  at: string; // ISO — when it was keyed in, which can be a day or two later
  by: string; // username that recorded it
};

// The date the movement happened. Falls back to the recording time for events
// saved before the two were kept apart.
export function eventDate(e: StockEvent): string {
  return e.onDate || e.at.slice(0, 10);
}

export const STOCK_OUTCOMES: { value: StockOutcome; label: string; hint: string }[] = [
  { value: "returned", label: "Returned", hint: "Came back to you and is in stock again" },
  { value: "delivered", label: "Delivered", hint: "Handed over for good — not coming back, not yet billed" },
  { value: "sold", label: "Sold", hint: "Kept by the party and billed" },
  { value: "exchanged", label: "Exchanged", hint: "Swapped for a different stock number" },
  { value: "lost", label: "Lost / damaged", hint: "Written off, with a note" },
];

export function outcomeLabel(o: StockOutcome | null): string {
  return STOCK_OUTCOMES.find((x) => x.value === o)?.label ?? "Still out";
}

export type StockLine = {
  stockNo: string;
  type: string;
  outcome: StockOutcome | null; // null: still out
  event?: StockEvent;
};

// Current state of every piece on a memo. Later events win, so a correction
// recorded afterwards supersedes an earlier mistake without erasing it.
export function linesFor(
  memoId: string,
  items: { type: string; stockNos: string[] }[],
  events: StockEvent[]
): StockLine[] {
  const latest = new Map<string, StockEvent>();
  for (const e of events) {
    if (e.memoId !== memoId) continue;
    const prev = latest.get(e.stockNo);
    if (!prev || prev.at <= e.at) latest.set(e.stockNo, e);
  }
  return items.flatMap((it) =>
    it.stockNos.map((stockNo) => {
      const event = latest.get(stockNo);
      return { stockNo, type: it.type, outcome: event?.outcome ?? null, event };
    })
  );
}

export type MemoStatus = "out" | "partial" | "closed";

// The status rules, written once in terms of two counts: how many pieces the
// memo carries and how many of them have an outcome. The memo history works
// these counts out in the database, so it cannot hand over lines; statusOf()
// and statusLabel() below go through the same two functions, so the history
// and the memo's own page can never word or judge a memo differently.
export function statusFromCounts(settled: number, total: number): MemoStatus {
  if (!total) return "closed";
  if (settled === 0) return "out";
  return settled === total ? "closed" : "partial";
}

export function statusLabelFromCounts(s: MemoStatus, settled: number, total: number): string {
  if (s === "closed") return "Closed";
  if (s === "out") return "Out";
  return `${settled} of ${total} settled`;
}

const settledOf = (lines: StockLine[]): number => lines.filter((l) => l.outcome).length;

export function statusOf(lines: StockLine[]): MemoStatus {
  return statusFromCounts(settledOf(lines), lines.length);
}

export function statusLabel(s: MemoStatus, lines: StockLine[]): string {
  return statusLabelFromCounts(s, settledOf(lines), lines.length);
}

// --- The memo history, one page of it ----------------------------------------
//
// The history is thousands of memos and every one of them carries its stock
// events, which is more than one request may read on the free plan. So the
// server sends only the newest memos that match, each already reduced to what
// its row shows, and the filters travel in the address bar so the server can
// find the older ones when they are asked for.

export const MEMO_STATUSES: readonly MemoStatus[] = ["out", "partial", "closed"];
export const isMemoStatus = (v: unknown): v is MemoStatus =>
  typeof v === "string" && (MEMO_STATUSES as readonly string[]).includes(v);

export type MemoKindTab = "all" | "jewellery" | "gold";

export type MemoHistoryFilters = {
  q: string;
  kind: MemoKindTab;
  to: string;
  purpose: string;
  status: "" | MemoStatus;
  from: string;
  until: string;
};

// One row of the history, and nothing a row does not show or link to.
// `status` is null exactly when the memo is a gold one, which carries no stock
// lines and so has no settlement status.
export type MemoHistoryRow = {
  id: string;
  memoNo: string;
  kind: MemoKind;
  date: string;
  to: string;
  purpose: string;
  totalPcs: number;
  totalFineWt: number;
  status: MemoStatus | null;
  label: string;
};

export type MemoHistoryPage = {
  rows: MemoHistoryRow[];
  // Counted over the whole book, as the tabs always were.
  counts: Record<MemoKindTab, number>;
  // Every recipient and purpose in the book under the chosen tab, so a
  // dropdown offers older names too and not only the ones on this page.
  options: { to: string[]; purpose: string[] };
  cap: number;
  // True when more memos match than the page carries. The screen says so.
  more: boolean;
  filtered: boolean;
};

// How many memos one page of the history carries. Enough for weeks of the
// office's work, and few enough to stay well inside the free plan's processor
// allowance.
export const MEMO_HISTORY_CAP = 300;

// The filters from the address bar, cleaned. Anything not recognised is read
// as no filter rather than as a filter that matches nothing.
export function memoHistoryFilters(p: Record<string, string | undefined>): MemoHistoryFilters {
  const kind = p.kind === "jewellery" || p.kind === "gold" ? p.kind : "all";
  const date = (v: string | undefined) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? (v as string) : "");
  return {
    q: (p.q || "").trim(),
    kind,
    to: p.to || "",
    purpose: p.purpose || "",
    status: isMemoStatus(p.status) ? p.status : "",
    from: date(p.from),
    until: date(p.until),
  };
}

// Split a free-text box into clean stock codes. Each code keeps only letters
// and numbers, is uppercased, and is capped at 12 characters. The cap used to
// be 6, until a 7-character code (A1405CZ) appeared in the stock sheet: it was
// silently cut to A1405C and then reported as not found. 12 leaves room for
// longer codes to come.
export function parseCodes(raw: string): string[] {
  return String(raw)
    .split(/[\s,;]+/)
    .map((c) => c.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12))
    .filter((c) => c.length > 0);
}

// --- When two stock numbers are the same piece -------------------------------
//
// The audit asks seven modules the same question about the same number, so
// there is one rule and every module uses it. An answer that depended on which
// module was asked would be worse than no answer at all.
//
// The rule: take out every space and punctuation mark, put the rest in upper
// case, and compare. So "s0053 c", "S0053-C" and "S0053C" are one piece.
//
// Nothing further is read into it, and in particular S0053C is not S0053. The
// stock book hands its numbers out in order, S0053 then S0054, so a letter on
// the end is a different piece and not a spelling of this one. Treating them as
// one would put another piece's memos, weights and valuation under this number,
// which is the one mistake an audit must not make. parseCodes carries the same
// reasoning in its 12-character cap: that cap was raised the day A1405CZ was
// quietly cut to A1405C and then reported as missing.
//
// The marks are a written-down list rather than "anything that is not a letter
// or a digit", because the database has to strip the same ones off a stored
// column and SQL can only be given a list. One list, two sides, no chance of
// the screen and the database disagreeing about what was asked for. See
// stockKeyColumn() in sqlRecords.ts.
export const STOCK_MARKS = " -_/\\.,;:'\"()[]{}+*#&@|~";

export function stockKey(raw: string): string {
  let out = String(raw || "").toUpperCase();
  for (const mark of STOCK_MARKS) out = out.split(mark).join("");
  return out;
}

// A pasted list into the numbers it names, in the order they were written.
//
// A list typed by people arrives with stray spaces, blank lines, commas and
// mixed case, and sometimes the same number twice. `asked` is kept as it was
// written so the report can answer in his own words; `key` is what every module
// is asked about. The same number twice is one question.
export function parseStockList(raw: string): { asked: string; key: string }[] {
  const out: { asked: string; key: string }[] = [];
  const seen = new Set<string>();
  for (const piece of String(raw || "").split(/[\s,;]+/)) {
    const asked = piece.trim();
    if (!asked) continue;
    const key = stockKey(asked);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ asked, key });
  }
  return out;
}
