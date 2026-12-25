// Persistent memo store, against whichever store is configured.
//
// It began as one JSON document: a running counter per fiscal year and every
// memo, event, order and list, read whole and written whole, with nothing
// cached in between, so a memo saved a second ago is visible to the next person
// who looks. That is still here, unchanged, and it is still what runs until the
// owner has made the database.
//
// Why there is now a second way: on Cloudflare's free plan a request is allowed
// ten milliseconds of processor time, and writing the whole document costs the
// size of the whole document. Measured, saving one memo took 14 milliseconds
// with 200 memos in the book and 26 with 400. Nothing was being wasted; the
// cost was the document. In Cloudflare D1, which is free, a save is one row.
//
// --- Which store is used ---------------------------------------------------
//
// D1, if and only if the database is attached to the Worker AND the records
// have been copied into it. Otherwise the JSON document in R2, exactly as
// before. There is no third state and no half-way: the copy sets one flag when
// every record is across, and that flag is the switch.
//
// So this can be deployed before the database exists, and the database can be
// filled before or after the deploy. Neither order leaves a window where the
// memo book reads as empty, which matters because every screen in the JSON era
// reads, changes and writes whole: a store misread as empty would put a blank
// document back over a full one.
//
// Nothing is ever deleted from R2. After the switch the R2 document stays as it
// was on the day of the move, which is a complete readable copy of the business
// up to that moment.
//
// --- Numbering --------------------------------------------------------------
//
// Numbering is authoritative on the server either way. Against the document,
// createMemo() reads it, takes the next serial for the memo's fiscal year, and
// writes it back; for a single-office workflow that read-modify-write is safe
// enough, and two memos saved in the very same instant have the second retry
// onto a fresh read. Against D1 the number is taken by the database inside the
// same transaction that writes the memo, which is both stricter and cheaper.
// See takeNextNumber() in memoSql.ts.
import "server-only";
import { isDbConfigured, readDoc, writeDoc } from "./db";
import { randomUUID } from "node:crypto";
import { hasSql } from "./sql";
import { memosAreInSql } from "./sqlSchema";
import {
  numberTemplate,
  sqlAddEvents,
  sqlAddParties,
  sqlAllParties,
  sqlCounter,
  sqlCounters,
  sqlCreateMemo,
  sqlCreateOrder,
  sqlCreateQuotation,
  sqlCreateCadRequest,
  sqlDeleteCadRequest,
  sqlGetCadRequest,
  sqlListCadRequests,
  sqlListCadRows,
  sqlPutCadRequest,
  sqlCreateJobCards,
  sqlFailJobCard,
  sqlGetJobCard,
  sqlDeleteJobCards,
  sqlJobCardNosIn,
  sqlJobCardClashes,
  sqlJobCardsForStockNos,
  sqlSaveJobCardStock,
  sqlSplitJobCard,
  sqlUpdateJobCardIf,
  sqlJobCardsForPrint,
  sqlListJobCardRows,
  sqlListJobCards,
  sqlOrderRef,
  sqlOrderRefs,
  sqlDeleteMemo,
  sqlDeleteOrder,
  sqlDeleteParties,
  sqlDeleteQuotation,
  sqlGetQuotation,
  sqlListQuotations,
  sqlPutQuotation,
  sqlEventsForStock,
  sqlEventsForStockNos,
  sqlFlags,
  sqlGetMemo,
  sqlGetMemoWithEvents,
  sqlGetOrder,
  sqlListEvents,
  sqlMemoHistoryPage,
  sqlListMemos,
  sqlListOpenIssues,
  sqlListOrders,
  sqlMemoItems,
  sqlMemosWithItems,
  sqlMemosWithStockNos,
  sqlPutMemo,
  sqlPutOrder,
  sqlPutParty,
  sqlRecipientCounts,
  sqlReplaceRecipient,
  sqlSetFlag,
  type MemoStockRow,
} from "./memoSql";
import {
  counterKey,
  fyFromInput,
  linesFor,
  memoIdForKind,
  memoNoForKind,
  orderIdFor,
  orderNoFor,
  partyKey,
  quotationCounterKey,
  quotationIdFor,
  quotationNoFor,
  stockKey,
  todayInput,
  type DiaCertification,
  type MemoKind,
  type OrderApproval,
  type OrderApprovalStage,
  type OrderComment,
  type OrderStatus,
  type Party,
  type StockEvent,
  type StockOutcome,
  SEED_LISTS,
  closestName,
  hasCode,
  normalizeCode,
  suggestCode,
  partyKindOf,
  parentKindOf,
  type PartyKind,
  MEMO_HISTORY_CAP,
  statusFromCounts,
  statusLabelFromCounts,
  type MemoHistoryFilters,
  type MemoHistoryPage,
  type MemoHistoryRow,
  type MemoKindTab,
} from "./memoFormat";
import type { NewQuotation, Quotation, QuotationPatch } from "./quotationConfig";
import {
  cadCounterKey, cadIdFor, cadNoFor, cadRowOf,
  type CadAction, type CadPatch, type CadRequest, type CadRow, type NewCadRequest,
} from "./cadConfig";
import {
  JOB_CARD_LIST_CAP, QC_STEP, LAST_STEP, compareJobCardRows, expectedPcs, jobCardCounterKey,
  jobCardIdFor, jobCardNoFor, jobCardRowOf, matchesJobCard, stepLabel, stepsOf,
  orderWhatOf, canSplit, heldElsewhere, jobCardStatus, stockNosEditable,
  type JobStep, type QcFailure,
  type JobCard, type JobCardFilter, type JobCardRow, type OrderRef, type ParcelInput,
} from "./jobCardConfig";

const DB_PATH = "memos/db.json";

export type MemoItem = { type: string; stockNos: string[] };

// A row on a gold memo: what was sent, at what purity, and how much of it.
// fineWt is derived (gross x touch) but stored so a saved memo always prints
// exactly the figures it was signed with.
export type GoldItem = {
  description: string;
  touch: number; // percentage, e.g. 91.60
  grossWt: number; // grams
  fineWt: number; // grams
};

export type Memo = {
  id: string; // URL-safe, e.g. "SS-26-27-001" or "SG-26-27-001"
  memoNo: string; // printed, e.g. "SS/26-27/001" or "SG/26-27/001"
  kind: MemoKind; // memos saved before gold existed are read as "jewellery"
  fy: string;
  seq: number;
  to: string;
  through: string;
  mobile: string;
  date: string; // yyyy-mm-dd
  purpose: string;
  comment: string;
  items: MemoItem[]; // jewellery rows (empty on a gold memo)
  goldItems: GoldItem[]; // gold rows (empty on a jewellery memo)
  againstMemoNo?: string; // on a Receipt: the Issue memo it settles
  totalPcs: number;
  totalGrossWt: number;
  totalFineWt: number;
  createdAt: string; // ISO
  updatedAt?: string; // ISO — set on create and every edit; drives incremental backup
};

export type NewMemo = Omit<
  Memo,
  "id" | "memoNo" | "fy" | "seq" | "totalPcs" | "totalGrossWt" | "totalFineWt" | "createdAt"
>;

export type { StockEvent, StockOutcome } from "./memoFormat";

// An order taken over WhatsApp: something still being made, as opposed to a
// memo, which moves stock that already exists.
export type Order = {
  id: string;
  orderNo: string;
  fy: string;
  seq: number;
  customer: string;
  productName: string;
  goldColor: string;
  diamondCts: number; // total carat weight
  pcs: number;
  stockNo?: string; // set when an existing piece is being remade
  status: OrderStatus;
  comments: OrderComment[];
  createdAt: string;
  updatedAt?: string;

  // --- What the seller writes on /orders/new -------------------------------
  //
  // Every one of these is optional on the type and required by the form,
  // because orders taken before the form existed have none of them and must
  // still read, list and go on the board. `productName` is still the one and
  // only "what is being made": the form calls it that, and nothing was added
  // beside it that means the same thing.
  category?: string; // from the category list
  // Deliberately free text, not the controlled lists the PD sheet uses. A
  // seller is describing what the customer asked for, not filing it.
  subCategory?: string;
  subSubCategory?: string;
  size?: string; // ring or inch size, "7 INCH", "US7"
  diaShape?: string;
  sieveSize?: string; // sieve or stone size, when they know it
  stonePcs?: number; // approximate number of stones
  // Whether the diamonds are certified. Compulsory on the form and at the
  // server now; orders taken before it was asked for have no answer and read as
  // not stated rather than being guessed into one of the two.
  diaCertification?: DiaCertification;
  instructions?: string;
  // The reference picture, uploaded, and held exactly as a PD sheet holds one.
  photoPath?: string;
  photoPublicId?: string;
  // No longer offered: for a short while the form took a pasted Drive link
  // instead of an upload. The field stays so the handful of orders written
  // that way still show their picture, and the order's page still follows it.
  driveLink?: string;

  // --- Stamped by the portal, never editable -------------------------------
  // The account that entered the order. Taken from the session on the way in
  // and never read from a request body.
  enteredBy?: string;

  // --- Approval ------------------------------------------------------------
  //
  // A separate fact from `status`, on purpose: an order waiting for its
  // manager is not in production. Absent means approved, which is what every
  // order saved before this existed already was.
  approval?: OrderApproval;
  // Which of the two decisions it is sitting on: the seller's manager, or the
  // owner. Absent on orders saved before the owner's approval existed, and
  // read as the manager's stage, which is the only one they had.
  stage?: OrderApprovalStage;
  // The manager the order is waiting on, taken from the seller's account when
  // the order was entered. Held by id so renaming the account keeps the
  // chain; the name is kept beside it so the screen can say who without
  // reading the user list to draw a row.
  //
  // Cleared when the order reaches the owner's stage: that stage is any admin,
  // not a named person, and a leftover name there would read as the one being
  // waited for.
  approverId?: string;
  approverName?: string;
  sentBackReason?: string;

  // --- Assigned by the owner afterwards, admin only ------------------------
  mfg?: string;
  designNo?: string;

  // --- The PD sheet started from this order --------------------------------
  //
  // Written once, by the save that creates the sheet. From then on the sheet
  // is its own record: nothing is copied back and forth, and this is only the
  // way from one to the other.
  pdId?: string;
  pdNo?: string;

  // --- The quotation this order came from ----------------------------------
  //
  // Written once, by the save that creates the order, when the customer said
  // yes to a price he had been given. Absent on an order written straight onto
  // the order form, which is most of them.
  fromQuotationId?: string;
  fromQuotationNo?: string;

  // --- The CAD request this order came from --------------------------------
  //
  // Written once, by the save that creates the order, when it was opened from
  // an approved CAD request. Only the way back to it.
  fromCadId?: string;
  fromCadNo?: string;
};

export type NewOrder = Omit<Order, "id" | "orderNo" | "fy" | "seq" | "createdAt" | "comments">;

export type DB = {
  counters: Record<string, number>;
  memos: Memo[];
  events: StockEvent[];
  orders: Order[];
  // What a piece would cost, priced before it exists. Its own book with its own
  // numbers, in this document because a quotation becoming an order is the one
  // thing the two do together.
  quotations: Quotation[];
  // CADs asked of a factory before an order. Here for the same reason: a
  // request becoming an order is the one thing the two do together.
  cadRequests: CadRequest[];
  // One card per box of a parcel received from a manufacturer. Here because it
  // takes its numbers from the same counters and moved with the same flag.
  jobCards: JobCard[];
  parties: Party[];
  // Set once a list's built-in names have been written in, so removing one does
  // not bring it back on the next read. `mfgSeeded` is the first version of
  // this, kept so a store written by it is not seeded twice.
  mfgSeeded?: boolean;
  seeded?: Partial<Record<PartyKind, boolean>>;
};

export function isStorageConfigured(): boolean {
  return isDbConfigured();
}

// Is D1 the live store for memos?
//
// Both halves have to be true: the database has to be attached, and the records
// have to be in it. Asked once per call rather than cached across calls,
// because the day the copy runs is a day when the answer changes without a
// deploy.
async function useSql(): Promise<boolean> {
  return hasSql() && (await memosAreInSql());
}

// --- The JSON document ------------------------------------------------------

async function readDB(): Promise<DB> {
  const db = await readDoc<Partial<DB>>(DB_PATH, {});
  return {
    counters: db.counters || {},
    memos: (db.memos || []).map(normalize),
    events: db.events || [],
    orders: db.orders || [],
    // A document written before quotations existed has none, which is an empty
    // book and not a missing one.
    quotations: db.quotations || [],
    // The same again for CAD requests, which are younger still.
    cadRequests: db.cadRequests || [],
    // And job cards, younger again.
    jobCards: db.jobCards || [],
    parties: db.parties || [],
  };
}

// The document as it really is, flags and all. readDB() drops the seeding
// flags, which is harmless where it is used but would lose them on the way
// across, so the copy reads the document through this instead.
export async function readMemoDoc(): Promise<Partial<DB>> {
  return readDoc<Partial<DB>>(DB_PATH, {});
}

async function writeDB(db: DB): Promise<void> {
  await writeDoc(DB_PATH, db);
}

function totalOf(items: MemoItem[]): number {
  return items.reduce((n, it) => n + it.stockNos.length, 0);
}

function sumBy(rows: GoldItem[], pick: (r: GoldItem) => number): number {
  // Weights add in milligrams to avoid float drift across many rows.
  return Math.round(rows.reduce((n, r) => n + (pick(r) || 0), 0) * 1000) / 1000;
}

// Memos written before gold memos existed have no kind and no gold fields.
// Fill them in on read so the rest of the app never has to special-case age.
function normalize(m: Memo): Memo {
  return {
    ...m,
    kind: m.kind === "gold" ? "gold" : "jewellery",
    items: m.items || [],
    goldItems: m.goldItems || [],
    totalPcs: m.totalPcs || 0,
    totalGrossWt: m.totalGrossWt || 0,
    totalFineWt: m.totalFineWt || 0,
  };
}

// The same reading, for the copy: a memo goes into D1 already filled in, so the
// columns and the stored record agree and neither needs special-casing again.
export const normalizeMemo = normalize;

// --- Saving a memo ----------------------------------------------------------

// The memo itself, with everything worked out except where it is stored. The
// number is passed in, because the two stores decide it differently: the
// document takes it from the counters it has just read, D1 takes it inside the
// transaction that writes the row.
function memoFrom(input: NewMemo, kind: MemoKind, fy: string, seq: number, date: string): Memo {
  const items = kind === "gold" ? [] : input.items || [];
  const goldItems = kind === "gold" ? input.goldItems || [] : [];
  const now = new Date().toISOString();

  return {
    id: memoIdForKind(kind, fy, seq),
    memoNo: memoNoForKind(kind, fy, seq),
    kind,
    fy,
    seq,
    to: input.to,
    through: input.through,
    mobile: input.mobile,
    date,
    purpose: input.purpose,
    comment: input.comment,
    items,
    goldItems,
    againstMemoNo: input.againstMemoNo || undefined,
    totalPcs: totalOf(items),
    totalGrossWt: sumBy(goldItems, (r) => r.grossWt),
    totalFineWt: sumBy(goldItems, (r) => r.fineWt),
    createdAt: now,
    updatedAt: now,
  };
}

// What a memo's number looks like for this book, as a pattern the database
// fills in. Derived from memoFormat so the format is written down once.
function memoTemplates(kind: MemoKind, fy: string) {
  return {
    id: numberTemplate((seq) => memoIdForKind(kind, fy, seq)),
    no: numberTemplate((seq) => memoNoForKind(kind, fy, seq)),
  };
}

// One row, in one transaction with the number it is issued under.
async function createMemoSql(input: NewMemo): Promise<Memo> {
  const date = input.date || todayInput();
  const fy = fyFromInput(date);
  const kind: MemoKind = input.kind === "gold" ? "gold" : "jewellery";
  // Built with serial 0; the database replaces it, and the memo that comes back
  // is the row that was actually stored.
  const memo = memoFrom(input, kind, fy, 0, date);
  return sqlCreateMemo(memo, counterKey(kind, fy), memoTemplates(kind, fy));
}

export async function createMemo(input: NewMemo): Promise<Memo> {
  if (await useSql()) return createMemoSql(input);

  const db = await readDB();
  const memo = createMemoIn(db, input);
  await writeDB(db);
  return memo;
}

// Saving a memo, from one read of the store.
//
// The party check and the create each used to read the whole document for
// themselves, so saving parsed it twice and then wrote it back. Measured on a
// few hundred memos that was about 37 milliseconds, and a request is allowed
// ten. This does both against one reading.
//
// On D1 it is the party list and then one transaction: two statements, nothing
// read that is not needed, and the whole memo book never touched.
//
// It answers rather than throws when the party is wrong, because that is the
// person's mistake to correct and deserves its own message, not a failure.
export async function saveMemo(
  input: NewMemo
): Promise<{ ok: true; memo: Memo } | { ok: false; error: string }> {
  if (await useSql()) {
    const party = resolvePartyIn(await sqlAllParties(), input.to);
    if (!party.ok) return party;
    return { ok: true, memo: await createMemoSql({ ...input, to: party.name }) };
  }

  const db = await readDB();

  const party = resolvePartyIn(db.parties, input.to);
  if (!party.ok) return party;

  const memo = createMemoIn(db, { ...input, to: party.name });
  await writeDB(db);
  return { ok: true, memo };
}

// The memo itself, added to a database already in hand. The caller writes.
function createMemoIn(db: DB, input: NewMemo): Memo {
  const date = input.date || todayInput();
  const fy = fyFromInput(date);
  const kind: MemoKind = input.kind === "gold" ? "gold" : "jewellery";
  const key = counterKey(kind, fy);
  const seq = (db.counters[key] || 0) + 1;
  db.counters[key] = seq;

  const memo = memoFrom(input, kind, fy, seq, date);
  db.memos.push(memo);
  return memo;
}

// Next serial for a given date's fiscal year — for the live form preview only.
export async function peekNextMemoNo(dateInput: string, kind: MemoKind = "jewellery"): Promise<string> {
  const fy = fyFromInput(dateInput || todayInput());
  const key = counterKey(kind, fy);
  if (await useSql()) return memoNoForKind(kind, fy, (await sqlCounter(key)) + 1);

  const db = await readDB();
  return memoNoForKind(kind, fy, (db.counters[key] || 0) + 1);
}

// Issue memos a Receipt can be booked against, newest first.
export async function listOpenIssues(): Promise<{ memoNo: string; to: string; date: string }[]> {
  if (await useSql()) return sqlListOpenIssues();

  const db = await readDB();
  return db.memos
    .filter((m) => m.kind === "gold" && m.purpose === "Issue to Factory")
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((m) => ({ memoNo: m.memoNo, to: m.to, date: m.date }));
}

export async function listMemos(): Promise<Memo[]> {
  if (await useSql()) return (await sqlListMemos()).map(normalize);

  const db = await readDB();
  // Newest first.
  return db.memos.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// One page of the memo history: the newest memos that match the filters, each
// already reduced to what its row shows, its status worked out on the server.
//
// On D1 the database narrows, counts and cuts the list; the Worker only reads
// the page's short rows. See sqlMemoHistoryPage() for why.
//
// On the R2 path the document can only be read whole, so the same narrowing is
// done here in memory with the same rules, and the status by linesFor() and
// statusOf()'s own counts. That path runs only until the memos are in the
// database, and it has to give the same answers while it does.
export async function listMemoHistoryPage(f: MemoHistoryFilters): Promise<MemoHistoryPage> {
  const cap = MEMO_HISTORY_CAP;
  const filtered = !!(f.q || f.kind !== "all" || f.to || f.purpose || f.status || f.from || f.until);
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));

  if (await useSql()) {
    // One more than the page, to know whether there were more.
    const got = await sqlMemoHistoryPage(f, cap + 1);
    const counts: Record<MemoKindTab, number> = { all: 0, jewellery: 0, gold: 0 };
    for (const c of got.counts) {
      const n = Number(c.n) || 0;
      counts.all += n;
      counts[c.kind === "gold" ? "gold" : "jewellery"] += n;
    }
    const rows = got.rows.slice(0, cap).map((r): MemoHistoryRow => {
      const kind = r.kind === "gold" ? "gold" : "jewellery";
      const lines = Number(r.lines) || 0;
      const settled = Number(r.settled) || 0;
      const status = kind === "gold" ? null : statusFromCounts(settled, lines);
      return {
        id: String(r.id), memoNo: String(r.memo_no ?? ""), kind,
        date: String(r.memo_date ?? ""), to: String(r.to_party ?? ""),
        purpose: String(r.purpose ?? ""),
        totalPcs: Number(r.total_pcs) || 0, totalFineWt: Number(r.total_fine_wt) || 0,
        status, label: status ? statusLabelFromCounts(status, settled, lines) : "",
      };
    });
    return {
      rows, counts, cap, filtered,
      options: { to: uniq(got.to), purpose: uniq(got.purpose) },
      more: got.rows.length > cap,
    };
  }

  const db = await readDB();
  const memos = db.memos.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  // Events grouped by memo once, so each memo is matched against its own few
  // and not against the whole list.
  const byMemo = new Map<string, StockEvent[]>();
  for (const e of db.events) {
    const list = byMemo.get(e.memoId);
    if (list) list.push(e); else byMemo.set(e.memoId, [e]);
  }
  const inTab = (m: Memo) =>
    f.kind === "all" ? true : f.kind === "gold" ? m.kind === "gold" : m.kind !== "gold";
  const needle = f.q.trim().toLowerCase();
  const rowOf = (m: Memo): MemoHistoryRow => {
    if (m.kind === "gold") {
      return {
        id: m.id, memoNo: m.memoNo, kind: "gold", date: m.date, to: m.to, purpose: m.purpose,
        totalPcs: m.totalPcs, totalFineWt: m.totalFineWt, status: null, label: "",
      };
    }
    const lines = linesFor(m.id, m.items, byMemo.get(m.id) || []);
    const settled = lines.filter((l) => l.outcome).length;
    const status = statusFromCounts(settled, lines.length);
    return {
      id: m.id, memoNo: m.memoNo, kind: "jewellery", date: m.date, to: m.to, purpose: m.purpose,
      totalPcs: m.totalPcs, totalFineWt: m.totalFineWt,
      status, label: statusLabelFromCounts(status, settled, lines.length),
    };
  };

  const rows: MemoHistoryRow[] = [];
  let more = false;
  for (const m of memos) {
    if (!inTab(m)) continue;
    if (f.to && m.to !== f.to) continue;
    if (f.purpose && m.purpose !== f.purpose) continue;
    if (f.from && !(m.date >= f.from)) continue;
    if (f.until && !(m.date <= f.until)) continue;
    if (needle) {
      const hay = [
        m.memoNo, m.to, m.through, m.mobile, m.purpose, m.againstMemoNo || "",
        ...m.items.map((it) => it.type),
        ...m.items.flatMap((it) => it.stockNos),
        ...(m.goldItems || []).map((r) => r.description),
      ].join(" ").toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    const row = rowOf(m);
    if (f.status && row.status !== f.status) continue;
    if (rows.length === cap) { more = true; break; }
    rows.push(row);
  }
  const tabbed = memos.filter(inTab);
  return {
    rows, cap, more, filtered,
    counts: {
      all: memos.length,
      jewellery: memos.filter((m) => m.kind !== "gold").length,
      gold: memos.filter((m) => m.kind === "gold").length,
    },
    options: { to: uniq(tabbed.map((m) => m.to)), purpose: uniq(tabbed.map((m) => m.purpose)) },
  };
}

export async function getMemo(id: string): Promise<Memo | null> {
  if (await useSql()) {
    const memo = await sqlGetMemo(id);
    return memo ? normalize(memo) : null;
  }

  const db = await readDB();
  return db.memos.find((m) => m.id === id) || null;
}

// ---------------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------------

// The flags that say a built-in list has already been written in. Read once per
// Worker and kept, because a list cannot become unseeded.
let flagCache: Record<string, number> | null = null;

async function flags(): Promise<Record<string, number>> {
  if (!flagCache) flagCache = await sqlFlags();
  return flagCache;
}

function seedFlag(kind: PartyKind): string {
  return `seeded:${kind}`;
}

function isSeeded(known: Record<string, number>, kind: PartyKind): boolean {
  // mfgSeeded is the flag the first version of this used, carried across by the
  // copy so a manufacturer list that was cleared before the move stays cleared.
  return !!known[seedFlag(kind)] || (kind === "mfg" && !!known.mfgSeeded);
}

async function markSeeded(kind: PartyKind): Promise<void> {
  await sqlSetFlag(seedFlag(kind));
  if (flagCache) flagCache[seedFlag(kind)] = 1;
}

// Every list, with any built-in names written in first. One query for all the
// lists rather than one per list, because several screens want more than one
// and the lists together are a few hundred rows.
async function sqlPartiesSeeded(kinds: PartyKind[]): Promise<Party[]> {
  const known = await flags();
  const pending = kinds.filter((kind) => SEED_LISTS[kind] && !isSeeded(known, kind));
  const parties = await sqlAllParties();
  if (pending.length === 0) return parties;

  const now = new Date().toISOString();
  const added: Party[] = [];
  for (const kind of pending) {
    for (const name of SEED_LISTS[kind] || []) {
      const clash = [...parties, ...added].some(
        (p) => partyKindOf(p) === kind && partyKey(p.name) === partyKey(name)
      );
      if (clash) continue;
      added.push({ id: randomUUID(), name, kind, createdAt: now, createdBy: "system" });
    }
  }
  if (added.length) await sqlAddParties(added);
  for (const kind of pending) await markSeeded(kind);
  return [...parties, ...added];
}

export async function listParties(kind: PartyKind = "party"): Promise<Party[]> {
  if (await useSql()) {
    return (await sqlPartiesSeeded([kind]))
      .filter((p) => partyKindOf(p) === kind)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  let db = await readDB();
  if (await seedList(db, kind)) db = await readDB();
  return db.parties
    .filter((p) => partyKindOf(p) === kind)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Several lists at once, for a screen that needs more than one — one read of
// the store instead of one per list.
export type ListEntry = { name: string; parent: string; code: string };

export async function listPartyNames(
  kinds: PartyKind[]
): Promise<Record<string, ListEntry[]>> {
  let parties: Party[];
  if (await useSql()) {
    parties = await sqlPartiesSeeded(kinds);
  } else {
    let db = await readDB();
    let wrote = false;
    for (const kind of kinds) wrote = (await seedList(db, kind)) || wrote;
    if (wrote) db = await readDB();
    parties = db.parties;
  }

  // The parent goes out by name, not id: a form holds what was chosen, not the
  // row it came from, so the name is what it can filter on.
  const nameById = new Map(parties.map((p) => [p.id, p.name]));
  const out: Record<string, ListEntry[]> = {};
  for (const kind of kinds) {
    out[kind] = parties
      .filter((p) => partyKindOf(p) === kind)
      .map((p) => ({
        name: p.name,
        parent: (p.parentId && nameById.get(p.parentId)) || "",
        code: p.code || "",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

// Writes a list's built-in names in, once. Returns whether it wrote.
async function seedList(db: DB, kind: PartyKind): Promise<boolean> {
  const seed = SEED_LISTS[kind];
  if (!seed) return false;
  // mfgSeeded is the flag the first version of this used.
  if (db.seeded?.[kind] || (kind === "mfg" && db.mfgSeeded)) return false;

  const now = new Date().toISOString();
  for (const name of seed) {
    const clash = db.parties.some(
      (p) => partyKindOf(p) === kind && partyKey(p.name) === partyKey(name)
    );
    if (clash) continue;
    db.parties.push({
      id: randomUUID(), name, kind, createdAt: now, createdBy: "system",
    });
  }
  db.seeded = { ...db.seeded, [kind]: true };
  if (kind === "mfg") db.mfgSeeded = true;
  await writeDB(db);
  return true;
}

// Empties a list. Also marks it seeded, so a list whose built-in names were
// just cleared out does not have them written back on the next read.
export async function clearParties(kind: PartyKind): Promise<number> {
  if (await useSql()) {
    const parties = await sqlAllParties();
    const gone = new Set(parties.filter((p) => partyKindOf(p) === kind).map((p) => p.id));
    // Everything under them goes too, because a sub-category with no category
    // above it can never be offered again.
    const doomed = parties
      .filter((p) => gone.has(p.id) || (p.parentId && gone.has(p.parentId)))
      .map((p) => p.id);
    const removed = await sqlDeleteParties(doomed);
    await markSeeded(kind);
    return removed;
  }

  const db = await readDB();
  const before = db.parties.length;
  const gone = new Set(
    db.parties.filter((p) => partyKindOf(p) === kind).map((p) => p.id)
  );
  // Everything under them goes too — a sub-category with no category above it
  // can never be offered again.
  db.parties = db.parties.filter(
    (p) => partyKindOf(p) !== kind && !(p.parentId && gone.has(p.parentId))
  );
  db.seeded = { ...db.seeded, [kind]: true };
  if (kind === "mfg") db.mfgSeeded = true;
  await writeDB(db);
  return before - db.parties.length;
}

// The checks a new name has to pass, against the list as it stands. The same
// reasoning either way; only where the list came from differs.
function checkNewParty(
  parties: Party[],
  clean: string,
  kind: PartyKind,
  parentId: string
): { ok: false; error: string } | { ok: true } {
  // A list that hangs off another needs to know what it hangs off, or nothing
  // can ever offer it.
  const needsParent = !!parentKindOf(kind);
  if (needsParent && !parentId) {
    return { ok: false, error: "Choose what this sits under." };
  }
  if (parentId && !parties.some((p) => p.id === parentId)) {
    return { ok: false, error: "That parent is no longer on the list." };
  }

  // Names collide only within their own list, and within a tree only under the
  // same parent: "Oval" under two different sub-categories is two real things.
  const existing = parties.find(
    (p) =>
      partyKindOf(p) === kind &&
      (p.parentId || "") === (parentId || "") &&
      partyKey(p.name) === partyKey(clean)
  );
  if (existing) {
    return { ok: false, error: `Already on the list as "${existing.name}".` };
  }
  return { ok: true };
}

export async function createParty(
  name: string,
  by: string,
  kind: PartyKind = "party",
  parentId = "",
  code = ""
): Promise<{ ok: true; party: Party } | { ok: false; error: string }> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2) return { ok: false, error: "Give the party a name." };

  const build = (): Party => ({
    id: randomUUID(),
    name: clean,
    kind,
    ...(parentId ? { parentId } : {}),
    ...(hasCode(kind) ? { code: normalizeCode(code) || suggestCode(clean) } : {}),
    createdAt: new Date().toISOString(),
    createdBy: by,
  });

  if (await useSql()) {
    const check = checkNewParty(await sqlAllParties(), clean, kind, parentId);
    if (!check.ok) return check;
    const party = build();
    await sqlPutParty(party);
    return { ok: true, party };
  }

  const db = await readDB();
  const check = checkNewParty(db.parties, clean, kind, parentId);
  if (!check.ok) return check;

  const party = build();
  db.parties.push(party);
  await writeDB(db);
  return { ok: true, party };
}

export async function renameParty(
  id: string,
  name: string,
  code?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2) return { ok: false, error: "Give the party a name." };

  // Renaming to a name the same list already holds, under the same parent, is
  // the one thing to refuse.
  const clashIn = (parties: Party[], party: Party): string => {
    const kind = partyKindOf(party);
    const clash = parties.find(
      (p) =>
        p.id !== id &&
        partyKindOf(p) === kind &&
        (p.parentId || "") === (party.parentId || "") &&
        partyKey(p.name) === partyKey(clean)
    );
    return clash ? clash.name : "";
  };

  if (await useSql()) {
    const parties = await sqlAllParties();
    const party = parties.find((p) => p.id === id);
    if (!party) return { ok: false, error: "Party not found." };
    const clash = clashIn(parties, party);
    if (clash) return { ok: false, error: `Already on the list as "${clash}".` };

    const kind = partyKindOf(party);
    party.name = clean;
    // Only the coded lists carry one, and an emptied box falls back to the
    // suggestion rather than leaving a design number a piece short.
    if (hasCode(kind)) party.code = normalizeCode(code || "") || suggestCode(clean);
    await sqlPutParty(party);
    return { ok: true };
  }

  const db = await readDB();
  const party = db.parties.find((p) => p.id === id);
  if (!party) return { ok: false, error: "Party not found." };

  const kind = partyKindOf(party);
  const clash = clashIn(db.parties, party);
  if (clash) return { ok: false, error: `Already on the list as "${clash}".` };

  party.name = clean;
  // Only the coded lists carry one, and an emptied box falls back to the
  // suggestion rather than leaving a design number a piece short.
  if (hasCode(kind)) party.code = normalizeCode(code || "") || suggestCode(clean);
  await writeDB(db);
  return { ok: true };
}

// Everything that would go with this entry: itself, and anything hanging off
// it however deep. A sub-sub-category whose sub-category is gone can never be
// reached, and left behind it would reappear the day something with the old id
// is added.
function doomedWith(parties: Party[], id: string): string[] {
  const doomed = new Set([id]);
  for (let pass = 0; pass < 4; pass++) {
    for (const p of parties) {
      if (p.parentId && doomed.has(p.parentId)) doomed.add(p.id);
    }
  }
  return [...doomed];
}

function partyInUseError(party: Party, used: number): string {
  return `${party.name} is on ${used} memo${used === 1 ? "" : "s"} and cannot be removed. Rename it instead.`;
}

export async function deleteParty(
  id: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (await useSql()) {
    const parties = await sqlAllParties();
    const party = parties.find((p) => p.id === id);
    if (!party) return { ok: false, error: "Party not found." };

    // A party named on an existing memo stays on the list, because removing it
    // would leave that memo pointing at something the list no longer knows
    // about. Only memo parties can be on a memo; a category never is.
    if (partyKindOf(party) === "party") {
      // The recipients and their counts, not the memos: this is a question
      // about one word on each memo, and matching ignores case and
      // punctuation, which no index can do.
      const used = (await sqlRecipientCounts())
        .filter((row) => partyKey(row.to) === partyKey(party.name))
        .reduce((n, row) => n + row.memos, 0);
      if (used > 0) return { ok: false, error: partyInUseError(party, used) };
    }

    await sqlDeleteParties(doomedWith(parties, id));
    return { ok: true };
  }

  const db = await readDB();
  const party = db.parties.find((p) => p.id === id);
  if (!party) return { ok: false, error: "Party not found." };

  const used = partyKindOf(party) !== "party"
    ? 0
    : db.memos.filter((m) => partyKey(m.to) === partyKey(party.name)).length;
  if (used > 0) return { ok: false, error: partyInUseError(party, used) };

  const doomed = new Set(doomedWith(db.parties, id));
  db.parties = db.parties.filter((p) => !doomed.has(p.id));
  await writeDB(db);
  return { ok: true };
}

// Gate for saving a memo. Matching ignores case and punctuation, and the
// stored value is snapped to the list's spelling, so a memo can never record a
// variant of a name that is already on the list.
export async function resolveParty(
  name: string
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  if (await useSql()) return resolvePartyIn(await sqlAllParties(), name);
  return resolvePartyIn((await readDB()).parties, name);
}

// The same check against a list already in hand, so a caller that has read the
// store does not read it a second time to ask this.
function resolvePartyIn(
  parties: Party[],
  name: string
): { ok: true; name: string } | { ok: false; error: string } {
  // An empty list means the feature has not been set up yet; refusing every
  // memo until an admin adds a party would stop the business dead.
  if (parties.length === 0) return { ok: true, name: name.trim() };

  const match = parties.find((p) => partyKey(p.name) === partyKey(name));
  if (!match) {
    return {
      ok: false,
      error: `"${name.trim()}" is not on the party list. Pick an existing party, or ask an admin to add it.`,
    };
  }
  return { ok: true, name: match.name };
}

// Distinct party names already written on memos that are not on the list —
// what the free-text era left behind, so an admin can see the variants and
// add the correct spelling of each.
export type UnlistedName = {
  name: string;
  memos: number;
  // The listed party this was probably meant to be, worked out from the name
  // itself. Null when nothing is close enough to put in front of someone.
  match: string;
  score: number;
};

export async function unlistedPartyNames(): Promise<UnlistedName[]> {
  const sql = await useSql();
  const db = sql ? null : await readDB();
  const allParties = sql ? await sqlAllParties() : db!.parties;
  const parties = allParties.filter((p) => partyKindOf(p) === "party");
  const known = new Set(parties.map((p) => partyKey(p.name)));
  const listed = parties.map((p) => p.name);

  // Who memos went to, and how many each. On D1 that is a count by recipient
  // rather than every memo: the question is about one word on each.
  const recipients = sql
    ? await sqlRecipientCounts()
    : db!.memos.map((m) => ({ to: m.to, memos: 1 }));

  const counts = new Map<string, { name: string; memos: number }>();
  for (const row of recipients) {
    const key = partyKey(row.to);
    if (!key || known.has(key)) continue;
    const prev = counts.get(key);
    counts.set(key, { name: prev?.name || row.to, memos: (prev?.memos || 0) + row.memos });
  }

  return [...counts.values()]
    .map((u) => {
      const best = closestName(u.name, listed);
      return { ...u, match: best?.name || "", score: best?.score || 0 };
    })
    .sort((a, b) => b.score - a.score || b.memos - a.memos);
}

// Puts every memo carrying a typed name onto a name from the list. This is the
// only way an old memo's recipient changes: the memo form has not accepted a
// typed name since the list came in.
export async function replacePartyOnMemos(
  from: string,
  to: string
): Promise<{ ok: true; memos: number } | { ok: false; error: string }> {
  const fromKey = partyKey(from);
  if (!fromKey) return { ok: false, error: "Nothing to replace." };

  if (await useSql()) {
    const target = (await sqlAllParties()).find(
      (p) => partyKindOf(p) === "party" && partyKey(p.name) === partyKey(to)
    );
    if (!target) return { ok: false, error: `${to} is not on the party list.` };

    // Every spelling on a memo that means this party. Worked out here because
    // the comparison ignores case and punctuation, which SQL cannot.
    const spellings = (await sqlRecipientCounts())
      .map((row) => row.to)
      .filter((name) => partyKey(name) === fromKey);

    // One statement, however many memos. The memo's paper says something
    // different now, so updatedAt moves and the nightly backup fetches its PDF
    // again rather than keeping the old one.
    const changed = await sqlReplaceRecipient(spellings, target.name, new Date().toISOString());
    if (!changed) return { ok: false, error: `No memos are under "${from}".` };
    return { ok: true, memos: changed };
  }

  const db = await readDB();
  const target = db.parties.find(
    (p) => partyKindOf(p) === "party" && partyKey(p.name) === partyKey(to)
  );
  if (!target) return { ok: false, error: `${to} is not on the party list.` };

  const now = new Date().toISOString();
  let changed = 0;
  for (const m of db.memos) {
    if (partyKey(m.to) !== fromKey) continue;
    m.to = target.name; // the list's spelling, not the one typed that day
    // The memo's paper says something different now, so the nightly backup
    // fetches its PDF again rather than keeping the old one.
    m.updatedAt = now;
    changed++;
  }
  if (!changed) return { ok: false, error: `No memos are under "${from}".` };
  await writeDB(db);
  return { ok: true, memos: changed };
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

export async function listOrders(): Promise<Order[]> {
  const orders = (await useSql()) ? await sqlListOrders() : (await readDB()).orders;
  return orders
    .map((o) => ({ ...o, comments: o.comments || [] })) // orders saved before comments existed
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// One order, for its own page. Reads the same way the list does, so an order
// saved before notes or before the seller's fields existed opens rather than
// breaking on a field it has not got.
export async function getOrder(id: string): Promise<Order | null> {
  const order = (await useSql())
    ? await sqlGetOrder(id)
    : (await readDB()).orders.find((o) => o.id === id) || null;
  return order ? { ...order, comments: order.comments || [] } : null;
}

// Notes are only ever added. Editing an order does not touch them, so the
// history of what was said about a piece survives any later correction.
export async function addOrderComment(
  id: string,
  text: string,
  by: string
): Promise<Order | null> {
  const note: OrderComment = { id: randomUUID(), text, at: new Date().toISOString(), by };

  if (await useSql()) {
    const order = await sqlGetOrder(id);
    if (!order) return null;
    const updated = { ...order, comments: [...(order.comments || []), note] };
    await sqlPutOrder(updated);
    return updated;
  }

  const db = await readDB();
  const i = db.orders.findIndex((o) => o.id === id);
  if (i === -1) return null;

  const comments = db.orders[i].comments || [];
  comments.push(note);
  db.orders[i] = { ...db.orders[i], comments };
  await writeDB(db);
  return db.orders[i];
}

// Move an order along the approval chain, and write the trail in the same
// save.
//
// The trail goes into the order's own notes rather than a second list of its
// own: a note already carries who wrote it and the minute, it already reads
// on the row, on the board and on the order's page, and the people who need
// to see "sent back by Rahul: wrong size" are exactly the people already
// reading the notes. Nothing had to be invented for it.
export async function setOrderApproval(
  id: string,
  change: {
    approval: OrderApproval;
    // Which decision the order sits on after this change. Always passed by the
    // route, including on the way to "approved", so an order that has been
    // signed off does not keep a stage that is no longer outstanding.
    stage?: OrderApprovalStage;
    approverId?: string;
    approverName?: string;
    sentBackReason?: string;
  },
  note: { text: string; by: string }
): Promise<Order | null> {
  const stamp: OrderComment = {
    id: randomUUID(),
    text: note.text,
    at: new Date().toISOString(),
    by: note.by,
  };

  const apply = (order: Order): Order => ({
    ...order,
    approval: change.approval,
    stage: change.stage ?? order.stage,
    approverId: change.approverId ?? order.approverId,
    approverName: change.approverName ?? order.approverName,
    // Cleared whenever the order is not sitting in "sent back", so a stale
    // reason cannot read as the current one after it has been fixed.
    sentBackReason: change.approval === "sent_back" ? change.sentBackReason || "" : "",
    comments: [...(order.comments || []), stamp],
    updatedAt: new Date().toISOString(),
  });

  if (await useSql()) {
    const order = await sqlGetOrder(id);
    if (!order) return null;
    const updated = apply(order);
    await sqlPutOrder(updated);
    return updated;
  }

  const db = await readDB();
  const i = db.orders.findIndex((o) => o.id === id);
  if (i === -1) return null;
  db.orders[i] = apply(db.orders[i]);
  await writeDB(db);
  return db.orders[i];
}

// `firstNote` lets an order be created with its opening comment in one write,
// so a note typed on the add form is saved atomically with the order itself
// rather than as a second call that could fail on its own.
export async function createOrder(
  input: NewOrder,
  firstNote?: { text: string; by: string }
): Promise<Order> {
  const fy = fyFromInput(todayInput());
  const key = `O:${fy}`;
  const now = new Date().toISOString();

  // The caller's fields first, then the ones the portal stamps — so a field
  // added to an order next year arrives here without being listed again, and
  // so nothing a caller passes can set the number, the moment or the notes.
  const build = (seq: number): Order => ({
    ...input,
    id: orderIdFor(fy, seq),
    orderNo: orderNoFor(fy, seq),
    fy,
    seq,
    stockNo: input.stockNo || undefined,
    comments: firstNote?.text
      ? [{ id: randomUUID(), text: firstNote.text, at: now, by: firstNote.by }]
      : [],
    createdAt: now,
    updatedAt: now,
  });

  if (await useSql()) {
    // Serial 0 as a placeholder; the database takes the real one inside the
    // transaction that writes the row, exactly as a memo does.
    return sqlCreateOrder(build(0), key, {
      id: numberTemplate((seq) => orderIdFor(fy, seq)),
      no: numberTemplate((seq) => orderNoFor(fy, seq)),
    });
  }

  const db = await readDB();
  const seq = (db.counters[key] || 0) + 1;
  db.counters[key] = seq;
  const order = build(seq);
  db.orders.push(order);
  await writeDB(db);
  return order;
}

function orderWith(order: Order, patch: Partial<NewOrder>): Order {
  return {
    ...order,
    ...patch,
    stockNo: (patch.stockNo ?? order.stockNo) || undefined,
    // An edit changes the order's details, never its notes.
    comments: order.comments || [],
    // The number, the moment it was entered and who entered it are put back
    // after the patch, not before it. The routes above already refuse to pass
    // them, and this is the second lock: an edit cannot rewrite them however
    // it is called.
    id: order.id,
    orderNo: order.orderNo,
    fy: order.fy,
    seq: order.seq,
    createdAt: order.createdAt,
    enteredBy: order.enteredBy,
    updatedAt: new Date().toISOString(),
  };
}

export async function updateOrder(
  id: string,
  patch: Partial<NewOrder>
): Promise<Order | null> {
  if (await useSql()) {
    const order = await sqlGetOrder(id);
    if (!order) return null;
    const updated = orderWith(order, patch);
    await sqlPutOrder(updated);
    return updated;
  }

  const db = await readDB();
  const i = db.orders.findIndex((o) => o.id === id);
  if (i === -1) return null;
  db.orders[i] = orderWith(db.orders[i], patch);
  await writeDB(db);
  return db.orders[i];
}

// The edit page's save. The same merge as updateOrder, so a field the form
// does not show (where it came from, the manufacturer, the design number, the
// approval) is carried over untouched, plus two things updateOrder has not got:
//
// `refuse` is asked again of the order as it is read for this save, not as it
// was when the route first looked. An order approved, or changed by somebody
// else, in the moments between is refused rather than overwritten. Orders have
// no change counter, so this narrows the gap to the read and write of one save;
// it cannot close it, and nothing else in the order book does either.
//
// `note` is the line in the order's trail saying who changed what, written in
// the same save so the change and its record cannot come apart.
export async function editOrder(
  id: string,
  patch: Partial<NewOrder>,
  opts: { note?: { text: string; by: string }; refuse?: (cur: Order) => string }
): Promise<Order | null | { refused: string }> {
  const apply = (cur: Order): Order | { refused: string } => {
    const why = opts.refuse?.({ ...cur, comments: cur.comments || [] }) || "";
    if (why) return { refused: why };
    const next = orderWith(cur, patch);
    if (opts.note?.text) {
      next.comments = [
        ...next.comments,
        { id: randomUUID(), text: opts.note.text, at: next.updatedAt || new Date().toISOString(), by: opts.note.by },
      ];
    }
    return next;
  };

  if (await useSql()) {
    const order = await sqlGetOrder(id);
    if (!order) return null;
    const next = apply(order);
    if ("refused" in next) return next;
    await sqlPutOrder(next);
    return next;
  }

  const db = await readDB();
  const i = db.orders.findIndex((o) => o.id === id);
  if (i === -1) return null;
  const next = apply(db.orders[i]);
  if ("refused" in next) return next;
  db.orders[i] = next;
  await writeDB(db);
  return next;
}

export async function deleteOrder(id: string): Promise<boolean> {
  if (await useSql()) return sqlDeleteOrder(id);

  const db = await readDB();
  const before = db.orders.length;
  db.orders = db.orders.filter((o) => o.id !== id);
  if (db.orders.length === before) return false;
  await writeDB(db);
  return true;
}

// ---------------------------------------------------------------------------
// Quotations
//
// A price asked for, worked out before the piece exists. The same two stores
// and the same numbering an order has, for the same reasons: against the
// document the counter is read, raised and written back in one pass, and
// against D1 the number is taken by the database inside the transaction that
// writes the row, so two quotations saved in the very same moment cannot share
// one number and none is skipped.
//
// Nothing in here prices anything. A quotation's figures are worked out on the
// way out, from today's price list, so changing a rate moves every quotation —
// which is how the stock book behaves and what the owner asked for.
// ---------------------------------------------------------------------------

export async function listQuotations(): Promise<Quotation[]> {
  const quotations = (await useSql())
    ? await sqlListQuotations()
    : (await readDB()).quotations;
  return quotations
    .map((q) => ({ ...q, lines: q.lines || [] }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function getQuotation(id: string): Promise<Quotation | null> {
  const quotation = (await useSql())
    ? await sqlGetQuotation(id)
    : (await readDB()).quotations.find((q) => q.id === id) || null;
  return quotation ? { ...quotation, lines: quotation.lines || [] } : null;
}

export async function createQuotation(input: NewQuotation): Promise<Quotation> {
  const date = input.date || todayInput();
  const fy = fyFromInput(date);
  const key = quotationCounterKey(fy);
  const now = new Date().toISOString();

  // The caller's fields first, then the ones the portal stamps, exactly as an
  // order is built: so a field added to a quotation next year arrives here
  // without being listed again, and so nothing a caller passes can set the
  // number, the moment or the order it became.
  const build = (seq: number): Quotation => ({
    ...input,
    date,
    id: quotationIdFor(fy, seq),
    quotationNo: quotationNoFor(fy, seq),
    fy,
    seq,
    createdAt: now,
    updatedAt: now,
  });

  if (await useSql()) {
    // Serial 0 as a placeholder; the database takes the real one inside the
    // transaction that writes the row.
    return sqlCreateQuotation(build(0), key, {
      id: numberTemplate((seq) => quotationIdFor(fy, seq)),
      no: numberTemplate((seq) => quotationNoFor(fy, seq)),
    });
  }

  const db = await readDB();
  const seq = (db.counters[key] || 0) + 1;
  db.counters[key] = seq;
  const quotation = build(seq);
  db.quotations.push(quotation);
  await writeDB(db);
  return quotation;
}

// Next serial for a given date's financial year — for the live form preview
// only. Nothing is taken: the save takes its own number, and if somebody saves
// first the preview was a guess and the saved quotation is right.
export async function peekNextQuotationNo(dateInput: string): Promise<string> {
  const fy = fyFromInput(dateInput || todayInput());
  const key = quotationCounterKey(fy);
  if (await useSql()) return quotationNoFor(fy, (await sqlCounter(key)) + 1);

  const db = await readDB();
  return quotationNoFor(fy, (db.counters[key] || 0) + 1);
}

// What changes about a saved quotation: the picture, which can be added after
// it was written; the order it became; and the owner's pricing, which is the
// second sitting on the same record and can be done again when a customer
// argues about the price. The number and the hand that wrote it never move.
function quotationWith(quotation: Quotation, patch: QuotationPatch): Quotation {
  return {
    ...quotation,
    ...patch,
    // The number, the moment and who wrote it are put back after the patch.
    id: quotation.id,
    quotationNo: quotation.quotationNo,
    fy: quotation.fy,
    seq: quotation.seq,
    createdAt: quotation.createdAt,
    enteredBy: quotation.enteredBy,
    updatedAt: new Date().toISOString(),
  };
}

export async function updateQuotation(
  id: string,
  patch: QuotationPatch
): Promise<Quotation | null> {
  if (await useSql()) {
    const quotation = await sqlGetQuotation(id);
    if (!quotation) return null;
    const updated = quotationWith(quotation, patch);
    await sqlPutQuotation(updated);
    return updated;
  }

  const db = await readDB();
  const i = db.quotations.findIndex((q) => q.id === id);
  if (i === -1) return null;
  db.quotations[i] = quotationWith(db.quotations[i], patch);
  await writeDB(db);
  return db.quotations[i];
}

export async function deleteQuotation(id: string): Promise<boolean> {
  if (await useSql()) return sqlDeleteQuotation(id);

  const db = await readDB();
  const before = db.quotations.length;
  db.quotations = db.quotations.filter((q) => q.id !== id);
  if (db.quotations.length === before) return false;
  await writeDB(db);
  return true;
}

// ---------------------------------------------------------------------------
// CAD requests
//
// A factory asked to draw a piece before it is ordered. The same two stores and
// the same numbering a quotation has: against D1 the number is taken inside
// the transaction that writes the row, against the document the counter is
// read, raised and written back in one pass.
// ---------------------------------------------------------------------------

// The list, as the list page needs it and no more. Against D1 the request
// itself is never read; against the document it already has been, because that
// is what reading the document costs, so only the rows are handed on.
export async function listCadRows(): Promise<CadRow[]> {
  if (await useSql()) return sqlListCadRows();
  return (await readDB()).cadRequests
    .map(cadRowOf)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function cadNormal(r: CadRequest): CadRequest {
  return {
    ...r,
    refPhotos: r.refPhotos || [],
    cadImages: r.cadImages || [],
    log: r.log || [],
  };
}

export async function getCadRequest(id: string): Promise<CadRequest | null> {
  const found = (await useSql())
    ? await sqlGetCadRequest(id)
    : (await readDB()).cadRequests.find((r) => r.id === id) || null;
  return found ? cadNormal(found) : null;
}

export async function peekNextCadNo(dateInput: string): Promise<string> {
  const fy = fyFromInput(dateInput || todayInput());
  const key = cadCounterKey(fy);
  if (await useSql()) return cadNoFor(fy, (await sqlCounter(key)) + 1);
  const db = await readDB();
  return cadNoFor(fy, (db.counters[key] || 0) + 1);
}

function cadLog(action: CadAction, by: string, note?: string) {
  return {
    id: randomUUID(),
    at: new Date().toISOString(),
    by,
    action,
    ...(note ? { note } : {}),
  };
}

export async function createCadRequest(input: NewCadRequest): Promise<CadRequest> {
  const date = todayInput();
  const fy = fyFromInput(date);
  const key = cadCounterKey(fy);
  const now = new Date().toISOString();

  // The caller's fields first, then the portal's: the number, the moment, the
  // state it starts in and the first line of its trail cannot be sent.
  const build = (seq: number): CadRequest => ({
    ...input,
    id: cadIdFor(fy, seq),
    cadNo: cadNoFor(fy, seq),
    fy,
    seq,
    date,
    status: "sent",
    cadImages: [],
    log: [cadLog("raised", input.enteredBy)],
    createdAt: now,
    updatedAt: now,
  });

  if (await useSql()) {
    return sqlCreateCadRequest(build(0), key, {
      id: numberTemplate((seq) => cadIdFor(fy, seq)),
      no: numberTemplate((seq) => cadNoFor(fy, seq)),
    });
  }

  const db = await readDB();
  const seq = (db.counters[key] || 0) + 1;
  db.counters[key] = seq;
  const request = build(seq);
  db.cadRequests.push(request);
  await writeDB(db);
  return request;
}

// A change, with the line of the trail that says who made it. The number, the
// moment, who raised it and the trail so far are put back after the patch, so
// no caller can rewrite them however it is called.
function cadWith(
  r: CadRequest,
  patch: CadPatch,
  entry: { action: CadAction; by: string; note?: string }
): CadRequest {
  return {
    ...r,
    ...patch,
    id: r.id,
    cadNo: r.cadNo,
    fy: r.fy,
    seq: r.seq,
    date: r.date,
    createdAt: r.createdAt,
    enteredBy: r.enteredBy,
    log: [...(r.log || []), cadLog(entry.action, entry.by, entry.note)],
    updatedAt: new Date().toISOString(),
  };
}

// `check` is asked of the request as it is read inside this save, not as the
// caller last saw it, so a decision is taken on the record and not on a page
// that has gone stale. It answers with a refusal, or nothing to go ahead.
export async function changeCadRequest(
  id: string,
  change: (r: CadRequest) => CadPatch,
  entry: { action: CadAction; by: string; note?: string },
  check?: (r: CadRequest) => string
): Promise<{ request: CadRequest } | { refused: string } | null> {
  if (await useSql()) {
    const found = await sqlGetCadRequest(id);
    if (!found) return null;
    const r = cadNormal(found);
    const refused = check ? check(r) : "";
    if (refused) return { refused };
    const updated = cadWith(r, change(r), entry);
    await sqlPutCadRequest(updated);
    return { request: updated };
  }

  const db = await readDB();
  const i = db.cadRequests.findIndex((x) => x.id === id);
  if (i === -1) return null;
  const r = cadNormal(db.cadRequests[i]);
  const refused = check ? check(r) : "";
  if (refused) return { refused };
  db.cadRequests[i] = cadWith(r, change(r), entry);
  await writeDB(db);
  return { request: db.cadRequests[i] };
}

export async function deleteCadRequest(id: string): Promise<boolean> {
  if (await useSql()) return sqlDeleteCadRequest(id);

  const db = await readDB();
  const before = db.cadRequests.length;
  db.cadRequests = db.cadRequests.filter((r) => r.id !== id);
  if (db.cadRequests.length === before) return false;
  await writeDB(db);
  return true;
}

// ---------------------------------------------------------------------------
// Inward job cards
//
// One card per box of a parcel from a manufacturer. The same two stores and the
// same numbering a CAD request has, except that a parcel's one to three boxes
// are saved together and take consecutive numbers. Against D1 every number is
// taken inside the one transaction that writes the cards; against the
// document the counter is read, raised by the number of boxes and written back
// in one pass, which is how that path has always numbered (HANDOVER.md, known
// item 6).
// ---------------------------------------------------------------------------

// The list, as the list page needs it, narrowed and capped. Against D1 the
// cards themselves are never read; against the document they already have
// been, because that is what reading the document costs.
export async function listJobCardRows(f: JobCardFilter): Promise<JobCardRow[]> {
  if (await useSql()) return sqlListJobCardRows(f);
  return (await readDB()).jobCards
    .map(jobCardRowOf)
    .filter((r) => matchesJobCard(r, f))
    .sort(compareJobCardRows)
    .slice(0, JOB_CARD_LIST_CAP + 1);
}

// One card, or every box of one parcel in box order, for printing.
export async function jobCardsForPrint(
  by: { id: string } | { parcelId: string }
): Promise<JobCard[]> {
  if (await useSql()) return sqlJobCardsForPrint(by);
  const all = (await readDB()).jobCards;
  return "id" in by
    ? all.filter((c) => c.id === by.id)
    : all.filter((c) => c.parcelId === by.parcelId).sort((a, b) => a.boxNo - b.boxNo);
}

export async function peekNextJobCardNo(receivedAt: string): Promise<string> {
  const fy = fyFromInput((receivedAt || "").slice(0, 10) || todayInput());
  const key = jobCardCounterKey(fy);
  if (await useSql()) return jobCardNoFor(fy, (await sqlCounter(key)) + 1);
  const db = await readDB();
  return jobCardNoFor(fy, (db.counters[key] || 0) + 1);
}

// The orders a box can be for, as the picker shows them. Never the orders
// whole: the picker needs the number, what is being made and for whom.
export async function listOrderRefs(): Promise<OrderRef[]> {
  if (await useSql()) return sqlOrderRefs();
  return (await readDB()).orders
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((o) => ({
      id: o.id, orderNo: o.orderNo, customer: o.customer || "", productName: o.productName || "",
    }));
}

export async function getOrderRef(id: string): Promise<OrderRef | null> {
  if (await useSql()) return sqlOrderRef(id);
  const o = (await readDB()).orders.find((x) => x.id === id);
  return o
    ? { id: o.id, orderNo: o.orderNo, customer: o.customer || "", productName: o.productName || "" }
    : null;
}

// A parcel, saved as one card per box.
//
// `orders` is every order a box picked, already read by the caller from this
// store, so the card records the order's own number and words and never what
// the browser said they were.
export async function createJobCards(
  parcel: ParcelInput,
  orders: Map<string, OrderRef>,
  enteredBy: string
): Promise<JobCard[]> {
  const fy = fyFromInput(parcel.receivedAt.slice(0, 10));
  const key = jobCardCounterKey(fy);
  const now = new Date().toISOString();
  const parcelId = randomUUID();
  const boxCount = parcel.boxes.length;

  const build = (box: ParcelInput["boxes"][number], i: number, seq: number): JobCard => {
    const order = box.orderId ? orders.get(box.orderId) : undefined;
    return {
      id: jobCardIdFor(fy, seq),
      cardNo: jobCardNoFor(fy, seq),
      fy,
      seq,
      parcelId,
      mfg: parcel.mfg,
      challanNo: parcel.challanNo,
      receivedAt: parcel.receivedAt,
      parcelPcs: parcel.parcelPcs,
      boxNo: i + 1,
      boxCount,
      priority: box.priority,
      pcs: box.pcs,
      ...(order
        ? { orderId: order.id, orderNo: order.orderNo, orderWhat: orderWhatOf(order) }
        : box.client ? { client: box.client } : {}),
      enteredBy,
      createdAt: now,
      updatedAt: now,
    };
  };

  if (await useSql()) {
    // Built with serial 0; the database puts in each one's real number.
    return sqlCreateJobCards(parcel.boxes.map((b, i) => build(b, i, 0)), key, {
      id: numberTemplate((seq) => jobCardIdFor(fy, seq)),
      no: numberTemplate((seq) => jobCardNoFor(fy, seq)),
    });
  }

  const db = await readDB();
  const first = (db.counters[key] || 0) + 1;
  db.counters[key] = first + boxCount - 1;
  const cards = parcel.boxes.map((b, i) => build(b, i, first + i));
  db.jobCards.push(...cards);
  await writeDB(db);
  return cards;
}

// --- One card, after it is printed --------------------------------------------
//
// Data entry writing the stock numbers, and QC recording what failed. Every
// change goes in only if the card is still as it was read: in the state the
// change needs, and at the change count (rev) read before the change was
// worked out. Against D1 that is the WHERE of the statement that writes, so
// it holds however many people press save at once. Against the document it is
// checked on a fresh read just before the write, which is as strong as that
// path's writes have ever been (HANDOVER.md, known item 6).

export async function getJobCard(id: string): Promise<JobCard | null> {
  if (await useSql()) return sqlGetJobCard(id);
  return (await readDB()).jobCards.find((c) => c.id === id) || null;
}

// --- Deleting cards (admin only) ----------------------------------------------
//
// Only the cards named go. Nothing else is changed: a card split from one of
// them, or the card one of them was split from, keeps its own record and the
// pages say "(deleted)" where the link would be. The counter is not moved
// back, so a deleted card's number is never used again. Its stock numbers are
// free for another card at once, because the clash check reads the cards.

// The most one request may carry. The list sends bigger selections in steps.
export const JOB_CARD_DELETE_MAX = 50;

export async function deleteJobCards(
  ids: string[]
): Promise<{ deleted: string[]; missing: string[] }> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { deleted: [], missing: [] };
  let gone: { id: string; cardNo: string }[];
  if (await useSql()) {
    gone = await sqlDeleteJobCards(unique);
  } else {
    // One read and one write of the document, whatever the count.
    const db = await readDB();
    const wanted = new Set(unique);
    gone = db.jobCards.filter((c) => wanted.has(c.id)).map((c) => ({ id: c.id, cardNo: c.cardNo }));
    if (gone.length) {
      db.jobCards = db.jobCards.filter((c) => !wanted.has(c.id));
      await writeDB(db);
    }
  }
  const goneIds = new Set(gone.map((c) => c.id));
  return { deleted: gone.map((c) => c.cardNo), missing: unique.filter((id) => !goneIds.has(id)) };
}

// Which of these card numbers are still in the book. See sqlJobCardNosIn.
export async function jobCardNosIn(cardNos: string[]): Promise<Set<string>> {
  const unique = [...new Set(cardNos.filter(Boolean))];
  if (unique.length === 0) return new Set();
  if (await useSql()) return new Set(await sqlJobCardNosIn(unique));
  const wanted = new Set(unique);
  return new Set((await readDB()).jobCards.map((c) => c.cardNo).filter((n) => wanted.has(n)));
}

// Which of these stock numbers another open card holds. See sqlJobCardClashes.
export async function jobCardClashes(
  keys: string[],
  exceptId: string
): Promise<{ key: string; cardNo: string }[]> {
  if (await useSql()) return sqlJobCardClashes(keys, exceptId);
  return clashesIn((await readDB()).jobCards, keys, exceptId);
}

// Which of these stock numbers are on any card, whatever its state. See
// sqlJobCardsForStockNos.
export async function jobCardsForStockNos(
  keys: string[]
): Promise<{ key: string; cardNo: string }[]> {
  if (keys.length === 0) return [];
  if (await useSql()) return sqlJobCardsForStockNos(keys);
  const wanted = new Set(keys);
  const out: { key: string; cardNo: string }[] = [];
  for (const c of (await readDB()).jobCards) {
    for (const n of c.stockNos || []) {
      const k = stockKey(n);
      if (wanted.has(k)) out.push({ key: k, cardNo: c.cardNo });
    }
  }
  return out;
}

function clashesIn(cards: JobCard[], keys: string[], exceptId: string) {
  const wanted = new Set(keys);
  const out: { key: string; cardNo: string }[] = [];
  for (const c of cards) {
    const st = jobCardStatus(c);
    if (c.id === exceptId || st === "failed" || st === "closed") continue;
    for (const n of c.stockNos || []) {
      const k = stockKey(n);
      if (wanted.has(k)) out.push({ key: k, cardNo: c.cardNo });
    }
  }
  return out;
}

export type CardChange<T> =
  | { ok: true; value: T }
  | { ok: false; code: 400 | 404 | 409; error: string };

export const CARD_CHANGED =
  "Somebody else changed this card while you had it open. Nothing was saved. Open the card again and check it.";
export const CARD_LOCKED =
  "This card has been through QC, so its stock numbers can no longer be changed.";
export const QC_DONE = "QC has already been recorded on this card. Nothing was changed.";
export const QC_NOT_YET = "QC comes after Photo shoot. Mark the steps before it done first.";
const CARD_GONE = "This job card was not found.";

// Why a change was refused, read off the card as it now stands.
function refusal(
  cur: JobCard | null,
  rev: number,
  wanted: "editable" | "ready",
  clashes: { key: string; cardNo: string }[] = [],
  spelt: Map<string, string> = new Map()
): CardChange<never> {
  if (!cur) return { ok: false, code: 404, error: CARD_GONE };
  if (wanted === "editable" && !stockNosEditable(cur)) return { ok: false, code: 409, error: CARD_LOCKED };
  if (wanted === "ready" && !canSplit(cur)) {
    return { ok: false, code: 409, error: stepsOf(cur).length < QC_STEP - 1 ? QC_NOT_YET : QC_DONE };
  }
  if ((cur.rev || 0) !== rev) return { ok: false, code: 409, error: CARD_CHANGED };
  if (clashes.length) {
    return {
      ok: false, code: 400,
      error: heldElsewhere(clashes.map((c) => ({ stockNo: spelt.get(c.key) || c.key, cardNo: c.cardNo }))),
    };
  }
  return { ok: false, code: 409, error: CARD_CHANGED };
}

// The stock numbers written into a card. `read` is the card as the caller read
// it and checked the numbers against; `stockNos` are already checked against
// the Stock Book and spelt the way it spells them.
export async function writeJobCardStock(
  read: JobCard,
  stockNos: string[],
  by: string
): Promise<CardChange<JobCard>> {
  const rev = read.rev || 0;
  const now = new Date().toISOString();
  const next: JobCard = {
    ...read,
    stockNos,
    status: "ready",
    rev: rev + 1,
    updatedAt: now,
    trail: [
      ...(read.trail || []),
      { kind: "stock", at: now, by, count: stockNos.length, corrected: (read.stockNos || []).length > 0 },
    ],
  };
  const keys = stockNos.map(stockKey);
  const spelt = new Map(stockNos.map((n) => [stockKey(n), n]));

  if (await useSql()) {
    if (await sqlSaveJobCardStock(next, rev)) return { ok: true, value: next };
    const cur = await sqlGetJobCard(read.id);
    return refusal(cur, rev, "editable", cur ? await sqlJobCardClashes(keys, read.id) : [], spelt);
  }

  const db = await readDB();
  const i = db.jobCards.findIndex((c) => c.id === read.id);
  const cur = i >= 0 ? db.jobCards[i] : null;
  const clashes = clashesIn(db.jobCards, keys, read.id);
  if (!cur || !stockNosEditable(cur) || (cur.rev || 0) !== rev || clashes.length) {
    return refusal(cur, rev, "editable", clashes, spelt);
  }
  db.jobCards[i] = next;
  await writeDB(db);
  return { ok: true, value: next };
}

// QC's result for a card. `failed` and `passed` are already checked against
// the card as read (readSplit in jobCardConfig.ts).
//
// Some failed: they move to a new card, under the next number in the same
// book, which goes back to the manufacturer; this card keeps the rest. All
// failed: no new card, this one goes back.
export async function qcJobCard(
  read: JobCard,
  failed: QcFailure[],
  passed: string[],
  by: string,
  remarks = ""
): Promise<CardChange<{ card: JobCard; child?: JobCard }>> {
  const rev = read.rev || 0;
  const now = new Date().toISOString();
  // QC is step 5: what it looked at is the box as it stood, and what failed
  // leaves the box.
  const qcStep: JobStep = {
    step: QC_STEP, counted: expectedPcs(read), held: [], failed: failed.length,
    ...(remarks ? { remarks } : {}), by, at: now,
  };
  const steps = [...stepsOf(read), qcStep];

  if (passed.length === 0) {
    const next: JobCard = {
      ...read,
      status: "failed",
      qcFailed: failed,
      steps,
      rev: rev + 1,
      updatedAt: now,
      trail: [...(read.trail || []), { kind: "failed", at: now, by, failed: failed.length }],
    };
    if (await useSql()) {
      if (await sqlFailJobCard(next, rev)) return { ok: true, value: { card: next } };
      return refusal(await sqlGetJobCard(read.id), rev, "ready");
    }
    const db = await readDB();
    const i = db.jobCards.findIndex((c) => c.id === read.id);
    const cur = i >= 0 ? db.jobCards[i] : null;
    if (!cur || !canSplit(cur) || (cur.rev || 0) !== rev) return refusal(cur, rev, "ready");
    db.jobCards[i] = next;
    await writeDB(db);
    return { ok: true, value: { card: next } };
  }

  const fy = read.fy;
  const key = jobCardCounterKey(fy);
  // The new card carries what the box came in with, so it reads as the same
  // parcel to the manufacturer. Its own parcel id, because it is its own box
  // now: reprinting the parcel prints the boxes that stayed.
  const child = (seq: number): JobCard => ({
    id: jobCardIdFor(fy, seq),
    cardNo: jobCardNoFor(fy, seq),
    fy,
    seq,
    parcelId: randomUUID(),
    mfg: read.mfg,
    challanNo: read.challanNo,
    receivedAt: read.receivedAt,
    parcelPcs: read.parcelPcs,
    boxNo: read.boxNo,
    boxCount: read.boxCount,
    priority: read.priority,
    pcs: failed.length,
    ...(read.orderId ? { orderId: read.orderId, orderNo: read.orderNo, orderWhat: read.orderWhat } : {}),
    ...(read.client ? { client: read.client } : {}),
    enteredBy: by,
    createdAt: now,
    updatedAt: now,
    status: "failed",
    stockNos: failed.map((f) => f.stockNo),
    qcFailed: failed,
    splitFrom: { id: read.id, cardNo: read.cardNo },
    rev: 1,
    trail: [{ kind: "splitFrom", at: now, by, failed: failed.length }],
  });
  // The box keeps its passed pieces and any held at an earlier step: a held
  // piece was taken out of the box, not off the card.
  const failedKeys = new Set(failed.map((f) => stockKey(f.stockNo)));
  const parent = (to: { id: string; cardNo: string }): JobCard => ({
    ...read,
    pcs: read.pcs - failed.length,
    receivedPcs: read.pcs,
    stockNos: (read.stockNos || []).filter((n) => !failedKeys.has(stockKey(n))),
    status: "split",
    splitTo: { ...to, pcs: failed.length },
    steps,
    rev: rev + 1,
    updatedAt: now,
    trail: [...(read.trail || []), { kind: "split", at: now, by, failed: failed.length, passed: passed.length }],
  });

  if (await useSql()) {
    // Built with serial 0 and a blank link; the database puts in the number
    // and writes the link from it.
    const done = await sqlSplitJobCard(parent({ id: "", cardNo: "" }), child(0), rev, key, {
      id: numberTemplate((seq) => jobCardIdFor(fy, seq)),
      no: numberTemplate((seq) => jobCardNoFor(fy, seq)),
    });
    if (done) return { ok: true, value: { card: done.parent, child: done.child } };
    return refusal(await sqlGetJobCard(read.id), rev, "ready");
  }

  const db = await readDB();
  const i = db.jobCards.findIndex((c) => c.id === read.id);
  const cur = i >= 0 ? db.jobCards[i] : null;
  if (!cur || !canSplit(cur) || (cur.rev || 0) !== rev) return refusal(cur, rev, "ready");
  const seq = (db.counters[key] || 0) + 1;
  db.counters[key] = seq;
  const made = child(seq);
  const kept = parent({ id: made.id, cardNo: made.cardNo });
  db.jobCards[i] = kept;
  db.jobCards.push(made);
  await writeDB(db);
  return { ok: true, value: { card: kept, child: made } };
}

// QC with nothing failed: step 5 done, the box goes on whole. Only from
// "ready", at the change count read, like a split.
export async function qcPassJobCard(
  read: JobCard,
  by: string,
  remarks = ""
): Promise<CardChange<JobCard>> {
  const rev = read.rev || 0;
  const now = new Date().toISOString();
  const counted = expectedPcs(read);
  const next: JobCard = {
    ...read,
    steps: [
      ...stepsOf(read),
      { step: QC_STEP, counted, held: [], failed: 0, ...(remarks ? { remarks } : {}), by, at: now },
    ],
    rev: rev + 1,
    updatedAt: now,
    trail: [...(read.trail || []), { kind: "passed", at: now, by, passed: counted }],
  };
  return changeJobCard(read, next, ["ready"], QC_STEP);
}

// A step marked done. `step` is already read against the card as read
// (readStep in jobCardConfig.ts). Step 6 closes the card: readStep has
// already found that what was sent and what was held make up the box.
//
// A card split before steps were kept gets its earlier steps written as done
// before step tracking (stepsOf), so the record says what the page showed.
export async function markJobCardStep(
  read: JobCard,
  step: Omit<JobStep, "by" | "at">,
  by: string
): Promise<CardChange<JobCard>> {
  const rev = read.rev || 0;
  const now = new Date().toISOString();
  const done: JobStep = { ...step, by, at: now };
  const next: JobCard = {
    ...read,
    steps: [...stepsOf(read), done],
    ...(step.step === LAST_STEP ? { status: "closed" as const } : {}),
    rev: rev + 1,
    updatedAt: now,
    trail: [
      ...(read.trail || []),
      {
        kind: "step", at: now, by, step: step.step, counted: step.counted, held: step.held.length,
        ...(step.dest ? { dest: step.dest } : {}),
      },
    ],
  };
  return changeJobCard(read, next, ["missing", "ready", "split"], step.step);
}

// The last step taken back, by an admin, with why. Only on an open card, so
// the state stays what it was; what the step held goes back with it.
export async function undoJobCardStep(
  read: JobCard,
  stepNo: number,
  reason: string,
  by: string
): Promise<CardChange<JobCard>> {
  const rev = read.rev || 0;
  const now = new Date().toISOString();
  const steps = stepsOf(read);
  const next: JobCard = {
    ...read,
    steps: steps.slice(0, -1),
    rev: rev + 1,
    updatedAt: now,
    trail: [...(read.trail || []), { kind: "undo", at: now, by, step: stepNo, reason }],
  };
  return changeJobCard(read, next, ["missing", "ready", "split"]);
}

// One card written whole, only if it is still in one of `statuses` at the
// change count it was read at. Against D1 that is the statement's WHERE;
// against the document, a fresh read just before the write.
//
// Refused, the card as it now stands says why: gone, or the same step already
// marked done by somebody else (named, with when), or changed some other way.
async function changeJobCard(
  read: JobCard,
  next: JobCard,
  statuses: string[],
  marking?: number
): Promise<CardChange<JobCard>> {
  const rev = read.rev || 0;
  const why = (cur: JobCard | null): CardChange<never> => {
    if (!cur) return { ok: false, code: 404, error: CARD_GONE };
    const already = marking ? stepsOf(cur).find((s) => s.step === marking) : undefined;
    if (already && !already.legacy) {
      return {
        ok: false, code: 409,
        error: `${stepLabel(marking!)} has just been marked done by ${already.by}. Nothing was saved. Open the card again.`,
      };
    }
    return { ok: false, code: 409, error: CARD_CHANGED };
  };

  if (await useSql()) {
    if (await sqlUpdateJobCardIf(next, rev, statuses)) return { ok: true, value: next };
    return why(await sqlGetJobCard(read.id));
  }

  const db = await readDB();
  const i = db.jobCards.findIndex((c) => c.id === read.id);
  const cur = i >= 0 ? db.jobCards[i] : null;
  if (!cur || !statuses.includes(jobCardStatus(cur)) || (cur.rev || 0) !== rev) return why(cur);
  db.jobCards[i] = next;
  await writeDB(db);
  return { ok: true, value: next };
}

export async function listEvents(): Promise<StockEvent[]> {
  if (await useSql()) return sqlListEvents();
  return (await readDB()).events;
}

export async function getMemoWithEvents(
  id: string
): Promise<{ memo: Memo; events: StockEvent[] } | null> {
  if (await useSql()) {
    const found = await sqlGetMemoWithEvents(id);
    return found ? { memo: normalize(found.memo), events: found.events } : null;
  }

  const db = await readDB();
  const memo = db.memos.find((m) => m.id === id);
  if (!memo) return null;
  return { memo, events: db.events.filter((e) => e.memoId === id) };
}

export type NewStockEvent = {
  stockNo: string;
  outcome: StockOutcome;
  replacedBy?: string;
  note?: string;
  onDate?: string; // yyyy-mm-dd
};

// Append outcomes for one memo. Nothing is overwritten: recording the same
// stock number twice leaves both entries, and the later one becomes current.
export async function recordStockEvents(
  memoId: string,
  entries: NewStockEvent[],
  by: string
): Promise<{ ok: true; added: number } | { ok: false; error: string }> {
  // What the outcomes are checked against: the stock numbers actually on the
  // memo, and its printed number for the message. On D1 that is two columns of
  // one row; on the document it is the whole document, which the write below
  // needs in hand anyway.
  const sql = await useSql();
  const db = sql ? null : await readDB();
  const memo = sql
    ? await sqlMemoItems(memoId)
    : db!.memos.find((m) => m.id === memoId) || null;
  if (!memo) return { ok: false, error: "Memo not found." };

  const onMemo = new Set(memo.items.flatMap((it) => it.stockNos));
  const at = new Date().toISOString();
  const events: StockEvent[] = [];

  for (const e of entries) {
    if (!onMemo.has(e.stockNo)) {
      return { ok: false, error: `${e.stockNo} is not on memo ${memo.memoNo}.` };
    }
    if (e.outcome === "exchanged" && !e.replacedBy) {
      return { ok: false, error: `Give the replacement stock number for ${e.stockNo}.` };
    }
    events.push({
      id: randomUUID(),
      memoId,
      memoNo: memo.memoNo,
      stockNo: e.stockNo,
      outcome: e.outcome,
      replacedBy: e.replacedBy || undefined,
      note: e.note || undefined,
      onDate: e.onDate || at.slice(0, 10),
      at,
      by,
    });
  }

  if (sql) {
    // One statement however many pieces were settled at once.
    await sqlAddEvents(events);
  } else {
    db!.events.push(...events);
    await writeDB(db!);
  }
  return { ok: true, added: entries.length };
}

export type LedgerEntry = {
  memoId: string;
  memoNo: string;
  kind: MemoKind;
  to: string;
  date: string;
  type: string;
  outcome: StockOutcome | null;
  event?: StockEvent;
};

// Everywhere a stock number has been: every memo it went out on, newest first,
// with what became of it each time.
export async function stockHistory(stockNo: string): Promise<LedgerEntry[]> {
  const wanted = stockNo.trim().toUpperCase();
  const sql = await useSql();

  // On D1 only the memos that can mention this piece and only this piece's
  // outcomes. On the document there is nothing to narrow: it is all one read.
  const db = sql ? null : await readDB();
  const memos = sql ? await sqlMemosWithItems(wanted) : db!.memos;
  const events = sql ? await sqlEventsForStock(wanted) : db!.events;

  const out: LedgerEntry[] = [];
  for (const m of memos) {
    const line = linesFor(m.id, m.items, events).find((l) => l.stockNo === wanted);
    if (!line) continue;
    out.push({
      memoId: m.id,
      memoNo: m.memoNo,
      kind: m.kind,
      to: m.to,
      date: m.date,
      type: line.type,
      outcome: line.outcome,
      event: line.event,
    });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

// --- Several stock numbers at once, for the audit ----------------------------

// One memo a piece went out on, and what became of it that time.
export type MemoStockFinding = {
  memoId: string;
  memoNo: string;
  kind: MemoKind;
  to: string;
  date: string;
  purpose: string;
  type: string; // the item type it was listed under
  // The number as the memo spells it, so a finding is never passed off as
  // having been written the way it was asked for.
  storedNo: string;
  outcome: StockOutcome | null;
  event?: StockEvent;
};

// Every memo each of these stock numbers went out on, newest first.
//
// stockHistory() answers this for one number, and a report on fifty numbers
// must not be fifty of those: the narrowing is done once for the whole list.
// What is not done a second time is the reading — the standing of a piece on a
// memo is linesFor()'s answer, latest event wins, which is what the ledger and
// the memo page show.
export async function memosForStockNos(
  keys: string[]
): Promise<Map<string, MemoStockFinding[]>> {
  const out = new Map<string, MemoStockFinding[]>();
  if (keys.length === 0) return out;
  const wanted = new Set(keys);

  const sql = await useSql();
  // On D1 only the memos that can mention one of these pieces and only these
  // pieces' outcomes. On the document there is nothing to narrow in the store:
  // it is one read, and the narrowing happens here.
  const db = sql ? null : await readDB();
  const memos: MemoStockRow[] = sql
    ? await sqlMemosWithStockNos(keys)
    : db!.memos
        .filter((m) =>
          (m.items || []).some((it) =>
            (it.stockNos || []).some((no) => wanted.has(stockKey(no)))
          )
        )
        .map((m) => ({
          id: m.id, memoNo: m.memoNo, kind: m.kind, to: m.to,
          date: m.date, purpose: m.purpose, items: m.items,
        }));
  const events = sql ? await sqlEventsForStockNos(keys) : db!.events;

  for (const m of memos) {
    for (const line of linesFor(m.id, m.items, events)) {
      const key = stockKey(line.stockNo);
      if (!wanted.has(key)) continue;
      const found = out.get(key) || [];
      found.push({
        memoId: m.id,
        memoNo: m.memoNo,
        kind: m.kind,
        to: m.to,
        date: m.date,
        purpose: m.purpose,
        type: line.type,
        storedNo: line.stockNo,
        outcome: line.outcome,
        event: line.event,
      });
      out.set(key, found);
    }
  }

  // Newest first, as the ledger shows a piece's history.
  for (const found of out.values()) found.sort((a, b) => (a.date < b.date ? 1 : -1));
  return out;
}

// Every stock number the business has ever put on a memo, with where it is now.
export async function stockIndex(): Promise<
  { stockNo: string; type: string; memos: number; current: StockOutcome | null; lastMemoNo: string; lastDate: string }[]
> {
  const sql = await useSql();
  // The stock rows of every memo and nothing else: no recipient details, no
  // gold rows, no whole records.
  const db = sql ? null : await readDB();
  const memos = sql ? await sqlMemosWithItems() : db!.memos;
  const events = sql ? await sqlListEvents() : db!.events;

  const byStock = new Map<string, { type: string; memos: number; current: StockOutcome | null; lastMemoNo: string; lastDate: string }>();

  const chronological = [...memos].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const m of chronological) {
    for (const line of linesFor(m.id, m.items, events)) {
      const prev = byStock.get(line.stockNo);
      byStock.set(line.stockNo, {
        type: line.type || prev?.type || "",
        memos: (prev?.memos || 0) + 1,
        current: line.outcome, // latest memo wins, so this is where it stands now
        lastMemoNo: m.memoNo,
        lastDate: m.date,
      });
    }
  }
  return [...byStock.entries()]
    .map(([stockNo, v]) => ({ stockNo, ...v }))
    .sort((a, b) => (a.lastDate < b.lastDate ? 1 : -1));
}

// Update an existing memo's details. The identity fields (id, memoNo, seq, fy,
// createdAt) are preserved — a memo keeps its number even if the date changes.
function memoWith(existing: Memo, patch: NewMemo): Memo {
  // A memo never changes kind — it keeps the number it was issued under, and
  // that number says which book it belongs to.
  const items = existing.kind === "gold" ? [] : patch.items || [];
  const goldItems = existing.kind === "gold" ? patch.goldItems || [] : [];
  return {
    ...existing,
    to: patch.to,
    through: patch.through,
    mobile: patch.mobile,
    date: patch.date || existing.date,
    purpose: patch.purpose,
    comment: patch.comment,
    items,
    goldItems,
    againstMemoNo: patch.againstMemoNo || undefined,
    totalPcs: totalOf(items),
    totalGrossWt: sumBy(goldItems, (r) => r.grossWt),
    totalFineWt: sumBy(goldItems, (r) => r.fineWt),
    updatedAt: new Date().toISOString(),
  };
}

export async function updateMemo(id: string, patch: NewMemo): Promise<Memo | null> {
  if (await useSql()) {
    const existing = await sqlGetMemo(id);
    if (!existing) return null;
    const updated = memoWith(normalize(existing), patch);
    // One row, written once. The rest of the book is not touched.
    await sqlPutMemo(updated);
    return updated;
  }

  const db = await readDB();
  const idx = db.memos.findIndex((m) => m.id === id);
  if (idx === -1) return null;
  const updated = memoWith(db.memos[idx], patch);
  db.memos[idx] = updated;
  await writeDB(db);
  return updated;
}

export async function deleteMemo(id: string): Promise<boolean> {
  if (await useSql()) return sqlDeleteMemo(id);

  const db = await readDB();
  const before = db.memos.length;
  db.memos = db.memos.filter((m) => m.id !== id);
  if (db.memos.length === before) return false;
  await writeDB(db);
  return true;
}

// Full database (counters + memos) for backup. Counters are included so a
// restore preserves the serial-number sequence.
export async function exportDb(): Promise<DB> {
  if (await useSql()) {
    const [counters, memos, events, orders, quotations, cadRequests, jobCards, parties] = await Promise.all([
      sqlCounters(),
      sqlListMemos(),
      sqlListEvents(),
      sqlListOrders(),
      // Same reasoning as the orders: a backup that left the quotation book out
      // would be a backup a restore could not put the quotation book back from.
      sqlListQuotations(),
      // And the CAD book, for the same reason.
      sqlListCadRequests(),
      // And the job cards.
      sqlListJobCards(),
      sqlAllParties(),
    ]);
    return {
      counters, memos: memos.map(normalize), events, orders, quotations, cadRequests, jobCards,
      parties,
    };
  }
  return readDB();
}

// Overwrite the entire database from a previously exported backup.
//
// This one does not follow the records into D1, and it says so rather than
// appearing to work. Replacing every record means emptying five tables and
// writing thousands of rows, which is more than one request may do and is the
// most destructive thing in the portal; it needs its own screen, its own
// confirmation and its own progress, not a quiet reuse of this. Until then the
// honest answer is that it cannot run.
//
// Writing the R2 document instead would be worse than refusing: the restore
// would report success, the office would carry on reading D1, and nobody would
// know the restore had not happened.
export async function importDb(db: DB): Promise<void> {
  if (await useSql()) {
    throw new Error(
      "The records are in the Cloudflare database now, and a restore cannot write to it yet. Nothing has been changed. The downloaded backup file is still good: ask for the restore to be built before using it."
    );
  }

  const safe: DB = {
    counters: db && typeof db.counters === "object" && db.counters ? db.counters : {},
    memos: Array.isArray(db?.memos) ? db.memos : [],
    // Restoring must bring the movement history back too, or a restore would
    // quietly reset every piece to "still out" and lose the audit trail.
    events: Array.isArray(db?.events) ? db.events : [],
    // Same reasoning as events: a restore that dropped this would erase the
    // whole order book.
    orders: Array.isArray(db?.orders) ? db.orders : [],
    // And the same again for the quotation book. A backup taken before
    // quotations existed has none, which restores as an empty book.
    quotations: Array.isArray(db?.quotations) ? db.quotations : [],
    // The CAD book likewise; a backup from before it existed has none.
    cadRequests: Array.isArray(db?.cadRequests) ? db.cadRequests : [],
    // Job cards likewise.
    jobCards: Array.isArray(db?.jobCards) ? db.jobCards : [],
    parties: Array.isArray(db?.parties) ? db.parties : [],
  };
  await writeDB(safe);
}
