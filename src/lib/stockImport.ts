// Taking the office's own stock workbook into the Stock Book.
//
// The workbook is read in the browser (see stockImportRead.ts), never on the
// server: a Worker request gets 10 ms of processor time and unpacking a
// two-thousand-row sheet costs hundreds. What the browser reads is turned into
// pieces here, and the server checks every piece again through the same
// checkImportPiece() before it saves anything, because a request can be made by
// hand and the browser is never trusted.
//
// No server-only imports, and nothing that reads storage: the page and the
// route handler both use this file.
import { stockKey } from "./memoFormat";
import type { StockLine } from "./stockBookConfig";

// How many pieces one request saves. Each request reads nothing but the stock
// numbers it is about and writes its pieces in one statement, so the Worker's
// own work is turning 100 small records into JSON, well inside its allowance.
export const IMPORT_BATCH = 100;

// How many stock numbers one "which of these are already in?" question carries.
export const CHECK_BATCH = 1000;

// How many entries one undo request looks at.
export const UNDO_BATCH = 50;

// One piece as the sheet describes it. Money is not here on purpose: the Stock
// Book values every piece from the portal's price list, as it does now.
export type ImportPiece = {
  row: number; // the sheet's own row number, for telling the owner where
  stockNo: string;
  date: string; // yyyy-mm-dd, or blank
  design: string;
  designNo: string;
  category: string;
  subCategory: string;
  subSubCategory: string;
  location: string;
  goldDetails: string;
  inchSize: string;
  grossWt: string;
  netWt: string;
  partyName: string;
  comments: string;
  lines: StockLine[];
};

export type RowNote = { row: number; stockNo: string; why: string };

export type ParsedSheet = {
  sheetName: string;
  headerRow: number;
  numbered: number; // rows with a stock number
  pieces: ImportPiece[]; // good pieces, in sheet order
  continuation: number; // extra diamond lines attached to the piece above
  empty: RowNote[]; // numbered rows with nothing else, skipped
  problems: RowNote[]; // rows that cannot be imported as they stand
  // Values that differ from another value in the same column only by spaces or
  // capitals ("PRATIK C6" and "PRATIKC6"). Imported as written; said so the
  // office can tidy the sheet if it wants to.
  lookAlikes: { column: string; values: string[] }[];
  // Columns this workbook does not have. Older stock sheets lack some; their
  // pieces come in with those fields left empty rather than not at all.
  missingColumns: string[];
};

// --- Finding the columns -------------------------------------------------------

// A header as it is compared: stray spaces and capitals do not matter, so
// " Diamond Price ($)" is found as "diamond price ($)".
export const headerKey = (v: unknown): string =>
  String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

// The columns this import reads, by the workbook's own header names. The money
// columns, the totals, POINTERS, "Image Link" and "Name" are not read.
const COLUMNS = {
  stockNo: "Sr. No.",
  date: "DATE",
  design: "DESIGN",
  designNo: "Design Number",
  category: "Category",
  subCategory: "Sub-Category",
  subSubCategory: "Sub-Sub-Category",
  location: "LOCATION",
  goldDetails: "Gold Details",
  inchSize: "INCH SIZE",
  grossWt: "GROSS WEIGHT",
  netWt: "NET WEIGHT",
  breakupWt: "DIAMOND WEIGHT BREAKUP",
  pcs: "DIA PCS.",
  shape: "SHAPE",
  sieve: "Sieve / Size",
  partyName: "PARTY NAME",
  code: "Product Code",
  comments: "COMMENTS",
} as const;

type Field = keyof typeof COLUMNS;

// Where an older sheet keeps the same figure under another heading. An old
// sheet with no per-line breakup still says how heavy the piece's diamonds are
// in all and how many there are, which is better than an empty line.
//
// The office's older workbook (tab STOCK) names the per-line figures "Stone
// Weight Breakup" and "Stone Pcs.", so those are read first.
const FALLBACK: Partial<Record<Field, string[]>> = {
  breakupWt: ["Stone Weight Breakup", "TOTAL DIAMOND WEIGHT"],
  pcs: ["Stone Pcs.", "TOTAL DIA PCS.", "Total Stone Pcs"],
};

// The fields that belong to the piece as a whole. A row with any of these and
// no stock number is a piece whose number is missing, not another diamond line.
// COMMENTS is not one of them: the office writes notes on a piece's further
// diamond lines too ("YG TO WHITE GOLD MADE"), and those belong to the piece.
const PIECE_FIELDS: Field[] = [
  "date", "design", "designNo", "category", "subCategory", "subSubCategory",
  "location", "goldDetails", "inchSize", "grossWt", "netWt", "partyName",
];
const LINE_FIELDS: Field[] = ["breakupWt", "pcs", "shape", "sieve", "code"];
const NUMBER_FIELDS: Field[] = ["grossWt", "netWt", "breakupWt", "pcs"];

export type Sheet = { sheet: string; data: unknown[][] };

export class ImportError extends Error {}

// --- Reading cells ---------------------------------------------------------------

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return isoDate(v);
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  return String(v).trim();
}

const pad2 = (n: number) => String(n).padStart(2, "0");

// The reader gives a date cell back as midnight UTC on that day, so the UTC
// parts are the day the office typed, whatever the computer's own time zone.
function isoDate(d: Date): string {
  if (isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function validIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// A date as the cell holds it: a real date, an Excel day number in a cell not
// formatted as a date, or text the way the office writes dates.
function readDate(v: unknown): { value: string; ok: boolean } {
  if (v === null || v === undefined || v === "") return { value: "", ok: true };
  if (v instanceof Date) {
    const s = isoDate(v);
    return { value: s, ok: !!s };
  }
  if (typeof v === "number" && Number.isFinite(v) && v > 20000 && v < 80000) {
    // Excel counts days from 30 December 1899.
    return { value: isoDate(new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000)), ok: true };
  }
  const t = String(v).trim();
  if (!t) return { value: "", ok: true };
  if (validIsoDate(t)) return { value: t, ok: true };
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) {
    const s = `${m[3]}-${pad2(+m[2])}-${pad2(+m[1])}`;
    if (validIsoDate(s)) return { value: s, ok: true };
  }
  return { value: t, ok: false };
}

const NUMBER_TEXT = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
export const isNumberText = (s: string): boolean => NUMBER_TEXT.test(s);

// --- The sheet into pieces -------------------------------------------------------

export function findStockSheet(sheets: Sheet[]): Sheet {
  const sheet = sheets.find((s) => headerKey(s.sheet) === "stock");
  if (!sheet) {
    const names = sheets.map((s) => `"${s.sheet}"`).join(", ");
    throw new ImportError(`This workbook has no tab called Stock. Its tabs are ${names}.`);
  }
  return sheet;
}

export function parseStockSheet(sheet: Sheet): ParsedSheet {
  const rows = sheet.data;

  // The header row is the one naming Sr. No. and at least two more of the
  // columns this import reads, found by name rather than assumed to be the
  // first. Older sheets do not all have every column.
  const known = new Set(Object.values(COLUMNS).map(headerKey));
  let headerAt = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const keys = new Set((rows[i] || []).map(headerKey));
    const others = [...keys].filter((k) => k !== headerKey(COLUMNS.stockNo) && known.has(k)).length;
    if (keys.has(headerKey(COLUMNS.stockNo)) && others >= 2) {
      headerAt = i;
      break;
    }
  }
  if (headerAt < 0) {
    throw new ImportError(`The Stock tab has no heading row with "Sr. No." and the other stock columns in it.`);
  }

  const header = (rows[headerAt] || []).map(headerKey);
  const col = {} as Record<Field, number>;
  const missing: string[] = [];
  for (const [field, name] of Object.entries(COLUMNS) as [Field, string][]) {
    let at = header.indexOf(headerKey(name));
    for (const alt of FALLBACK[field] || []) {
      if (at < 0) at = header.indexOf(headerKey(alt));
    }
    // A column the sheet does not have is read as empty on every row.
    if (at < 0) missing.push(name);
    col[field] = at;
  }

  const out: ParsedSheet = {
    sheetName: sheet.sheet, headerRow: headerAt + 1, numbered: 0, pieces: [],
    continuation: 0, empty: [], problems: [], lookAlikes: [], missingColumns: missing,
  };

  // The piece the next diamond line belongs to: the last numbered row, as long
  // as nothing but further lines has come since.
  let current: { piece: ImportPiece | null; stockNo: string; row: number } | null = null;
  const bad = new Set<ImportPiece>();
  const problem = (row: number, stockNo: string, why: string) => out.problems.push({ row, stockNo, why });

  for (let i = headerAt + 1; i < rows.length; i++) {
    const raw = rows[i] || [];
    const rowNo = i + 1;
    const cells = {} as Record<Field, unknown>;
    const text = {} as Record<Field, string>;
    for (const f of Object.keys(COLUMNS) as Field[]) {
      cells[f] = col[f] < 0 ? undefined : raw[col[f]];
      text[f] = col[f] < 0 ? "" : cellText(raw[col[f]]);
      // The old sheet's template rows repeat the heading in the cell
      // ("COMMENTS", "Design Number"). That is an empty cell, not a value.
      if (text[f] && col[f] >= 0 && headerKey(text[f]) === header[col[f]]) {
        text[f] = "";
        cells[f] = undefined;
      }
    }
    const anyCell = raw.some((v) => cellText(v) !== "");
    if (!anyCell) {
      // A blank row ends the piece above, so a stray line further down is
      // never quietly added to the wrong piece.
      current = null;
      continue;
    }

    const hasPieceData = PIECE_FIELDS.some((f) => text[f] !== "");
    const hasLine = LINE_FIELDS.some((f) => text[f] !== "");

    // A figure that is not a number ("NA", "-", "1.40 cts") cannot be priced
    // or added up, so the field is left empty, and what was written goes into
    // the piece's comments so nothing typed is lost. The owner asked for every
    // piece to come in with what it has rather than be held back.
    const notes: string[] = [];
    for (const f of NUMBER_FIELDS) {
      if (text[f] !== "" && !isNumberText(text[f])) {
        notes.push(`${COLUMNS[f]} written as "${text[f]}"`);
        text[f] = "";
      }
    }
    const line: StockLine = {
      breakupWt: text.breakupWt, pcs: text.pcs, shape: text.shape, sieve: text.sieve, code: text.code,
    };

    if (!text.stockNo) {
      if (hasPieceData && !hasLine) {
        problem(rowNo, "", "This row has piece details but no stock number in Sr. No.");
        current = null;
        continue;
      }
      // A further diamond line that repeats a detail of its piece (the office
      // sometimes copies the party name down) is still a line of that piece.
      // A detail that disagrees with the piece is a question for the office.
      if (hasPieceData && current?.piece) {
        const p = current.piece as unknown as Record<string, string>;
        const differs = PIECE_FIELDS.filter((f) => text[f] !== "" && f !== "date" && text[f] !== p[f]);
        if (differs.length || (text.date && readDate(cells.date).value !== p.date)) {
          // Kept as a line of the piece; the details it disagrees on are
          // written into the comments for the office to look at.
          for (const f of differs) notes.push(`${COLUMNS[f]} "${text[f]}"`);
          if (text.date && readDate(cells.date).value !== p.date) notes.push(`DATE "${readDate(cells.date).value}"`);
        }
      }
      if (!hasLine && !text.comments && !notes.length) {
        // Only the columns this import does not read (money, pointers, totals).
        // Nothing to take in, and nothing lost by leaving it.
        continue;
      }
      if (!current) {
        problem(rowNo, "", "This diamond line has no piece above it to belong to.");
        continue;
      }
      if (!current.piece) {
        problem(rowNo, current.stockNo, `This diamond line belongs to ${current.stockNo} on row ${current.row}, which is not being imported.`);
        continue;
      }
      // A note written on a further line is kept with the piece, once, and
      // so is anything this line had that could not go in a field.
      if (text.comments) addNote(current.piece, text.comments);
      if (notes.length) addNote(current.piece, `Row ${rowNo}: ${notes.join("; ")}`);
      line.breakupWt = text.breakupWt;
      line.pcs = text.pcs;
      if (hasLine) {
        current.piece.lines.push(line);
        out.continuation++;
      }
      continue;
    }

    out.numbered++;
    const stockNo = text.stockNo;

    // Nothing but a stock number and perhaps a description: a row started and
    // never filled in. The owner says these are mistakes.
    // Anything at all beyond the number and a description is a piece worth
    // taking in, however little of it there is.
    const empty = !hasLine && PIECE_FIELDS.every((f) => f === "design" || text[f] === "");
    if (empty) {
      out.empty.push({ row: rowNo, stockNo, why: "Empty row, not imported" });
      current = { piece: null, stockNo, row: rowNo };
      continue;
    }

    // A date that cannot be read is left empty and kept in the comments.
    const date = readDate(cells.date);
    if (!date.ok || (date.value && !validIsoDate(date.value))) {
      notes.push(`DATE written as "${date.value}"`);
      date.value = "";
    }

    const piece: ImportPiece = {
      row: rowNo,
      stockNo,
      date: date.value,
      design: text.design,
      designNo: text.designNo,
      category: text.category,
      subCategory: text.subCategory,
      subSubCategory: text.subSubCategory,
      location: text.location,
      goldDetails: text.goldDetails,
      inchSize: text.inchSize,
      grossWt: text.grossWt,
      netWt: text.netWt,
      partyName: text.partyName,
      comments: text.comments,
      lines: LINE_FIELDS.some((f) => text[f] !== "") ? [{ ...line, breakupWt: text.breakupWt, pcs: text.pcs }] : [],
    };
    if (notes.length) addNote(piece, notes.join("; "));
    out.pieces.push(piece);
    current = { piece, stockNo, row: rowNo };
  }

  // The same stock number twice in one file: neither is taken, because which
  // one is right is the office's call, not the portal's.
  const byKey = new Map<string, ImportPiece[]>();
  for (const p of out.pieces) {
    const k = stockKey(p.stockNo);
    byKey.set(k, [...(byKey.get(k) || []), p]);
  }
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    for (const p of list) {
      bad.add(p);
      problem(p.row, p.stockNo, `${p.stockNo} appears ${list.length} times in the file (rows ${list.map((x) => x.row).join(", ")}).`);
    }
  }
  for (const p of bad) {
    if (!out.problems.some((x) => x.row === p.row)) problem(p.row, p.stockNo, `${p.stockNo} has a diamond line that could not be read.`);
  }
  out.pieces = out.pieces.filter((p) => !bad.has(p));
  out.problems.sort((a, b) => a.row - b.row);
  out.lookAlikes = lookAlikes(out.pieces);
  return out;
}

// A note added to a piece's comments, once.
function addNote(piece: ImportPiece, note: string) {
  const said = piece.comments ? piece.comments.split(" | ") : [];
  if (said.includes(note)) return;
  piece.comments = piece.comments ? `${piece.comments} | ${note}` : note;
}

// S0001, S0412: the numbers the Stock Book hands out itself. The office's
// older sheets use the same series, so such a number is taken in as it stands
// and the Stock Book's own counter is moved past it (see importStockBatch), so
// the portal never hands out a number that is already in the book.
export function portalNumberOf(stockNo: string): number {
  const m = /^S(\d+)$/i.exec(stockNo.trim());
  return m ? Number(m[1]) : 0;
}

function lookAlikes(pieces: ImportPiece[]): { column: string; values: string[] }[] {
  const columns: [string, (p: ImportPiece) => string[]][] = [
    ["PARTY NAME", (p) => [p.partyName]],
    ["Category", (p) => [p.category]],
    ["Sub-Category", (p) => [p.subCategory]],
    ["LOCATION", (p) => [p.location]],
    ["Gold Details", (p) => [p.goldDetails]],
    ["SHAPE", (p) => p.lines.map((l) => l.shape)],
  ];
  const out: { column: string; values: string[] }[] = [];
  for (const [column, get] of columns) {
    const groups = new Map<string, Set<string>>();
    for (const p of pieces) {
      for (const v of get(p)) {
        if (!v) continue;
        const k = v.toUpperCase().replace(/\s+/g, "");
        if (!groups.has(k)) groups.set(k, new Set());
        groups.get(k)!.add(v);
      }
    }
    for (const set of groups.values()) {
      if (set.size > 1) out.push({ column, values: [...set].sort() });
    }
  }
  return out;
}

// --- The server's own check of one piece ----------------------------------------

const LIMITS: Partial<Record<keyof ImportPiece, number>> = { comments: 6000 };
const TEXT_FIELDS = [
  "stockNo", "date", "design", "designNo", "category", "subCategory", "subSubCategory",
  "location", "goldDetails", "inchSize", "grossWt", "netWt", "partyName", "comments",
] as const;
const MAX_LINES = 150;

// One piece as a request carried it, checked as if the browser had never seen
// it. Gives back the piece, cleaned, or the reason it is refused.
export function checkImportPiece(raw: unknown): { piece: ImportPiece } | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "A piece is not readable." };
  const r = raw as Record<string, unknown>;
  const piece = { row: 0, lines: [] } as unknown as ImportPiece;
  const row = Number(r.row);
  piece.row = Number.isInteger(row) && row > 0 && row < 1_000_000 ? row : 0;

  for (const f of TEXT_FIELDS) {
    const v = r[f];
    if (v !== undefined && v !== null && typeof v !== "string") return { error: `${f} is not text.` };
    const s = typeof v === "string" ? v.trim() : "";
    if (s.length > (LIMITS[f] ?? 200)) return { error: `${f} is too long.` };
    (piece as Record<string, unknown>)[f] = s;
  }
  const who = piece.stockNo || "A piece";
  if (!piece.stockNo) return { error: "A piece has no stock number." };
  // The row is part of the entry's id, so it has to be there.
  if (!piece.row) return { error: `${who}: the sheet row is missing.` };
  if (piece.stockNo.length > 40) return { error: `${who}: the stock number is too long.` };
  if (!stockKey(piece.stockNo)) return { error: `${who}: the stock number has no letters or digits in it.` };
  if (piece.date && !validIsoDate(piece.date)) return { error: `${who}: the date is not a date.` };
  for (const f of ["grossWt", "netWt"] as const) {
    if (piece[f] && !isNumberText(piece[f])) return { error: `${who}: ${f === "grossWt" ? "gross" : "net"} weight is not a number.` };
  }

  if (!Array.isArray(r.lines)) return { error: `${who}: the diamond lines are not readable.` };
  if (r.lines.length > MAX_LINES) return { error: `${who} has more than ${MAX_LINES} diamond lines.` };
  for (const rawLine of r.lines) {
    if (!rawLine || typeof rawLine !== "object") return { error: `${who}: a diamond line is not readable.` };
    const l = rawLine as Record<string, unknown>;
    const line = {} as StockLine;
    for (const f of ["breakupWt", "pcs", "shape", "sieve", "code"] as const) {
      const v = l[f];
      if (v !== undefined && v !== null && typeof v !== "string") return { error: `${who}: a diamond line is not readable.` };
      const s = typeof v === "string" ? v.trim() : "";
      if (s.length > 200) return { error: `${who}: a diamond line is too long.` };
      line[f] = s;
    }
    if (line.breakupWt && !isNumberText(line.breakupWt)) return { error: `${who}: a diamond weight is not a number.` };
    if (line.pcs && !isNumberText(line.pcs)) return { error: `${who}: a diamond pieces count is not a number.` };
    if (line.breakupWt || line.pcs || line.shape || line.sieve || line.code) piece.lines.push(line);
  }

  const empty = piece.lines.length === 0 && PIECE_FIELDS.every(
    (f) => f === "design" || !(piece as unknown as Record<string, string>)[f]
  );
  if (empty) return { error: `${who} is an empty row.` };
  return { piece };
}

// --- Naming an import -----------------------------------------------------------

// IM-<start time in base 36>-<four random letters>. The start time is in the
// id so every batch of one import is stamped with the same moment, which keeps
// the pieces together and in stock-number order at the top of the book.
export function newImportId(now = Date.now()): string {
  const rand = Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
  return `IM-${now.toString(36).toUpperCase()}-${rand}`;
}

export function importStartOf(id: string): number | null {
  const m = /^IM-([0-9A-Z]{6,10})-([A-Z0-9]{4})$/.exec(id);
  if (!m) return null;
  const t = parseInt(m[1], 36);
  return Number.isFinite(t) ? t : null;
}

// The entry's own id: the import and the sheet row, which are unique together.
export const importedEntryId = (importId: string, row: number): string =>
  `SBI-${importId.slice(3)}-${String(row).padStart(5, "0")}`;
