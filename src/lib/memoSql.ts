// The memo module, in SQL.
//
// Everything here is the D1 half of memoStore.ts. The store itself decides
// which half to use; this file never does. It holds the queries and the two
// translations either side of them: a record in, a row out.
//
// Three rules shape all of it.
//
// One: a save is one row. That is the whole reason for the move, so nothing in
// here reads a book of memos in order to add one to it.
//
// Two: fifty queries per request, and never a query per record. Where several
// records have to go in at once the whole chunk is handed to one statement as
// JSON and SQLite expands it, so copying a hundred events costs one query
// rather than a hundred.
//
// Three: a number, once taken, is never taken twice and never skipped. See
// takeNextNumber() in sqlRecords.ts for how, which is the only genuinely subtle
// thing in any of this.
//
// Those three rules are the same for every module that has moved, so the
// statements that follow from them live in sqlRecords.ts and are used from here
// rather than written out again. What stays in this file is what is particular
// to memos: which columns, which counters, and the queries the memo screens
// ask.
import "server-only";
import { isMissingTable, sqlAll, sqlBatch, sqlFirst, sqlRun } from "./sql";
import {
  contains,
  guardedNumberCalls,
  insertRows,
  keyChunks,
  numberTemplate,
  putRow,
  sqlAllCounters,
  sqlCounterValue,
  sqlSetCounterValues,
  sqlSetFlagValue,
  sqlTableIds,
  stockKeyColumn,
  takeNextNumber,
  takeNextNumbers,
} from "./sqlRecords";
import {
  CAD_COLUMNS,
  CAD_TABLE,
  COUNTER_TABLE,
  EVENT_COLUMNS,
  EVENT_TABLE,
  FLAG_TABLE,
  JOB_CARD_COLUMNS,
  JOB_CARD_TABLE,
  MEMO_COLUMNS,
  MEMO_TABLE,
  ORDER_COLUMNS,
  ORDER_TABLE,
  PARTY_COLUMNS,
  PARTY_TABLE,
  QUOTATION_COLUMNS,
  QUOTATION_TABLE,
  addJobCardColumns,
  applyMemoSchema,
  isMissingColumn,
} from "./sqlSchema";
import { stockKey, type MemoHistoryFilters, type Party, type StockEvent } from "./memoFormat";
import type { Memo, MemoItem, GoldItem, Order } from "./memoStore";
import type { Quotation } from "./quotationConfig";
import { isCadStatus, type CadRequest, type CadRow } from "./cadConfig";
import {
  JOB_CARD_LIST_CAP, deptOf, isJobCardStatus, isJobPriority,
  type JobCard, type JobCardFilter, type JobCardRow, type JobDept, type OrderRef,
} from "./jobCardConfig";

// Where the memo book's counters live, said once and handed to the shared
// numbering. The memo tables keep their own counter table, so a restore of
// another module's counters can never reach these.
const MEMO_COUNTERS = (key: string) => ({ table: COUNTER_TABLE, key });

// Carried on from here so that everything speaking to the memo tables still
// has one place to import from, which is what memoStore and the copy do.
export { insertRows, numberTemplate };

// --- Memos -------------------------------------------------------------------

// The columns the memo history needs, which is every column except the record
// itself. Rebuilding the memo from these is lossless, because every field a
// memo has is one of them, and it means the list never reads `doc`, so the
// history costs the list's own columns rather than every memo in full.
const MEMO_LIST_COLUMNS = MEMO_COLUMNS.map((column) => column.name).join(", ");

type MemoRow = Record<string, unknown>;

const str = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const numOf = (value: unknown): number => {
  const n = Number(value);
  return isFinite(n) ? n : 0;
};

function parseArray<T>(value: unknown, what: string): T[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    // A row whose JSON column will not parse is a row written by something
    // other than this portal. Reading it as "no rows on the memo" is the
    // reading normalize() has always given a memo with no items, and it keeps
    // the history drawing instead of failing whole.
    console.error(`A memo's ${what} could not be read as JSON.`);
    return [];
  }
}

export function rowToMemo(row: MemoRow): Memo {
  // The two optional fields are left out altogether rather than set to
  // undefined, so a memo rebuilt from its columns is the same object as the
  // same memo read whole, down to which keys it has.
  const against = str(row.against_memo_no);
  const updated = str(row.updated_at);
  return {
    ...(against ? { againstMemoNo: against } : {}),
    ...(updated ? { updatedAt: updated } : {}),
    id: str(row.id),
    memoNo: str(row.memo_no),
    kind: row.kind === "gold" ? "gold" : "jewellery",
    fy: str(row.fy),
    seq: numOf(row.seq),
    to: str(row.to_party),
    through: str(row.through),
    mobile: str(row.mobile),
    date: str(row.memo_date),
    purpose: str(row.purpose),
    comment: str(row.comment),
    items: parseArray<MemoItem>(row.items, "items"),
    goldItems: parseArray<GoldItem>(row.gold_items, "gold rows"),
    totalPcs: numOf(row.total_pcs),
    totalGrossWt: numOf(row.total_gross_wt),
    totalFineWt: numOf(row.total_fine_wt),
    createdAt: str(row.created_at),
  };
}

function parseDoc<T>(row: { doc: string }): T {
  return JSON.parse(row.doc) as T;
}

export async function sqlListMemos(): Promise<Memo[]> {
  const rows = await sqlAll<{ doc: string }>(
    `SELECT doc FROM ${MEMO_TABLE} ORDER BY created_at DESC`
  );
  return rows.map(parseDoc<Memo>);
}

// The hot one: the memo history, which is the page the office keeps open.
//
// It used to read every memo and every stock event whole and hand them all to
// the browser to work out each memo's status. With thousands of each that is
// more processor time than one request is allowed, and the Worker was stopped
// part way (Cloudflare error 1102). So the database does the work: it narrows
// the memos, counts each memo's pieces and how many of them have an outcome,
// and returns one page of small rows. The Worker parses a few hundred short
// rows and nothing else; no `doc` and no event is read into it.

// A memo's JSON columns, made safe to expand. A row written by something other
// than this portal could hold text that is not JSON, and json_each() would
// fail the whole page over it; rowToMemo() reads such a row as "no rows on the
// memo", and this is the same reading.
const itemsOf = (column: string) => `(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END)`;

// Every stock number on memo `m`, once per time it is written, exactly as
// linesFor() makes one line per stock number on the memo.
const LINES_OF_M = `json_each(${itemsOf("m.items")}) AS i, json_each(i.value, '$.stockNos') AS s`;

// Whether the piece on line `s` has an outcome. linesFor() takes the latest
// event for the piece on this memo, a later recording winning a tie, and the
// piece is settled when that event carries an outcome. The same question, put
// to the event index on memo_id.
const SETTLED_S = `(SELECT json_extract(e.doc, '$.outcome') FROM ${EVENT_TABLE} AS e
    WHERE e.memo_id = m.id AND e.stock_no = s.value
    ORDER BY e.recorded_at DESC, e.rowid DESC LIMIT 1)`;

// The search box. Built the way the browser used to build it: the memo's own
// fields, then every type, every stock number and every gold description,
// joined with spaces and lower-cased, and asked whether it contains the words
// typed. Done in the database so an old memo is found by a stock number on it.
const HAY_OF_M = `lower(
  m.memo_no || ' ' || m.to_party || ' ' || m.through || ' ' || m.mobile || ' ' ||
  m.purpose || ' ' || m.against_memo_no || ' ' ||
  coalesce((SELECT group_concat(json_extract(i.value, '$.type'), ' ') FROM json_each(${itemsOf("m.items")}) AS i), '') || ' ' ||
  coalesce((SELECT group_concat(s.value, ' ') FROM ${LINES_OF_M}), '') || ' ' ||
  coalesce((SELECT group_concat(json_extract(g.value, '$.description'), ' ') FROM json_each(${itemsOf("m.gold_items")}) AS g), '')
)`;

// The status as the database sees it, for the Status filter only. The rule is
// statusFromCounts() in memoFormat.ts; the label on screen is always worked
// out by that function from the two counts, and the tests check the two
// agree.
const STATUS_OF_ROW = `CASE WHEN kind = 'gold' THEN NULL
  WHEN lines = 0 THEN 'closed'
  WHEN settled = 0 THEN 'out'
  WHEN settled = lines THEN 'closed'
  ELSE 'partial' END`;

export type MemoHistorySqlRow = {
  id: string;
  memo_no: string;
  kind: string;
  memo_date: string;
  to_party: string;
  purpose: string;
  total_pcs: number;
  total_fine_wt: number;
  lines: number;
  settled: number;
};

export async function sqlMemoHistoryPage(
  f: MemoHistoryFilters,
  limit: number
): Promise<{
  rows: MemoHistorySqlRow[];
  counts: { kind: string; n: number }[];
  to: string[];
  purpose: string[];
}> {
  const tab = f.kind === "gold" ? "m.kind = 'gold'" : f.kind === "jewellery" ? "m.kind <> 'gold'" : "1 = 1";
  const where: string[] = [tab];
  const params: unknown[] = [];
  if (f.to) { where.push("m.to_party = ?"); params.push(f.to); }
  if (f.purpose) { where.push("m.purpose = ?"); params.push(f.purpose); }
  if (f.from) { where.push("m.memo_date >= ?"); params.push(f.from); }
  if (f.until) { where.push("m.memo_date <= ?"); params.push(f.until); }
  const needle = f.q.trim().toLowerCase();
  if (needle) { where.push(`instr(${HAY_OF_M}, ?) > 0`); params.push(needle); }

  // Without a status filter the newest memos are cut to the page first and only
  // those are counted. With one, every matching memo has to be counted to know
  // which match, which is work for the database and not for the Worker.
  const inner = `SELECT m.id, m.memo_no, m.kind, m.memo_date, m.to_party, m.purpose,
    m.total_pcs, m.total_fine_wt, m.created_at,
    CASE WHEN m.kind = 'gold' THEN 0 ELSE (SELECT count(*) FROM ${LINES_OF_M}) END AS lines,
    CASE WHEN m.kind = 'gold' THEN 0 ELSE (SELECT count(*) FROM ${LINES_OF_M}
      WHERE coalesce(${SETTLED_S}, '') <> '') END AS settled
  FROM ${MEMO_TABLE} AS m
  WHERE ${where.join(" AND ")}`;

  const rowsQuery = f.status
    ? `SELECT * FROM (${inner}) WHERE ${STATUS_OF_ROW} = ? ORDER BY created_at DESC LIMIT ?`
    : `${inner} ORDER BY m.created_at DESC LIMIT ?`;
  const rowsParams = f.status ? [...params, f.status, limit] : [...params, limit];

  const optionsWhere = tab.replace(/m\./g, "");
  const [rows, counts, to, purpose] = await sqlBatch<Record<string, unknown>>([
    { query: rowsQuery, params: rowsParams },
    { query: `SELECT kind, count(*) AS n FROM ${MEMO_TABLE} GROUP BY kind` },
    { query: `SELECT DISTINCT to_party AS v FROM ${MEMO_TABLE} WHERE ${optionsWhere} AND to_party <> ''` },
    { query: `SELECT DISTINCT purpose AS v FROM ${MEMO_TABLE} WHERE ${optionsWhere} AND purpose <> ''` },
  ]);
  return {
    rows: (rows.results || []) as unknown as MemoHistorySqlRow[],
    counts: (counts.results || []) as unknown as { kind: string; n: number }[],
    to: (to.results || []).map((r) => str(r.v)),
    purpose: (purpose.results || []).map((r) => str(r.v)),
  };
}

export async function sqlGetMemo(id: string): Promise<Memo | null> {
  const row = await sqlFirst<{ doc: string }>(`SELECT doc FROM ${MEMO_TABLE} WHERE id = ?`, [id]);
  return row ? parseDoc<Memo>(row) : null;
}

// One memo and only its own outcomes. Against the JSON document this read the
// whole book and the whole event list to show one page; here it is two rows and
// a handful.
export async function sqlGetMemoWithEvents(
  id: string
): Promise<{ memo: Memo; events: StockEvent[] } | null> {
  const [memos, events] = await Promise.all([
    sqlAll<{ doc: string }>(`SELECT doc FROM ${MEMO_TABLE} WHERE id = ?`, [id]),
    sqlAll<{ doc: string }>(
      `SELECT doc FROM ${EVENT_TABLE} WHERE memo_id = ? ORDER BY recorded_at`,
      [id]
    ),
  ]);
  if (memos.length === 0) return null;
  return { memo: parseDoc<Memo>(memos[0]), events: events.map(parseDoc<StockEvent>) };
}

export async function sqlListEvents(): Promise<StockEvent[]> {
  const rows = await sqlAll<{ doc: string }>(
    `SELECT doc FROM ${EVENT_TABLE} ORDER BY recorded_at`
  );
  return rows.map(parseDoc<StockEvent>);
}

export async function sqlListOpenIssues(): Promise<
  { memoNo: string; to: string; date: string }[]
> {
  const rows = await sqlAll<{ memo_no: string; to_party: string; memo_date: string }>(
    `SELECT memo_no, to_party, memo_date FROM ${MEMO_TABLE}
WHERE kind = 'gold' AND purpose = ? ORDER BY created_at DESC`,
    ["Issue to Factory"]
  );
  return rows.map((row) => ({ memoNo: row.memo_no, to: row.to_party, date: row.memo_date }));
}

// The memo written under the next number in its book. See takeNextNumber().
export async function sqlCreateMemo(
  memo: Memo,
  counterKey: string,
  templates: { id: string; no: string }
): Promise<Memo> {
  return takeNextNumber(MEMO_TABLE, MEMO_COLUMNS, memo, MEMO_COUNTERS(counterKey), templates, {
    id: { column: "id", path: "$.id" },
    no: { column: "memo_no", path: "$.memoNo" },
    seq: { column: "seq", path: "$.seq" },
  });
}

// An edit: one row replaced by itself with the changes in it.
export async function sqlPutMemo(memo: Memo): Promise<void> {
  await putRow(MEMO_TABLE, MEMO_COLUMNS, memo);
}

// A memo removed. Its stock events are left where they are, exactly as the JSON
// document leaves them: the trail of what became of each piece is not the
// memo's to erase.
export async function sqlDeleteMemo(id: string): Promise<boolean> {
  const { changes } = await sqlRun(`DELETE FROM ${MEMO_TABLE} WHERE id = ?`, [id]);
  return changes > 0;
}

// What is on one memo, for checking a stock number belongs to it before an
// outcome is recorded against it.
export async function sqlMemoItems(
  id: string
): Promise<{ memoNo: string; items: MemoItem[] } | null> {
  const row = await sqlFirst<{ memo_no: string; items: string }>(
    `SELECT memo_no, items FROM ${MEMO_TABLE} WHERE id = ?`,
    [id]
  );
  if (!row) return null;
  return { memoNo: str(row.memo_no), items: parseArray<MemoItem>(row.items, "items") };
}

// Every memo's stock rows, for the stock ledger. The smallest set of columns
// that can answer "where has this piece been": no `doc`, no gold rows, no
// recipient details.
export type StockMemoRow = {
  id: string;
  memoNo: string;
  kind: "jewellery" | "gold";
  to: string;
  date: string;
  items: MemoItem[];
};

export async function sqlMemosWithItems(like?: string): Promise<StockMemoRow[]> {
  // The LIKE is only a way of not reading rows that cannot match. A stock
  // number is stored as an element of a JSON array, so it is always written
  // between quotation marks, and matching on the quoted form is what keeps
  // A140 from matching A1405. Whether a row really matches is decided properly
  // afterwards, by the same code the JSON store uses, so narrowing here can
  // only ever save work and never change an answer.
  const where = like ? `WHERE items LIKE ?` : "";
  const params = like ? [`%"${like}"%`] : [];
  const rows = await sqlAll<MemoRow>(
    `SELECT id, memo_no, kind, to_party, memo_date, items FROM ${MEMO_TABLE} ${where} ORDER BY memo_date`,
    params
  );
  return rows.map((row) => ({
    id: str(row.id),
    memoNo: str(row.memo_no),
    kind: row.kind === "gold" ? "gold" : "jewellery",
    to: str(row.to_party),
    date: str(row.memo_date),
    items: parseArray<MemoItem>(row.items, "items"),
  }));
}

// --- Several stock numbers at once, for the audit ----------------------------

// A memo as the audit reads it: the same columns the ledger asks for, plus the
// purpose, because what a piece went out *for* is half the answer to where it
// is. Its own type rather than StockMemoRow with a field added, so the ledger
// keeps reading exactly what it always has.
export type MemoStockRow = {
  id: string;
  memoNo: string;
  kind: "jewellery" | "gold";
  to: string;
  date: string;
  purpose: string;
  items: MemoItem[];
};

function toMemoStockRow(row: MemoRow): MemoStockRow {
  return {
    id: str(row.id),
    memoNo: str(row.memo_no),
    kind: row.kind === "gold" ? "gold" : "jewellery",
    to: str(row.to_party),
    date: str(row.memo_date),
    purpose: str(row.purpose),
    items: parseArray<MemoItem>(row.items, "items"),
  };
}

// Every memo that mentions any of these stock numbers, in one statement for
// the whole list rather than one per number.
//
// The database takes each memo's stock rows apart with json_each and compares
// each number by the audit's own rule, so a number written in lower case or
// with a dash in it is still found. Matching the stored text instead — which is
// what the single-number ledger does — would miss those, and here the question
// is being asked of a list somebody typed.
//
// Which memos really match is still settled afterwards by linesFor(), over the
// same items, exactly as the ledger settles it.
export async function sqlMemosWithStockNos(keys: string[]): Promise<MemoStockRow[]> {
  if (keys.length === 0) return [];
  const found = new Map<string, MemoStockRow>();
  for (const chunk of keyChunks(keys)) {
    const marks = chunk.map(() => "?").join(", ");
    const rows = await sqlAll<MemoRow>(
      `SELECT id, memo_no, kind, to_party, memo_date, purpose, items
FROM ${MEMO_TABLE}
WHERE EXISTS (
  SELECT 1
  FROM json_each(CASE WHEN json_valid(items) THEN items ELSE '[]' END) AS it,
       json_each(CASE WHEN json_valid(json_extract(it.value, '$.stockNos'))
                      THEN json_extract(it.value, '$.stockNos') ELSE '[]' END) AS s
  WHERE ${stockKeyColumn("s.value")} IN (${marks})
)
ORDER BY memo_date`,
      chunk
    );
    for (const row of rows) {
      const memo = toMemoStockRow(row);
      found.set(memo.id, memo);
    }
  }
  return [...found.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

// The outcomes recorded against any of these stock numbers.
//
// Only these numbers' own events are wanted: linesFor() looks up one stock
// number at a time, so another piece's outcomes on the same memo change
// nothing and are not worth reading.
export async function sqlEventsForStockNos(keys: string[]): Promise<StockEvent[]> {
  if (keys.length === 0) return [];
  const out: StockEvent[] = [];
  for (const chunk of keyChunks(keys)) {
    const marks = chunk.map(() => "?").join(", ");
    const rows = await sqlAll<{ doc: string }>(
      `SELECT doc FROM ${EVENT_TABLE}
WHERE ${stockKeyColumn("stock_no")} IN (${marks}) ORDER BY recorded_at`,
      chunk
    );
    out.push(...rows.map(parseDoc<StockEvent>));
  }
  return out;
}

// --- Stock events ------------------------------------------------------------

// Outcomes are only ever added, so this is an insert and never an update. One
// query however many pieces were settled at once.
export async function sqlAddEvents(events: StockEvent[]): Promise<void> {
  await insertRows(EVENT_TABLE, EVENT_COLUMNS, events);
}

export async function sqlEventsForStock(stockNo: string): Promise<StockEvent[]> {
  const rows = await sqlAll<{ doc: string }>(
    `SELECT doc FROM ${EVENT_TABLE} WHERE stock_no = ? ORDER BY recorded_at`,
    [stockNo]
  );
  return rows.map(parseDoc<StockEvent>);
}

// --- Parties -----------------------------------------------------------------

// Every list, whole. The lists are small, a few hundred names across all of
// them, and several screens need more than one at a time, so one query for the
// lot beats one query per list.
export async function sqlAllParties(): Promise<Party[]> {
  const rows = await sqlAll<{ doc: string }>(`SELECT doc FROM ${PARTY_TABLE} ORDER BY name`);
  return rows.map(parseDoc<Party>);
}

export async function sqlAddParties(parties: Party[]): Promise<void> {
  await insertRows(PARTY_TABLE, PARTY_COLUMNS, parties);
}

export async function sqlPutParty(party: Party): Promise<void> {
  await putRow(PARTY_TABLE, PARTY_COLUMNS, party);
}

// Several ids at once as one statement with an IN list, because a list being
// emptied can be fifty names and fifty queries is the whole allowance.
export async function sqlDeleteParties(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const marks = ids.map(() => "?").join(", ");
  const { changes } = await sqlRun(
    `DELETE FROM ${PARTY_TABLE} WHERE id IN (${marks})`,
    ids
  );
  return changes;
}

// Who memos have been written to, and how many each. The recipient column
// only, never the memos themselves: this answers both "may this party be
// removed" and "which typed names are not on the list".
export async function sqlRecipientCounts(): Promise<{ to: string; memos: number }[]> {
  const rows = await sqlAll<{ to_party: string; memos: number }>(
    `SELECT to_party, COUNT(*) AS memos FROM ${MEMO_TABLE} GROUP BY to_party`
  );
  return rows.map((row) => ({ to: str(row.to_party), memos: numOf(row.memos) }));
}

// Put every memo written to one of these spellings onto the name the list
// holds.
//
// One statement, however many memos. The stored record is corrected in the
// database with json_set rather than read out, changed and written back: there
// is no reason to bring a hundred memos into the portal to change one word in
// each.
export async function sqlReplaceRecipient(
  from: string[],
  to: string,
  at: string
): Promise<number> {
  if (from.length === 0) return 0;
  const marks = from.map(() => "?").join(", ");
  const { changes } = await sqlRun(
    `UPDATE ${MEMO_TABLE}
SET to_party = ?,
    updated_at = ?,
    doc = json_set(json_set(doc, '$.to', ?), '$.updatedAt', ?)
WHERE to_party IN (${marks})`,
    [to, at, to, at, ...from]
  );
  return changes;
}

// --- Orders ------------------------------------------------------------------

export async function sqlListOrders(): Promise<Order[]> {
  const rows = await sqlAll<{ doc: string }>(
    `SELECT doc FROM ${ORDER_TABLE} ORDER BY created_at DESC`
  );
  return rows.map(parseDoc<Order>);
}

export async function sqlGetOrder(id: string): Promise<Order | null> {
  const row = await sqlFirst<{ doc: string }>(`SELECT doc FROM ${ORDER_TABLE} WHERE id = ?`, [id]);
  return row ? parseDoc<Order>(row) : null;
}

export async function sqlCreateOrder(
  order: Order,
  counterKey: string,
  templates: { id: string; no: string }
): Promise<Order> {
  return takeNextNumber(ORDER_TABLE, ORDER_COLUMNS, order, MEMO_COUNTERS(counterKey), templates, {
    id: { column: "id", path: "$.id" },
    no: { column: "order_no", path: "$.orderNo" },
    seq: { column: "seq", path: "$.seq" },
  });
}

export async function sqlPutOrder(order: Order): Promise<void> {
  await putRow(ORDER_TABLE, ORDER_COLUMNS, order);
}

export async function sqlDeleteOrder(id: string): Promise<boolean> {
  const { changes } = await sqlRun(`DELETE FROM ${ORDER_TABLE} WHERE id = ?`, [id]);
  return changes > 0;
}

// --- Quotations --------------------------------------------------------------
//
// The same four statements an order needs, against the quotation book's own
// table and its own counter. Nothing is shared but the counter table, and the
// keys in it cannot collide: an order counts under "O:26-27" and a quotation
// under "Q:26-27".

// The quotation book is younger than the database it lives in.
//
// A table is made by the move that fills a module, and the memo book moved
// before quotations existed, so a database set up back then has every table
// but this one. Nothing in the portal asked for it to be made, and the first
// person to open Quotations met a database error instead of an empty book.
//
// So the quotation statements say so themselves: a missing table is caught,
// the memo schema is applied, which makes anything absent and leaves
// everything present alone, and the statement is tried once more. It costs
// nothing when the table is there, which is every time after the first.
//
// Applied once per Worker rather than once per request: the schema does not go
// missing again while a Worker lives, and a second person opening the page
// should not pay for the first one's repair.
let schemaMended = false;

async function withQuotationTable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (schemaMended || !isMissingTable(err)) throw err;
    await applyMemoSchema();
    schemaMended = true;
    return work();
  }
}

export async function sqlListQuotations(): Promise<Quotation[]> {
  const rows = await withQuotationTable(() =>
    sqlAll<{ doc: string }>(
      `SELECT doc FROM ${QUOTATION_TABLE} ORDER BY created_at DESC`
    )
  );
  return rows.map(parseDoc<Quotation>);
}

export async function sqlGetQuotation(id: string): Promise<Quotation | null> {
  const row = await withQuotationTable(() =>
    sqlFirst<{ doc: string }>(
      `SELECT doc FROM ${QUOTATION_TABLE} WHERE id = ?`,
      [id]
    )
  );
  return row ? parseDoc<Quotation>(row) : null;
}

// The quotation written under the next number in its book, taken by the
// database inside the same transaction that writes the row. See
// takeNextNumber(): two quotations saved in the very same moment cannot be
// given one number, and neither can a number be skipped.
export async function sqlCreateQuotation(
  quotation: Quotation,
  counterKey: string,
  templates: { id: string; no: string }
): Promise<Quotation> {
  return withQuotationTable(() => takeNextNumber(
    QUOTATION_TABLE, QUOTATION_COLUMNS, quotation, MEMO_COUNTERS(counterKey), templates,
    {
      id: { column: "id", path: "$.id" },
      no: { column: "quotation_no", path: "$.quotationNo" },
      seq: { column: "seq", path: "$.seq" },
    }
  ));
}

export async function sqlPutQuotation(quotation: Quotation): Promise<void> {
  await withQuotationTable(() => putRow(QUOTATION_TABLE, QUOTATION_COLUMNS, quotation));
}

export async function sqlDeleteQuotation(id: string): Promise<boolean> {
  const { changes } = await withQuotationTable(() =>
    sqlRun(`DELETE FROM ${QUOTATION_TABLE} WHERE id = ?`, [id])
  );
  return changes > 0;
}

// --- CAD requests ------------------------------------------------------------
//
// The same statements a quotation has, against the CAD book's own table and its
// own counter key ("C:26-27").
//
// The table is younger than every database that is already live, so it mends
// itself exactly as the quotation table does: a missing table is caught, the
// memo schema is applied, and the statement is tried once more. Its own flag
// rather than the quotation one, so a Worker that mended quotations first still
// mends this if it is somehow missing, and the other way round.
let cadSchemaMended = false;

async function withCadTable<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (cadSchemaMended || !isMissingTable(err)) throw err;
    await applyMemoSchema();
    cadSchemaMended = true;
    return work();
  }
}

// The list's own columns and never `doc`. See CAD_COLUMNS for why each is one.
export async function sqlListCadRows(): Promise<CadRow[]> {
  const rows = await withCadTable(() =>
    sqlAll<Record<string, unknown>>(
      `SELECT id, cad_no, cad_date, status, factory, category, gold, shape, carats,
       lab, cert_no, entered_by, thumb, order_id, order_no, created_at
FROM ${CAD_TABLE} ORDER BY created_at DESC`
    )
  );
  return rows.map((row) => ({
    id: str(row.id),
    cadNo: str(row.cad_no),
    date: str(row.cad_date),
    status: isCadStatus(row.status) ? row.status : "sent",
    factory: str(row.factory),
    category: str(row.category),
    goldDetails: str(row.gold),
    shape: str(row.shape),
    carats: str(row.carats),
    lab: str(row.lab),
    certNo: str(row.cert_no),
    enteredBy: str(row.entered_by),
    thumb: str(row.thumb),
    orderId: str(row.order_id),
    orderNo: str(row.order_no),
    createdAt: str(row.created_at),
  }));
}

// Every request whole, for the backup and nothing else.
export async function sqlListCadRequests(): Promise<CadRequest[]> {
  const rows = await withCadTable(() =>
    sqlAll<{ doc: string }>(`SELECT doc FROM ${CAD_TABLE} ORDER BY created_at DESC`)
  );
  return rows.map(parseDoc<CadRequest>);
}

export async function sqlGetCadRequest(id: string): Promise<CadRequest | null> {
  const row = await withCadTable(() =>
    sqlFirst<{ doc: string }>(`SELECT doc FROM ${CAD_TABLE} WHERE id = ?`, [id])
  );
  return row ? parseDoc<CadRequest>(row) : null;
}

// Written under the next number in its book, taken inside the transaction that
// writes the row. See takeNextNumber().
export async function sqlCreateCadRequest(
  request: CadRequest,
  counterKey: string,
  templates: { id: string; no: string }
): Promise<CadRequest> {
  return withCadTable(() => takeNextNumber(
    CAD_TABLE, CAD_COLUMNS, request, MEMO_COUNTERS(counterKey), templates,
    {
      id: { column: "id", path: "$.id" },
      no: { column: "cad_no", path: "$.cadNo" },
      seq: { column: "seq", path: "$.seq" },
    }
  ));
}

export async function sqlPutCadRequest(request: CadRequest): Promise<void> {
  await withCadTable(() => putRow(CAD_TABLE, CAD_COLUMNS, request));
}

export async function sqlDeleteCadRequest(id: string): Promise<boolean> {
  const { changes } = await withCadTable(() =>
    sqlRun(`DELETE FROM ${CAD_TABLE} WHERE id = ?`, [id])
  );
  return changes > 0;
}

// --- Inward job cards --------------------------------------------------------
//
// The same statements a CAD request has, against the job card book's own table
// and its own counter key ("J:26-27"), except that a save writes one to three
// cards at once under consecutive numbers. See takeNextNumbers().
//
// The table is younger than every database that is already live, so it mends
// itself exactly as the CAD table does, with its own flag for the same reason.
//
// The table can also be older than its columns: status, stock_keys and
// split_from came after it was live. A statement that finds one missing adds
// them (addJobCardColumns) and is tried again. Both mends can be needed in
// turn, on a database whose table is missing and then, once made, fine; or
// whose table is there but old. Each is tried once per Worker at most, so a
// fault they do not cure is reported rather than retried for ever.
let jobCardSchemaMended = false;
let jobCardColumnsMended = false;

async function withJobCardTable<T>(work: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await work();
    } catch (err) {
      if (!jobCardSchemaMended && isMissingTable(err)) {
        await applyMemoSchema();
        jobCardSchemaMended = true;
        continue;
      }
      if (!jobCardColumnsMended && isMissingColumn(err)) {
        await addJobCardColumns();
        jobCardColumnsMended = true;
        continue;
      }
      throw err;
    }
  }
}

const JOB_CARD_ROW_COLUMNS = `id, card_no, parcel_id, mfg, challan_no, received_at, parcel_pcs,
       box_no, box_count, priority, pcs, ref, order_id, entered_by, created_at, status, split_from, step`;

function toJobCardRow(row: Record<string, unknown>): JobCardRow {
  const status = isJobCardStatus(row.status) ? row.status : "missing";
  return {
    id: str(row.id),
    cardNo: str(row.card_no),
    parcelId: str(row.parcel_id),
    mfg: str(row.mfg),
    challanNo: str(row.challan_no),
    receivedAt: str(row.received_at),
    parcelPcs: numOf(row.parcel_pcs),
    boxNo: numOf(row.box_no),
    boxCount: numOf(row.box_count),
    priority: isJobPriority(row.priority) ? row.priority : "medium",
    pcs: numOf(row.pcs),
    ref: str(row.ref),
    orderId: str(row.order_id),
    enteredBy: str(row.entered_by),
    createdAt: str(row.created_at),
    status,
    splitFrom: str(row.split_from),
    dept: deptOf(status, numOf(row.step)),
  };
}

// deptOf() in jobCardConfig.ts, as a WHERE, so the department filter is the
// database's. Status alone decides the last three; a card still moving is at
// the step after the ones done, and a split card is at step 6 whatever its
// count says (it may have been split before steps were kept).
const MOVING = "status IN ('missing', 'ready')";
function deptWhere(d: JobDept): string {
  if (d === "failed") return "status = 'failed'";
  if (d === "closed") return "status = 'closed'";
  if (d === "s6") return `(status = 'split' OR (${MOVING} AND step >= 5))`;
  return `(${MOVING} AND step = ${Number(d.slice(1)) - 1})`;
}

const IS_OPEN = "status NOT IN ('closed', 'failed')";

// The list's own columns and never `doc`, narrowed by the database. One more
// than the cap is asked for, so the page can say there are more without
// counting the book.
//
// Open boxes first, urgent then medium then low, the longest waiting first;
// then the cards finished with, newest first. compareJobCardRows() in
// jobCardConfig.ts is the same order for the document path.
export async function sqlListJobCardRows(f: JobCardFilter): Promise<JobCardRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.priority) {
    where.push("priority = ?");
    params.push(f.priority);
  }
  if (f.status) {
    where.push("status = ?");
    params.push(f.status);
  }
  if (f.dept) where.push(deptWhere(f.dept));
  if (f.state === "open") where.push(IS_OPEN);
  if (f.state === "closed") where.push(`NOT (${IS_OPEN})`);
  if (f.date) {
    where.push("received_at LIKE ?");
    params.push(`${f.date}%`);
  }
  if (f.q) {
    const like = contains(f.q);
    where.push(
      "(card_no LIKE ? ESCAPE '\\' OR mfg LIKE ? ESCAPE '\\' OR challan_no LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like);
  }
  params.push(JOB_CARD_LIST_CAP + 1);
  const rows = await withJobCardTable(() =>
    sqlAll<Record<string, unknown>>(
      `SELECT ${JOB_CARD_ROW_COLUMNS}
FROM ${JOB_CARD_TABLE}
${where.length ? `WHERE ${where.join(" AND ")}` : ""}
ORDER BY CASE WHEN ${IS_OPEN} THEN 0 ELSE 1 END,
  CASE WHEN ${IS_OPEN} THEN CASE priority WHEN 'urgent' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END ELSE 0 END,
  CASE WHEN ${IS_OPEN} THEN received_at ELSE '' END,
  CASE WHEN ${IS_OPEN} THEN created_at ELSE '' END,
  CASE WHEN ${IS_OPEN} THEN '' ELSE created_at END DESC,
  parcel_id, box_no
LIMIT ?`,
      params
    )
  );
  return rows.map(toJobCardRow);
}

// The cards to print: one card, or every box of one parcel in box order.
export async function sqlJobCardsForPrint(
  by: { id: string } | { parcelId: string }
): Promise<JobCard[]> {
  const rows = await withJobCardTable(() =>
    "id" in by
      ? sqlAll<{ doc: string }>(`SELECT doc FROM ${JOB_CARD_TABLE} WHERE id = ?`, [by.id])
      : sqlAll<{ doc: string }>(
          `SELECT doc FROM ${JOB_CARD_TABLE} WHERE parcel_id = ? ORDER BY box_no`,
          [by.parcelId]
        )
  );
  return rows.map(parseDoc<JobCard>);
}

// Every card whole, for the backup and nothing else.
export async function sqlListJobCards(): Promise<JobCard[]> {
  const rows = await withJobCardTable(() =>
    sqlAll<{ doc: string }>(`SELECT doc FROM ${JOB_CARD_TABLE} ORDER BY created_at DESC, box_no`)
  );
  return rows.map(parseDoc<JobCard>);
}

// A parcel's cards, each under the next number in the book, all in the one
// transaction that writes them. See takeNextNumbers().
export async function sqlCreateJobCards(
  cards: JobCard[],
  counterKey: string,
  templates: { id: string; no: string }
): Promise<JobCard[]> {
  return withJobCardTable(() => takeNextNumbers(
    JOB_CARD_TABLE, JOB_CARD_COLUMNS, cards, MEMO_COUNTERS(counterKey), templates,
    {
      id: { column: "id", path: "$.id" },
      no: { column: "card_no", path: "$.cardNo" },
      seq: { column: "seq", path: "$.seq" },
    }
  ));
}

// One card whole, for its own page and for every change made to it.
export async function sqlGetJobCard(id: string): Promise<JobCard | null> {
  const row = await withJobCardTable(() =>
    sqlFirst<{ doc: string }>(`SELECT doc FROM ${JOB_CARD_TABLE} WHERE id = ?`, [id])
  );
  return row ? parseDoc<JobCard>(row) : null;
}

// Cards taken out of the book, by an admin. Only the cards named: the counter
// is not wound back, so their numbers are never handed out again. The ids and
// numbers of the rows that really went come back, so a card already gone is
// told apart from one deleted now.
export async function sqlDeleteJobCards(ids: string[]): Promise<{ id: string; cardNo: string }[]> {
  const { rows } = await withJobCardTable(() =>
    sqlRun(
      `DELETE FROM ${JOB_CARD_TABLE} WHERE id IN (SELECT value FROM json_each(?)) RETURNING id, card_no`,
      [JSON.stringify(ids)]
    )
  );
  return (rows as Record<string, unknown>[]).map((r) => ({ id: str(r.id), cardNo: str(r.card_no) }));
}

// Which of these card numbers are still in the book, so the list can mark a
// "split from" card that has been deleted rather than name it as if it were
// there.
export async function sqlJobCardNosIn(cardNos: string[]): Promise<string[]> {
  const rows = await withJobCardTable(() =>
    sqlAll<{ card_no: string }>(
      `SELECT card_no FROM ${JOB_CARD_TABLE} WHERE card_no IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(cardNos)]
    )
  );
  return rows.map((r) => str(r.card_no));
}

// Which of these stock numbers another open card already holds.
//
// One query, whatever the count: the numbers go in as one JSON array and the
// database looks through every card's stock_keys itself, so no card is read
// and the Worker only handles the clashes, if any. A failed card is left out
// on purpose: its pieces have gone back to the manufacturer and will come back
// on a card of their own. So is a closed one: its pieces have gone to export
// or into stock, and a piece that comes in again comes on a new card.
const OPEN_CARD_CLASH = `SELECT c.card_no AS card_no, k.value AS stock_key
FROM ${JOB_CARD_TABLE} c, json_each(c.stock_keys) k
WHERE c.id <> ? AND c.status NOT IN ('failed', 'closed') AND k.value IN (SELECT value FROM json_each(?))`;

export async function sqlJobCardClashes(
  keys: string[],
  exceptId: string
): Promise<{ key: string; cardNo: string }[]> {
  if (keys.length === 0) return [];
  const rows = await withJobCardTable(() =>
    sqlAll<{ card_no: string; stock_key: string }>(
      `${OPEN_CARD_CLASH} ORDER BY c.card_no`,
      [exceptId, JSON.stringify(keys)]
    )
  );
  return rows.map((r) => ({ key: str(r.stock_key), cardNo: str(r.card_no) }));
}

// Which of these stock numbers are on any card at all, open, failed or closed.
// For undoing a Stock Book import: a piece a card names has been used, so the
// import's entry for it stays.
export async function sqlJobCardsForStockNos(
  keys: string[]
): Promise<{ key: string; cardNo: string }[]> {
  if (keys.length === 0) return [];
  const rows = await withJobCardTable(() =>
    sqlAll<{ card_no: string; stock_key: string }>(
      `SELECT c.card_no AS card_no, k.value AS stock_key
FROM ${JOB_CARD_TABLE} c, json_each(c.stock_keys) k
WHERE k.value IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(keys)]
    )
  );
  return rows.map((r) => ({ key: str(r.stock_key), cardNo: str(r.card_no) }));
}

// Every column of a card set from the record, as an UPDATE of that one row
// rather than a replace, so the WHERE can say what must still be true of the
// row for the change to go in.
function updateJobCardCall(card: JobCard, where: string, whereParams: unknown[], doc?: { sql: string; params: unknown[] }) {
  const columns = JOB_CARD_COLUMNS.filter((c) => !c.primaryKey);
  const sets = columns.map((c) => `${c.name} = ?`);
  const params: unknown[] = columns.map((c) => c.get(card));
  if (doc) {
    sets.push(`doc = ${doc.sql}`);
    params.push(...doc.params);
  } else {
    sets.push("doc = ?");
    params.push(JSON.stringify(card));
  }
  params.push(card.id, ...whereParams);
  return {
    query: `UPDATE ${JOB_CARD_TABLE} SET ${sets.join(", ")}
WHERE id = ? AND ${where}
RETURNING doc`,
    params,
  };
}

// "Still as the person last saw it": the state it must be in, and the change
// count read before this change was worked out. Anything else means somebody
// else changed the card in between, and this change is refused.
const AT_REV = "COALESCE(json_extract(doc, '$.rev'), 0) = ?";

// The stock numbers written into a card, if it is still open to them and no
// other open card has taken one of them meanwhile. Both asked in the same
// statement that writes, so two cards saved at the same moment with the same
// number cannot both get it. False when refused; the caller works out why.
export async function sqlSaveJobCardStock(card: JobCard, rev: number): Promise<boolean> {
  const keys = (card.stockNos || []).map(stockKey);
  const call = updateJobCardCall(
    card,
    `status IN ('missing', 'ready') AND ${AT_REV}
AND NOT EXISTS (${OPEN_CARD_CLASH})`,
    [rev, card.id, JSON.stringify(keys)]
  );
  // The row the statement wrote comes back, or none when it was refused.
  const { rows } = await withJobCardTable(() => sqlRun(call.query, call.params));
  return rows.length > 0;
}

// Every piece failed: the card itself goes back. Only from "ready", and only
// as the person saw it.
export async function sqlFailJobCard(card: JobCard, rev: number): Promise<boolean> {
  return sqlUpdateJobCardIf(card, rev, ["ready"]);
}

// A card written whole, if it is still in one of these states at the change
// count it was read at. Marking a step, QC with every piece passed, and an
// undo all go through here. Two people marking the same step at the same
// moment both read the same count; the first write moves it on, so the
// second finds it changed and writes nothing. False when refused.
export async function sqlUpdateJobCardIf(
  card: JobCard,
  rev: number,
  statuses: string[]
): Promise<boolean> {
  const call = updateJobCardCall(
    card,
    `status IN (${statuses.map(() => "?").join(", ")}) AND ${AT_REV}`,
    [...statuses, rev]
  );
  const { rows } = await withJobCardTable(() => sqlRun(call.query, call.params));
  return rows.length > 0;
}

// Some pieces failed: a new card for them under the next number in the book,
// and the original keeps the rest, in one transaction.
//
// Every statement is conditional on the original being "ready" at the change
// count read before the split was worked out. The first split to arrive finds
// that true and makes the new card; a second, run after it, finds the card
// already split, so its counter raise, its insert and its update all do
// nothing. No number is used up by a refusal, and there is never a second new
// card. The original's link to the new card is written from the counter the
// same transaction has just raised, so it cannot name any other number.
export async function sqlSplitJobCard(
  parent: JobCard,
  child: JobCard,
  rev: number,
  counterKey: string,
  templates: { id: string; no: string }
): Promise<{ parent: JobCard; child: JobCard } | null> {
  const guard = {
    sql: `EXISTS (SELECT 1 FROM ${JOB_CARD_TABLE} p WHERE p.id = ? AND p.status = 'ready'
AND COALESCE(json_extract(p.doc, '$.rev'), 0) = ?)`,
    params: [parent.id, rev],
  };
  const counters = MEMO_COUNTERS(counterKey);
  const issued = `(SELECT value FROM ${counters.table} WHERE counter_key = ?)`;
  const calls = [
    ...guardedNumberCalls(JOB_CARD_TABLE, JOB_CARD_COLUMNS, child, counters, templates, {
      id: { column: "id", path: "$.id" },
      no: { column: "card_no", path: "$.cardNo" },
      seq: { column: "seq", path: "$.seq" },
    }, guard),
    updateJobCardCall(parent, `status = 'ready' AND ${AT_REV}`, [rev], {
      sql: `json_set(json_set(?, '$.splitTo.id', printf(?, ${issued})), '$.splitTo.cardNo', printf(?, ${issued}))`,
      params: [JSON.stringify(parent), templates.id, counterKey, templates.no, counterKey],
    }),
  ];
  const results = await withJobCardTable(() => sqlBatch<{ doc: string }>(calls));
  const childDoc = results[1]?.results?.[0]?.doc;
  const parentDoc = results[2]?.results?.[0]?.doc;
  if (!childDoc || !parentDoc) return null;
  return { parent: JSON.parse(parentDoc) as JobCard, child: JSON.parse(childDoc) as JobCard };
}

// --- Orders, for the job card picker -----------------------------------------
//
// The three things an order is picked by, taken out of each stored order by
// the database. The orders themselves never leave it.
export async function sqlOrderRefs(): Promise<OrderRef[]> {
  const rows = await sqlAll<Record<string, unknown>>(
    `SELECT id, order_no,
       json_extract(doc, '$.customer') AS customer,
       json_extract(doc, '$.productName') AS product
FROM ${ORDER_TABLE} ORDER BY created_at DESC`
  );
  return rows.map((row) => ({
    id: str(row.id),
    orderNo: str(row.order_no),
    customer: str(row.customer),
    productName: str(row.product),
  }));
}

export async function sqlOrderRef(id: string): Promise<OrderRef | null> {
  const row = await sqlFirst<Record<string, unknown>>(
    `SELECT id, order_no,
       json_extract(doc, '$.customer') AS customer,
       json_extract(doc, '$.productName') AS product
FROM ${ORDER_TABLE} WHERE id = ?`,
    [id]
  );
  return row
    ? { id: str(row.id), orderNo: str(row.order_no), customer: str(row.customer), productName: str(row.product) }
    : null;
}

// --- Counters and flags ------------------------------------------------------
//
// The memo book's own two tables. The statements are the shared ones, named
// here with the table filled in, so a reader of memoStore still finds the
// memo-shaped function it calls.

export async function sqlCounters(): Promise<Record<string, number>> {
  return sqlAllCounters(COUNTER_TABLE);
}

// The serial a book stands at, for the live preview on the memo form. Nothing
// is taken: the next save takes its own number, and if somebody else saves
// first the preview was a guess and the saved memo is right.
export async function sqlCounter(counterKey: string): Promise<number> {
  return sqlCounterValue(COUNTER_TABLE, counterKey);
}

// Counters set outright, for the copy. The copy is the only thing that may do
// this: afterwards a counter only ever goes up, by one, inside the transaction
// that uses the number.
export async function sqlSetCounters(counters: Record<string, number>): Promise<void> {
  await sqlSetCounterValues(COUNTER_TABLE, counters);
}

export async function sqlFlags(): Promise<Record<string, number>> {
  const rows = await sqlAll<{ flag: string; value: number }>(
    `SELECT flag, value FROM ${FLAG_TABLE}`
  );
  const out: Record<string, number> = {};
  for (const row of rows) out[str(row.flag)] = numOf(row.value);
  return out;
}

export async function sqlSetFlag(flag: string, value = 1): Promise<void> {
  await sqlSetFlagValue(FLAG_TABLE, flag, value);
}

// --- Counting, for the admin screen ------------------------------------------

// The ids one table already holds, so a copy that has to be run more than once
// can leave out what is already across instead of offering it again. One
// column, one query, and only asked for when the table is not empty.
export async function sqlExistingIds(table: string): Promise<Set<string>> {
  return sqlTableIds(table);
}

export async function sqlRecordCounts(): Promise<{
  memos: number;
  events: number;
  orders: number;
  parties: number;
}> {
  // One query rather than four, so checking what is where costs the same as
  // asking one question.
  const row = await sqlFirst<{ memos: number; events: number; orders: number; parties: number }>(
    `SELECT
  (SELECT COUNT(*) FROM ${MEMO_TABLE}) AS memos,
  (SELECT COUNT(*) FROM ${EVENT_TABLE}) AS events,
  (SELECT COUNT(*) FROM ${ORDER_TABLE}) AS orders,
  (SELECT COUNT(*) FROM ${PARTY_TABLE}) AS parties`
  );
  return {
    memos: numOf(row?.memos),
    events: numOf(row?.events),
    orders: numOf(row?.orders),
    parties: numOf(row?.parties),
  };
}
