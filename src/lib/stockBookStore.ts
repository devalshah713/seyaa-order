// Stock book store — same shared-storage pattern as the other modules, in its
// own JSON document, and now also in Cloudflare D1.
//
// --- Why there is a second store ------------------------------------------
//
// Because of what a save cost. Every piece in the book sat in one JSON
// document, read whole and written whole, so taking one piece into stock wrote
// every entry in the book. Measured on this machine, with an entry of the
// book's real shape, reading the document, adding one entry and writing it back:
//
//     500 entries  0.36 MB  average  4.8 ms  worst  7.1 ms
//    1000 entries  0.73 MB  average  8.3 ms  worst 11.1 ms
//    3429 entries  2.51 MB  average 18.4 ms  worst 31.6 ms
//    6000 entries  4.40 MB  average 33.0 ms  worst 55.8 ms
//
// A request on Cloudflare's free plan gets ten thousandths of a second of
// processor time. The book holds 3,429 entries, so taking a piece into stock
// was already over the whole allowance before the request did anything else,
// and it got worse every week. Nothing was being wasted. The cost was the
// document.
//
// In D1 a save is one row, and a row costs the same at six thousand entries as
// at five hundred.
//
// --- Which store is used ---------------------------------------------------
//
// D1, if and only if the database is attached to the Worker AND the entries
// have been copied into it. Otherwise the JSON document in R2, exactly as
// before, every line of which is still here and untouched.
//
// There is no half-way: the copy sets one flag when every entry is across, and
// that flag is the switch. So this can be deployed before the database exists,
// and the database can be filled before or after the deploy, and neither order
// leaves a window where the book reads as empty. That matters more here than
// anywhere: the R2 path reads, changes and writes whole, so a book misread as
// empty would put a blank document over every entry in it on the next save.
//
// Nothing is ever deleted from R2. After the switch the document stays as it
// was on the day of the move, a complete readable copy of every entry up to
// that moment.
import "server-only";
import { isDbConfigured, readDoc, writeDoc } from "./db";
import {
  BLANK_LINE, hasContent, searchStock, stockRowOf, suggestCode,
  type NewStockEntry, type StockEntry, type StockImportMark, type StockLine, type StockRow,
} from "./stockBookConfig";
import { hasSql } from "./sql";
import { stockBookIsInSql } from "./sqlSchema";
import { numberTemplate } from "./sqlRecords";
import {
  sqlCreateStockEntry,
  sqlDeleteStockEntry,
  sqlGetStockEntry,
  sqlListStockEntries,
  sqlPutStockEntry,
  sqlStockCount,
  sqlStockByNos,
  sqlStockCounter,
  sqlStockLocations,
  sqlStockPage,
  sqlStockNosIn,
  sqlImportStockEntries,
  sqlListImports,
  sqlImportedEntries,
  sqlDeleteUnchangedImported,
  type ImportSummary,
  sqlRaiseStockCounter,
} from "./stockBookSql";
import { importedEntryId, portalNumberOf, type ImportPiece } from "./stockImport";
import { jobCardsForStockNos, memosForStockNos } from "./memoStore";
import { qcRowsForStockNos } from "./qcStore";
import { loadPrices } from "./priceStore";
import { getJangadRows, jangadStockLines } from "./jangadStore";
import {
  traceDesign, type DesignTrace,
} from "./designTrace";
import { joinDesignNo } from "./designNo";
import { stockKey, todayInput } from "./memoFormat";

const DB_PATH = "stockbook/db.json";

export type StockBookDB = { entries: StockEntry[]; seq: number };

export function isStockBookConfigured(): boolean {
  return isDbConfigured();
}

// Is D1 where the book lives?
//
// Both halves have to be true: the database has to be attached, and the entries
// have to be in it. Asked on every call rather than worked out once, because
// the day the copy runs is a day when the answer changes without a deploy.
async function useSql(): Promise<boolean> {
  return hasSql() && (await stockBookIsInSql());
}

async function readDB(): Promise<StockBookDB> {
  const db = await readDoc<Partial<StockBookDB>>(DB_PATH, {});
  return { entries: db.entries || [], seq: db.seq || 0 };
}

// The document as it really is, for the copy into D1. readDB() fills in the
// defaults, which is right everywhere it is used and would quietly invent an
// empty book out of a document that could not be read.
export async function readStockBookDoc(): Promise<Partial<StockBookDB>> {
  return readDoc<Partial<StockBookDB>>(DB_PATH, {});
}

async function writeDB(db: StockBookDB): Promise<void> {
  await writeDoc(DB_PATH, db);
}

const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function normalizeStockInput(body: Record<string, unknown>): NewStockEntry {
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const lines: StockLine[] = rawLines
    .map((raw) => {
      const l = raw as Partial<StockLine>;
      return {
        breakupWt: s(l.breakupWt), pcs: s(l.pcs), shape: s(l.shape),
        sieve: s(l.sieve), code: s(l.code),
      };
    })
    .filter(hasContent);

  return {
    stockNo: s(body.stockNo),
    date: s(body.date) || todayInput(),
    design: s(body.design),
    designNo: s(body.designNo),
    category: s(body.category),
    subCategory: s(body.subCategory),
    subSubCategory: s(body.subSubCategory),
    location: s(body.location),
    goldDetails: s(body.goldDetails),
    inchSize: s(body.inchSize),
    grossWt: s(body.grossWt),
    netWt: s(body.netWt),
    partyName: s(body.partyName),
    polkiLabour: body.polkiLabour === true,
    lines: lines.length ? lines : [{ ...BLANK_LINE }],
    comments: s(body.comments),
    jangadIds: Array.isArray(body.jangadIds)
      ? body.jangadIds.filter((x): x is string => typeof x === "string")
      : undefined,
    pdId: s(body.pdId) || undefined,
    pdNo: s(body.pdNo) || undefined,
    demandNos: strList(body.demandNos),
    memoNos: strList(body.memoNos),
    mfgName: s(body.mfgName) || undefined,
  };
}

const strList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;

export async function listStockEntries(): Promise<StockEntry[]> {
  // The database sorts it, by the same two keys and to the same order.
  if (await useSql()) return sqlListStockEntries();

  const db = await readDB();
  return db.entries.slice().sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.stockNo.localeCompare(b.stockNo, undefined, { numeric: true })
      : a.createdAt < b.createdAt ? 1 : -1
  );
}

// --- One page of the book -----------------------------------------------------
//
// How many entries the page may carry at once.
//
// Measured on this machine, serialising the sixteen-field rows the table reads
// into a page: 400 rows costs 0.20 MB and under a millisecond, 1,000 rows
// 0.50 MB and about 2 at worst, and the whole book of 3,429 entries 1.73 MB and
// between 6 and 9. A request on this plan gets 10 milliseconds of processor
// time for everything it does, and React's own serialisation costs more than
// the plain measurement. 400 entries leaves the rest of the request its
// allowance, and it is also what /jangad opens on, so the two pages behave the
// same way and the office only has one thing to learn.
export const STOCK_PAGE = 400;

// And how many a filter may bring back. A search, a date range or a place is
// somebody looking for something, so it is worth more of the allowance than the
// opening page is; past this the answer is to narrow the filter rather than to
// read further.
export const STOCK_MATCHES = 1000;

export type StockFilters = {
  q?: string;
  from?: string;
  to?: string;
  location?: string;
};

export type StockBookPage = {
  rows: StockRow[];
  // Every place the book has ever held stock in, for the filter. Not gathered
  // from `rows` any more: a page of 400 entries does not mention every place
  // somebody may want to filter by.
  locations: string[];
  // How many pieces the whole book holds. The page can no longer count them for
  // itself, and the foot of that page is where the office reads how big the
  // book is, so it is counted here: one statement, and free on the other path
  // because the document has been read anyway.
  total: number;
  // The cap that was in force, and whether it cut the list short. The page says
  // so on screen rather than quietly showing part of the book.
  cap: number;
  more: boolean;
  filtered: boolean;
};

// The rows the stock book page is showing, and nothing else.
//
// The database narrows by date, place and a plain LIKE, and hands back
// candidates; the design-number matching that decides which entries a phrase
// really names is done here, over those candidates, by the same searchStock()
// the page itself uses. See sqlStockPage() for why it is split that way.
//
// On the R2 path the whole document is still read, because a document can only
// be read whole, and the narrowing happens in memory afterwards. That path runs
// only until the book has been copied into the database, and it has to give the
// same answers while it does.
export async function listStockPage(filters: StockFilters = {}): Promise<StockBookPage> {
  const q = (filters.q || "").trim();
  const from = (filters.from || "").trim();
  const to = (filters.to || "").trim();
  const location = (filters.location || "").trim();
  const filtered = !!(q || from || to || location);
  const cap = filtered ? STOCK_MATCHES : STOCK_PAGE;

  let candidates: StockRow[];
  let locations: string[];
  let total: number;
  // True when the database had more candidates than were looked at, so an entry
  // beyond the cap may have matched and gone unseen. Honest either way: what
  // the screen says is that there are more than it is showing.
  let cut = false;

  if (await useSql()) {
    [candidates, locations, total] = await Promise.all([
      sqlStockPage({ q, from, to, location }, cap + 1),
      sqlStockLocations(),
      sqlStockCount(),
    ]);
    cut = candidates.length > cap;
  } else {
    const all = await listStockEntries();
    total = all.length;
    locations = [...new Set(all.map((e) => e.location).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
    // Dates are stored as yyyy-mm-dd, which compares correctly as text. An
    // entry with no date is outside every range rather than inside the open end
    // of one, exactly as the book has always read it.
    candidates = all
      .filter(
        (e) =>
          (!from || (e.date && e.date >= from)) &&
          (!to || (e.date && e.date <= to)) &&
          (!location || e.location === location)
      )
      .map(stockRowOf);
  }

  const matched = searchStock(candidates, q);
  return {
    rows: matched.slice(0, cap),
    locations,
    total,
    cap,
    more: cut || matched.length > cap,
    filtered,
  };
}

// --- Several stock numbers at once, for the audit ------------------------------

// The book's entry for each of these stock numbers, as the book's own page
// reads one.
//
// A row rather than the whole entry because that is what the audit shows and
// prices, and because on the database path it is the page's columns and no
// record parsed. On the document path the book is read whole, as it always is
// there, and narrowed here.
export async function stockRowsForNos(keys: string[]): Promise<StockRow[]> {
  if (keys.length === 0) return [];
  if (await useSql()) return sqlStockByNos(keys);

  const wanted = new Set(keys);
  return (await listStockEntries())
    .filter((e) => wanted.has(stockKey(e.stockNo)))
    .map(stockRowOf);
}

export async function getStockEntry(id: string): Promise<StockEntry | null> {
  if (await useSql()) return sqlGetStockEntry(id);

  const db = await readDB();
  return db.entries.find((e) => e.id === id) || null;
}

// Stock numbers run S0001, S0002 … The book keeps its own counter rather than
// counting rows, so deleting an entry never hands its number to the next piece.
export function stockNoFor(seq: number): string {
  return `S${String(seq).padStart(4, "0")}`;
}

// And the entry's own id, which is this portal's rather than the office's:
// nobody types it, and it is the address of the entry's page.
export function stockIdFor(seq: number): string {
  return `SB-${String(seq).padStart(5, "0")}`;
}

export async function nextStockNo(): Promise<string> {
  // A preview, not a number taken. If somebody else saves first this was a
  // guess, and the number on the saved entry is the right one.
  if (await useSql()) return stockNoFor((await sqlStockCounter()) + 1);

  // The new-entry form asks for this before anything is saved, so an
  // unconfigured portal shows S0001 rather than an error on a blank form.
  if (!isDbConfigured()) return stockNoFor(1);
  const db = await readDB();
  return stockNoFor(db.seq + 1);
}

export async function createStockEntry(input: NewStockEntry): Promise<StockEntry> {
  // In the database the number is raised and used inside one transaction, so
  // two pieces taken into stock in the same moment become S0410 and S0411 and
  // never both S0410. Against the document it still is what it always was: the
  // whole book read in, the counter raised, the whole book written back.
  const entry = (await useSql())
    ? await createInSql(input)
    : await createInDoc(input);

  // The jangad register asks for a Stock Code on every line of the piece; this
  // is where that code comes from, so it is written back rather than copied
  // across by hand. Best-effort: the stock entry is saved either way.
  if (entry.jangadIds?.length) {
    await stampJangadStockCode(entry.jangadIds, entry.stockNo).catch(() => {});
  }
  return entry;
}

// The entry into the database, under the next number in the book. The id and
// the stock number are left blank here because only the database knows what
// they are; a number typed by hand is carried through as it stands and wins.
// See sqlCreateStockEntry().
async function createInSql(input: NewStockEntry): Promise<StockEntry> {
  const now = new Date().toISOString();
  return sqlCreateStockEntry(
    { ...input, id: "", createdAt: now, updatedAt: now },
    {
      id: numberTemplate(stockIdFor),
      no: numberTemplate(stockNoFor),
    }
  );
}

// The entry into the JSON document, which is what runs until the book has been
// copied across. Unchanged: the book is read, the next number comes off the
// document's own counter, and the book is written back.
async function createInDoc(input: NewStockEntry): Promise<StockEntry> {
  const db = await readDB();
  db.seq += 1;
  const now = new Date().toISOString();
  const entry: StockEntry = {
    ...input,
    // A number typed by hand wins — pieces come in from elsewhere with numbers
    // already on them — but the counter still moves, so the next one is free.
    stockNo: input.stockNo || stockNoFor(db.seq),
    id: stockIdFor(db.seq),
    createdAt: now,
    updatedAt: now,
  };
  db.entries.push(entry);
  await writeDB(db);
  return entry;
}

export async function updateStockEntry(
  id: string,
  patch: NewStockEntry
): Promise<StockEntry | null> {
  // One entry read and one entry written, rather than the book twice. The read
  // is needed and cannot be done in the database: an edit keeps the identity
  // fields and keeps the links the form does not carry, so the entry as it
  // stands has to be in hand to merge onto.
  if (await useSql()) {
    const before = await sqlGetStockEntry(id);
    if (!before) return null;
    const updated = merged(before, patch);
    await sqlPutStockEntry(updated);
    return updated;
  }

  const db = await readDB();
  const idx = db.entries.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  const updated = merged(db.entries[idx], patch);
  db.entries[idx] = updated;
  await writeDB(db);
  return updated;
}

// An edit onto the entry as it stands. The identity fields (id, createdAt) are
// preserved because the patch does not carry them.
function merged(before: StockEntry, patch: NewStockEntry): StockEntry {
  return {
    ...before,
    ...patch,
    stockNo: patch.stockNo || before.stockNo,
    // Where the piece came from is not on the form, so an edit that does not
    // carry the link keeps the one the entry already had rather than cutting
    // the stock number loose from its jangad entries.
    jangadIds: patch.jangadIds ?? before.jangadIds,
    pdId: patch.pdId ?? before.pdId,
    pdNo: patch.pdNo ?? before.pdNo,
    demandNos: patch.demandNos ?? before.demandNos,
    memoNos: patch.memoNos ?? before.memoNos,
    mfgName: patch.mfgName ?? before.mfgName,
    updatedAt: new Date().toISOString(),
  };
}

// --- Deleting entries -----------------------------------------------------------
//
// Every delete from the Stock Book, one entry or fifty, comes through here, so
// the single delete and the admin's bulk delete keep the same rules. The row
// goes, and the Stock Code it stamped on its jangad lines comes off. Batched:
// on the R2 path a delete per entry would read and write the whole book once
// per entry, which is far past a request's 10 ms of processor time.
//
// An entry whose stock number is on a job card, a memo or a QC record stays,
// with the reason. If any of those three cannot be read, nothing is deleted.

// The most one request may carry. The page sends bigger selections in steps.
export const BULK_DELETE_MAX = 50;

export type BulkDeleteResult = {
  deleted: string[]; // stock numbers taken out
  kept: UndoKept[]; // stock numbers left in, and why
  missing: string[]; // ids that were not in the book (already gone)
};

// `force` is the owner's override, admin only and asked for twice on the page:
// an entry whose number is on a memo or a QC record goes from the Stock Book
// all the same, and the memo or QC record keeps its line as it was written.
// A number on a job card is still kept even then, because the card checks its
// numbers against this book and would be left holding a piece that is gone.
export async function deleteStockEntries(
  ids: string[],
  opts: { force?: boolean } = {}
): Promise<BulkDeleteResult> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return { deleted: [], kept: [], missing: [] };
  const sql = await useSql();

  // The entries as they stand, so their stock numbers can be looked up. The
  // R2 read refuses an unreadable document rather than calling it empty.
  let found: StockEntry[];
  if (sql) {
    found = (await Promise.all(unique.map((id) => sqlGetStockEntry(id))))
      .filter((e): e is StockEntry => !!e);
  } else {
    const wanted = new Set(unique);
    found = (await readBookForImport()).entries.filter((e) => wanted.has(e.id));
  }

  // Throws if a module cannot be read, which stops the whole request here,
  // before anything has been removed.
  const usedOn = await whereStockNosAreUsed(found.map((e) => e.stockNo));
  const kept: UndoKept[] = [];
  const go: StockEntry[] = [];
  for (const e of found) {
    const used = usedOn.get(stockKey(e.stockNo));
    const overridden = !!used && !!opts.force && !used.startsWith("on job card");
    if (used && !overridden) kept.push({ stockNo: e.stockNo, why: used });
    else go.push(e);
  }

  let gone: StockEntry[] = [];
  if (sql) {
    // Said plainly if it fails part-way, because some of the rows may already
    // be gone and the caller must not report "nothing was deleted".
    const ok = await Promise.all(go.map((e) => sqlDeleteStockEntry(e.id))).catch((err) => {
      throw new PartlyDeletedError(err);
    });
    gone = go.filter((_, i) => ok[i]);
  } else if (go.length) {
    // Read again just before the write, so an edit made while the other
    // modules were asked is not thrown away, and the stamps cleared are the
    // ones on the entry as it was when it went.
    const fresh = await readBookForImport();
    const wanted = new Set(go.map((e) => e.id));
    gone = fresh.entries.filter((e) => wanted.has(e.id));
    if (gone.length) {
      fresh.entries = fresh.entries.filter((e) => !wanted.has(e.id));
      await writeDB(fresh);
    }
  }

  // The Stock Code stamped on the jangad lines is what keeps a piece from
  // being offered again, so it comes off with the entry. Best-effort, as it
  // always was: the entries are gone either way.
  await clearJangadStamps(gone).catch(() => {});

  const goneIds = new Set(gone.map((e) => e.id));
  const keptIds = new Set(found.filter((e) => !go.includes(e)).map((e) => e.id));
  return {
    deleted: gone.map((e) => e.stockNo),
    kept,
    missing: unique.filter((id) => !goneIds.has(id) && !keptIds.has(id)),
  };
}

// A failure after removing had begun. On R2 the document is written once, so
// it is all or nothing there; on D1 each row is its own statement.
export class PartlyDeletedError extends Error {
  constructor(cause: unknown) {
    super(
      "The delete stopped part-way, so some of these entries may be gone. Look at the list again. " +
        (cause instanceof Error ? cause.message : String(cause))
    );
  }
}

// The Stock Code taken off the jangad lines of every entry that went, in one
// read and one write of the register rather than one per entry. A line is only
// cleared if it still carries that entry's own number, so a line stamped since
// with another number (a piece entered again by hand, say) is left alone.
async function clearJangadStamps(gone: StockEntry[]): Promise<void> {
  const carries = new Map<string, string>(); // jangad line id -> stock number
  for (const e of gone) for (const id of e.jangadIds || []) carries.set(id, e.stockNo);
  if (carries.size === 0) return;
  const rows = await getJangadRows([...carries.keys()]);
  const wanted = rows.filter((r) => r.stockCode === carries.get(r.id));
  if (!wanted.length) return;
  const { updateJangadRows } = await import("./jangadStore");
  await updateJangadRows(wanted.map((r) => ({ id: r.id, row: { ...r, stockCode: "" } })));
}

// For the nightly backup.
//
// The running number goes with the entries, as it always has: a restore that
// brought the entries back without it would start the book again at S0001 and
// write second entries under numbers that are already on pieces.
export async function exportStockBookDb(): Promise<StockBookDB> {
  if (await useSql()) {
    const [entries, seq] = await Promise.all([
      sqlListStockEntries(),
      sqlStockCounter(),
    ]);
    return { entries, seq };
  }
  return readDB();
}

// --- Taking a piece in from the jangad register ------------------------------

export type StockSeedPiece = {
  key: string; // design + piece, how the register writes it
  pieceNo: string;
  designNo: string;
  subDesignNo: string;
  product: string;
  mfgName: string;
  stockCode: string; // already in stock if this is filled
  jangadIds: string[];
  pdId?: string;
  pdNo?: string;
  // Everything the design number already knows, so the entry starts filled in
  // rather than blank.
  trace: DesignTrace | null;
  lines: StockLine[];
};

// Every piece the register knows about, with its diamond lines gathered into
// the shape a stock entry wants. What came back studded is what is now in the
// jewellery, so the used figures are the ones carried across — not what went
// out, some of which came back loose.
// The register is asked for the fourteen fields this uses rather than for its
// rows: everything else in a register row was parsed out of the stored record
// and thrown away, one JSON.parse per entry on a page that only lists pieces.
export async function piecesForStock(): Promise<StockSeedPiece[]> {
  const [rows, prices] = await Promise.all([jangadStockLines(), loadPrices()]);
  const byPiece = new Map<string, StockSeedPiece>();

  for (const r of rows) {
    const pieceNo = joinDesignNo(r.designNo, r.subDesignNo, "");
    if (!pieceNo) continue;
    const key = pieceNo.toUpperCase();
    let p = byPiece.get(key);
    if (!p) {
      p = {
        key, pieceNo, designNo: r.designNo, subDesignNo: r.subDesignNo,
        product: r.product, mfgName: r.mfgName, stockCode: r.stockCode,
        // Left off rather than blank when the entry has no PD sheet behind it,
        // which is the shape the form and the saved entry both expect.
        jangadIds: [], pdId: r.pdId || undefined, pdNo: r.pdNo || undefined,
        trace: null,
        lines: [],
      };
      byPiece.set(key, p);
    }
    p.jangadIds.push(r.id);
    if (r.stockCode && !p.stockCode) p.stockCode = r.stockCode;
    if (!p.product && r.product) p.product = r.product;

    const line: StockLine = {
      // What was studded, which is what is in the piece now.
      breakupWt: r.ctsUsed || r.carats,
      pcs: r.pcsUsed || r.pcs,
      shape: r.shape,
      sieve: r.size,
      code: "",
    };
    line.code = suggestCode(prices, line);
    if (hasContent(line)) p.lines.push(line);
  }

  // No traces here, deliberately.
  //
  // A trace walks the PD book, the demand book and the register for one design
  // number. This list used to trace every piece the register has ever held, so
  // opening the page cost a trace per piece — and the page it feeds shows the
  // piece number, the product, the factory and how many stone sizes it has,
  // none of which comes from a trace. The one piece somebody actually picks is
  // traced then, through the same lookup the design-number box already uses.
  const list = [...byPiece.values()];

  return list.sort((a, b) =>
    a.pieceNo.localeCompare(b.pieceNo, undefined, { numeric: true })
  );
}

// A piece that never went through the register — anything made before the
// portal, or a repair coming back — still has a design number, and the number
// still knows most of the entry.
export async function seedFromDesign(query: string): Promise<StockSeedPiece | null> {
  const trace = await traceDesign(query);
  if (!trace) return null;
  const known = await piecesForStock().catch(() => [] as StockSeedPiece[]);
  const already = known.find(
    (p) => p.pieceNo.toUpperCase() === trace.pieceNo.toUpperCase()
  );
  // The register's own figures, with the trace that was just worked out for
  // this one number put back on them.
  if (already) return { ...already, trace };
  return {
    key: trace.pieceNo.toUpperCase(),
    pieceNo: trace.pieceNo,
    designNo: trace.designNo,
    subDesignNo: "",
    product: trace.product,
    mfgName: trace.mfgName,
    stockCode: "",
    jangadIds: [],
    pdId: trace.pdId,
    pdNo: trace.pdNo,
    trace,
    lines: [],
  };
}

// Writes the stock number into the Stock Code column of every jangad line for
// the piece — the register's own record of when it left the workshop.
//
// Clearing a stamp is clearJangadStamps(), with the deletes.
async function stampJangadStockCode(ids: string[], stockNo: string): Promise<void> {
  const wanted = await getJangadRows(ids);
  if (!wanted.length) return;
  const { updateJangadRows } = await import("./jangadStore");
  await updateJangadRows(
    wanted.map((r) => ({ id: r.id, row: { ...r, stockCode: stockNo } }))
  );
}

// --- Taking in the office's stock workbook -------------------------------------
//
// The page reads the workbook in the browser and sends it here a hundred pieces
// at a time. Both stores are written the same way: a stock number the book
// already holds is skipped and left exactly as it is, and the book's own
// running number (S0001...) is neither used nor moved, because an imported
// piece keeps the sheet's number and gets an id of its own (SBI-...).
//
// "Not there" is an answer here as everywhere. Every function below throws
// when the book cannot be read, and never reads that as an empty book: an
// import that thought the book was empty would add every piece a second time.

export type { ImportSummary };

// Which of these stock numbers the book already holds, as the book spells them.
export async function stockNosInBook(stockNos: string[]): Promise<string[]> {
  const keys = [...new Set(stockNos.map(stockKey).filter(Boolean))];
  if (keys.length === 0) return [];
  if (await useSql()) return sqlStockNosIn(keys);
  const wanted = new Set(keys);
  return (await readBookForImport()).entries
    .filter((e) => wanted.has(stockKey(e.stockNo)))
    .map((e) => e.stockNo);
}

// The R2 document, read for an import. readDB() would fill in an empty book
// for a document that could not be parsed; here that has to be refused.
async function readBookForImport(): Promise<StockBookDB> {
  if (!isDbConfigured()) throw new Error("Storage is not set up, so the Stock Book cannot be read.");
  const db = await readDB();
  if (!Array.isArray(db.entries)) throw new Error("The Stock Book could not be read.");
  return db;
}

export type ImportBatchResult = { added: string[]; skipped: string[] };

// One batch of checked pieces into the book. Whole or not at all: on D1 one
// statement, on R2 one write of the document.
export async function importStockBatch(
  pieces: ImportPiece[],
  mark: Omit<StockImportMark, "row">
): Promise<ImportBatchResult> {
  const entries: StockEntry[] = pieces.map((p) => ({
    stockNo: p.stockNo,
    date: p.date,
    design: p.design,
    designNo: p.designNo,
    category: p.category,
    subCategory: p.subCategory,
    subSubCategory: p.subSubCategory,
    location: p.location,
    goldDetails: p.goldDetails,
    inchSize: p.inchSize,
    grossWt: p.grossWt,
    netWt: p.netWt,
    partyName: p.partyName,
    // The workbook has no polki column. Every piece is priced at the plain
    // labour rate until somebody ticks it on the entry.
    polkiLabour: false,
    lines: p.lines.length ? p.lines : [{ ...BLANK_LINE }],
    comments: p.comments,
    imported: { ...mark, row: p.row },
    id: importedEntryId(mark.id, p.row),
    createdAt: mark.at,
    updatedAt: mark.at,
  }));

  // The highest number in the Stock Book's own series (S0001) in this batch.
  // The counter is moved up to it, never down, so the next piece taken into
  // stock by hand is given a number nobody has yet.
  const highest = Math.max(0, ...entries.map((e) => portalNumberOf(e.stockNo)));

  if (await useSql()) {
    const added = await sqlImportStockEntries(entries);
    if (highest) await sqlRaiseStockCounter(highest);
    const got = new Set(added.map(stockKey));
    return { added, skipped: entries.filter((e) => !got.has(stockKey(e.stockNo))).map((e) => e.stockNo) };
  }

  const db = await readBookForImport();
  const have = new Set(db.entries.map((e) => stockKey(e.stockNo)));
  const ids = new Set(db.entries.map((e) => e.id));
  const added: string[] = [];
  const skipped: string[] = [];
  for (const e of entries) {
    if (have.has(stockKey(e.stockNo))) {
      skipped.push(e.stockNo);
      continue;
    }
    if (ids.has(e.id)) throw new Error(`Entry ${e.id} is already in the Stock Book. Nothing in this batch was saved.`);
    db.entries.push(e);
    have.add(stockKey(e.stockNo));
    added.push(e.stockNo);
  }
  const raised = highest > (db.seq || 0);
  if (raised) db.seq = highest;
  if (added.length || raised) await writeDB(db);
  return { added, skipped };
}

export async function listStockImports(): Promise<ImportSummary[]> {
  if (await useSql()) return sqlListImports();
  const db = await readBookForImport();
  const by = new Map<string, ImportSummary>();
  for (const e of db.entries) {
    const m = e.imported;
    if (!m?.id) continue;
    const s = by.get(m.id) || { id: m.id, at: m.at, by: m.by, file: m.file, count: 0 };
    s.count++;
    by.set(m.id, s);
  }
  return [...by.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
}

// Which of these stock numbers are on a job card, a memo or a QC record, keyed
// by stockKey(), with the first place found as the reason. Shared by the undo
// and by the bulk delete so the two can never disagree about what "in use"
// means. Any of the three that cannot be read throws, and the caller stops:
// a module that could not be read is not a module that does not mention it.
async function whereStockNosAreUsed(stockNos: string[]): Promise<Map<string, string>> {
  const keys = [...new Set(stockNos.map(stockKey).filter(Boolean))];
  const usedOn = new Map<string, string>();
  if (keys.length === 0) return usedOn;
  const [cards, memos, qc] = await Promise.all([
    jobCardsForStockNos(keys),
    memosForStockNos(keys),
    qcRowsForStockNos(keys),
  ]);
  for (const c of cards) if (!usedOn.has(c.key)) usedOn.set(c.key, `on job card ${c.cardNo}`);
  for (const [key, found] of memos) {
    if (found.length && !usedOn.has(key)) usedOn.set(key, `on memo ${found[0].memoNo}`);
  }
  for (const r of qc) {
    const k = stockKey(r.stockNo);
    if (!usedOn.has(k)) usedOn.set(k, `on QC record ${r.qcNo}`);
  }
  return usedOn;
}

export type UndoKept = { stockNo: string; why: string };
export type UndoBatchResult = { removed: string[]; kept: UndoKept[]; next: string | null };

// One step of undoing an import: up to `limit` of its entries after `after`
// (an entry id), looked at and removed where they may be. An entry stays when
// it has been changed since the import, or when its stock number is on a job
// card, a memo or a QC record. `next` is where the following step starts, or
// null when the import has been gone through.
export async function undoImportBatch(
  importId: string,
  after: string,
  limit: number
): Promise<UndoBatchResult> {
  const sql = await useSql();
  let page: { id: string; stockNo: string; unchanged: boolean }[];
  if (sql) {
    page = await sqlImportedEntries(importId, after, limit + 1);
  } else {
    const doc = await readBookForImport();
    page = doc.entries
      .filter((e) => e.imported?.id === importId && e.id > after)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit + 1)
      .map((e) => ({ id: e.id, stockNo: e.stockNo, unchanged: e.updatedAt === e.imported?.at }));
  }
  const more = page.length > limit;
  page = page.slice(0, limit);
  const next = more ? page[page.length - 1].id : null;
  if (page.length === 0) return { removed: [], kept: [], next: null };

  // Where each number is used. Any module that cannot be read stops the undo
  // rather than reading as "used nowhere".
  const usedOn = await whereStockNosAreUsed(page.map((e) => e.stockNo));

  const kept: UndoKept[] = [];
  const go: string[] = [];
  for (const e of page) {
    const used = usedOn.get(stockKey(e.stockNo));
    if (!e.unchanged) kept.push({ stockNo: e.stockNo, why: "changed since the import" });
    else if (used) kept.push({ stockNo: e.stockNo, why: used });
    else go.push(e.id);
  }

  let removedIds: string[];
  if (sql) {
    removedIds = await sqlDeleteUnchangedImported(importId, go);
  } else {
    // Read again just before the write, so an edit made while the other
    // modules were asked is not thrown away.
    const fresh = await readBookForImport();
    const wanted = new Set(go);
    const out = fresh.entries.filter(
      (e) => wanted.has(e.id) && e.imported?.id === importId && e.updatedAt === e.imported?.at
    );
    const gone = new Set(out.map((e) => e.id));
    if (gone.size) {
      fresh.entries = fresh.entries.filter((e) => !gone.has(e.id));
      await writeDB(fresh);
    }
    removedIds = [...gone];
  }
  const byId = new Map(page.map((e) => [e.id, e.stockNo]));
  const removedSet = new Set(removedIds);
  for (const id of go) {
    if (!removedSet.has(id)) kept.push({ stockNo: byId.get(id) || id, why: "changed while the undo was running" });
  }
  return { removed: removedIds.map((id) => byId.get(id) || id), kept, next };
}
