// Taking the office's stock workbook into the Stock Book, a batch at a time.
//
// The browser reads the workbook and sends pieces here; nothing it says is
// taken on trust. Every piece is checked again, the stock numbers already in
// the book are asked for again inside the write. Anyone with the Stock Book may
// import, as the owner asked, since the office's staff keep the workbook.
// Undoing an import takes thousands of entries out at once, so that stays with
// an admin.
import { NextRequest, NextResponse } from "next/server";
import { currentSession } from "@/lib/currentUser";
import { canUseModule } from "@/lib/access";
import {
  importStockBatch, listStockImports, stockNosInBook, undoImportBatch,
} from "@/lib/stockBookStore";
import {
  CHECK_BATCH, IMPORT_BATCH, UNDO_BATCH, checkImportPiece, importStartOf, newImportId,
  type ImportPiece,
} from "@/lib/stockImport";
import { stockKey } from "@/lib/memoFormat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_ACCESS = "Only someone with the Stock Book can import stock.";
const ADMIN_ONLY = "Only an admin can undo an import.";

// The person importing: signed in and given the Stock Book (an admin always is).
async function importer() {
  const session = await currentSession();
  if (!session) return null;
  return session.role === "admin" || canUseModule(session, "stockbook") ? session : null;
}
// An import is one sitting. A batch carrying an import id started longer ago
// than this is refused, so an old id cannot be used to stamp new entries.
const IMPORT_WINDOW_MS = 24 * 60 * 60 * 1000;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(): Promise<NextResponse> {
  if (!(await importer())) return bad(NO_ACCESS, 403);
  try {
    return NextResponse.json({ imports: await listStockImports() });
  } catch (err) {
    return bad(`The Stock Book could not be read, so the imports cannot be listed. ${msg(err)}`, 503);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await importer();
  if (!session) return bad(NO_ACCESS, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid request.");
  }

  if (body.action === "check") return check(body);
  if (body.action === "import") return importBatch(body, session.username);
  if (body.action === "undo") {
    if (session.role !== "admin") return bad(ADMIN_ONLY, 403);
    return undo(body);
  }
  return bad("Invalid request.");
}

// Which of these stock numbers the book already holds.
async function check(body: Record<string, unknown>): Promise<NextResponse> {
  const nos = body.stockNos;
  if (!Array.isArray(nos) || nos.length > CHECK_BATCH || nos.some((n) => typeof n !== "string" || n.length > 40)) {
    return bad("Invalid request.");
  }
  try {
    return NextResponse.json({ existing: await stockNosInBook(nos as string[]) });
  } catch (err) {
    return bad(`The Stock Book could not be read, so nothing can be imported yet. ${msg(err)}`, 503);
  }
}

async function importBatch(body: Record<string, unknown>, by: string): Promise<NextResponse> {
  // The first batch of an import is given its id here; the rest carry it back.
  let importId = typeof body.importId === "string" ? body.importId : "";
  const now = Date.now();
  if (!importId) {
    importId = newImportId(now);
  } else {
    const start = importStartOf(importId);
    if (start === null || start > now + 60_000 || now - start > IMPORT_WINDOW_MS) {
      return bad("This import was started too long ago. Choose the file again to start a new one.");
    }
  }
  const start = importStartOf(importId)!;

  const file = typeof body.file === "string" ? body.file.trim().slice(0, 200) : "";
  const raw = body.pieces;
  if (!Array.isArray(raw) || raw.length === 0) return bad("There are no pieces in this batch.");
  if (raw.length > IMPORT_BATCH) return bad(`A batch can carry ${IMPORT_BATCH} pieces at most.`);

  const pieces: ImportPiece[] = [];
  const keys = new Set<string>();
  const rows = new Set<number>();
  for (const r of raw) {
    const checked = checkImportPiece(r);
    if ("error" in checked) return bad(`${checked.error} Nothing in this batch was saved.`);
    const p = checked.piece;
    const k = stockKey(p.stockNo);
    if (keys.has(k)) return bad(`${p.stockNo} is in this batch twice. Nothing in this batch was saved.`);
    if (rows.has(p.row)) return bad(`Row ${p.row} is in this batch twice. Nothing in this batch was saved.`);
    keys.add(k);
    rows.add(p.row);
    pieces.push(p);
  }

  try {
    const result = await importStockBatch(pieces, {
      id: importId, at: new Date(start).toISOString(), by, file,
    });
    return NextResponse.json({ importId, ...result });
  } catch (err) {
    return bad(`This batch was not saved. ${msg(err)}`, 503);
  }
}

async function undo(body: Record<string, unknown>): Promise<NextResponse> {
  const importId = typeof body.importId === "string" ? body.importId : "";
  const after = typeof body.after === "string" ? body.after : "";
  if (importStartOf(importId) === null || after.length > 60) return bad("Invalid request.");
  try {
    return NextResponse.json(await undoImportBatch(importId, after, UNDO_BATCH));
  } catch (err) {
    return bad(`Nothing more was removed. ${msg(err)}`, 503);
  }
}
