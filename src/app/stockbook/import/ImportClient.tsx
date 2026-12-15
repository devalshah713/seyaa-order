"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  CHECK_BATCH, IMPORT_BATCH, ImportError, type ImportPiece, type ParsedSheet, type RowNote,
} from "@/lib/stockImport";
import { stockKey } from "@/lib/memoFormat";

type Summary = { id: string; at: string; by: string; file: string; count: number };
type Kept = { stockNo: string; why: string };

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/stockbook/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `The server answered ${res.status}.`);
  return data as T;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function when(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

// The office's stock workbook into the Stock Book.
//
// The file is read here, in the browser, and never sent whole: the server only
// ever sees a hundred pieces at a time. Nothing is saved until the preview has
// been read and the import button pressed.
export default function ImportClient({ canUndo }: { canUndo: boolean }) {
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [existing, setExisting] = useState<string[] | null>(null);
  const [progress, setProgress] = useState("");
  const [done, setDone] = useState<{ added: number; skipped: string[]; seconds: number } | null>(null);
  const [imports, setImports] = useState<Summary[] | null>(null);
  const [importsError, setImportsError] = useState("");
  const [undoNote, setUndoNote] = useState<{ id: string; removed: number; kept: Kept[]; error: string } | null>(null);

  const loadImports = useCallback(async () => {
    setImportsError("");
    try {
      const res = await fetch("/api/stockbook/import");
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `The server answered ${res.status}.`);
      setImports(data.imports as Summary[]);
    } catch (err) {
      setImports(null);
      setImportsError(msg(err));
    }
  }, []);
  useEffect(() => { void loadImports(); }, [loadImports]);

  // Which of the file's pieces the book already has. Asked of the server, and
  // a server that cannot answer means no import, never "none of them".
  async function checkBook(pieces: ImportPiece[]): Promise<string[]> {
    const found: string[] = [];
    for (let i = 0; i < pieces.length; i += CHECK_BATCH) {
      const nos = pieces.slice(i, i + CHECK_BATCH).map((p) => p.stockNo);
      const data = await post<{ existing: string[] }>({ action: "check", stockNos: nos });
      found.push(...data.existing);
    }
    return found;
  }

  async function choose(file: File | undefined) {
    setError(""); setParsed(null); setExisting(null); setDone(null); setProgress("");
    if (!file) return;
    setFileName(file.name);
    setBusy("Reading the workbook…");
    try {
      const { readStockWorkbook } = await import("@/lib/stockImportRead");
      const sheet = await readStockWorkbook(file);
      setParsed(sheet);
      setBusy("Checking which pieces are already in the Stock Book…");
      setExisting(await checkBook(sheet.pieces));
    } catch (err) {
      setError(
        err instanceof ImportError
          ? err.message
          : `The file could not be read as an Excel workbook. ${msg(err)}`
      );
    } finally {
      setBusy("");
    }
  }

  const inBook = new Set((existing || []).map(stockKey));
  const toAdd = parsed ? parsed.pieces.filter((p) => !inBook.has(stockKey(p.stockNo))) : [];

  async function runImport() {
    if (!parsed) return;
    setError(""); setDone(null);
    const started = Date.now();
    setBusy("Importing…");
    // Asked again now rather than trusting the preview: somebody may have
    // added a piece since the file was chosen. The server checks again too.
    let pending: ImportPiece[];
    try {
      const have = new Set((await checkBook(parsed.pieces)).map(stockKey));
      pending = parsed.pieces.filter((p) => !have.has(stockKey(p.stockNo)));
    } catch (err) {
      setError(`Nothing was imported. ${msg(err)}`);
      setBusy("");
      return;
    }

    let importId = "";
    let added = 0;
    const skipped: string[] = [];
    const batches = Math.ceil(pending.length / IMPORT_BATCH);
    for (let b = 0; b < batches; b++) {
      const batch = pending.slice(b * IMPORT_BATCH, (b + 1) * IMPORT_BATCH);
      setProgress(`Saving batch ${b + 1} of ${batches}. ${added} pieces saved so far.`);
      try {
        const data = await post<{ importId: string; added: string[]; skipped: string[] }>({
          action: "import", importId: importId || undefined, file: fileName, pieces: batch,
        });
        importId = data.importId;
        added += data.added.length;
        skipped.push(...data.skipped);
      } catch (err) {
        const first = batch[0].stockNo, last = batch[batch.length - 1].stockNo;
        setError(
          `Batch ${b + 1} of ${batches} (${first} to ${last}) was not saved. ${msg(err)}\n` +
          `${added} pieces from earlier batches are saved and stay saved.\n` +
          `Press Import again to carry on. Pieces already saved are skipped.`
        );
        setProgress("");
        setBusy("");
        setExisting(await checkBook(parsed.pieces).catch(() => null));
        void loadImports();
        return;
      }
    }
    setProgress("");
    setBusy("");
    setDone({ added, skipped, seconds: Math.round((Date.now() - started) / 100) / 10 });
    setExisting(await checkBook(parsed.pieces).catch(() => null));
    void loadImports();
  }

  async function undo(s: Summary) {
    if (!window.confirm(
      `Undo the import of ${when(s.at)} by ${s.by}?\n\n` +
      `This removes its ${s.count} pieces from the Stock Book.\n` +
      `Pieces changed since, or on a job card, memo or QC record, are kept.`
    )) return;
    setUndoNote({ id: s.id, removed: 0, kept: [], error: "" });
    setBusy("Undoing the import…");
    let after = "";
    let removed = 0;
    const kept: Kept[] = [];
    try {
      for (;;) {
        const r = await post<{ removed: string[]; kept: Kept[]; next: string | null }>({
          action: "undo", importId: s.id, after,
        });
        removed += r.removed.length;
        kept.push(...r.kept);
        setUndoNote({ id: s.id, removed, kept: [...kept], error: "" });
        if (!r.next) break;
        after = r.next;
      }
    } catch (err) {
      setUndoNote({ id: s.id, removed, kept, error: msg(err) });
    }
    setBusy("");
    void loadImports();
    if (parsed) setExisting(await checkBook(parsed.pieces).catch(() => null));
  }

  const sample = parsed ? samplePieces(parsed.pieces) : [];

  return (
    <div className="si">
      <p className="hint">
        Choose the office&rsquo;s stock workbook (.xlsx). Only its <b>Stock</b> tab is read.
        <br />Nothing is saved until you press Import.
        <br />Prices come from the portal&rsquo;s price list, not from the sheet.
      </p>

      <label className="btn btn-primary si-pick">
        Choose Excel file
        <input
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={!!busy}
          onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }}
        />
      </label>
      {fileName && <div className="si-file">{fileName}</div>}

      {busy && <div className="si-busy">{busy}</div>}
      {progress && <div className="si-busy">{progress}</div>}
      {error && <div className="notice si-error">{error}</div>}

      {done && (
        <div className="si-done">
          <b>{done.added} pieces imported</b> in {done.seconds} seconds.
          {done.skipped.length > 0 && (
            <div>{done.skipped.length} were already in the Stock Book and were left as they are.</div>
          )}
          <div><Link href="/stockbook" className="linkbtn">Open the Stock Book</Link></div>
        </div>
      )}

      {parsed && (
        <div className="si-preview">
          <h2>What the file holds</h2>
          <ul className="si-counts">
            <li><b>{parsed.numbered}</b> rows with a stock number</li>
            <li><b>{parsed.pieces.length}</b> pieces read correctly</li>
            <li><b>{parsed.continuation}</b> extra diamond lines added to the piece above them</li>
            {existing ? (
              <>
                <li><b>{toAdd.length}</b> new pieces to add</li>
                <li><b>{parsed.pieces.length - toAdd.length}</b> already in the Stock Book, skipped</li>
              </>
            ) : (
              <li>Not yet known which pieces are already in the Stock Book.</li>
            )}
            <li><b>{parsed.empty.length}</b> empty rows, not imported</li>
            <li className={parsed.problems.length ? "si-warn" : ""}>
              <b>{parsed.problems.length}</b> rows with a problem, not imported
            </li>
          </ul>

          {existing && toAdd.length > 0 && !done && (
            <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void runImport()}>
              Import {toAdd.length} pieces
            </button>
          )}
          {existing && toAdd.length === 0 && (
            <div className="si-done">Every piece in this file is already in the Stock Book. Nothing to add.</div>
          )}

          {parsed.missingColumns.length > 0 && (
            <p className="hint">
              This file has no {parsed.missingColumns.join(", ")} column{parsed.missingColumns.length > 1 ? "s" : ""}.
              <br />Those fields are left empty on every piece. Everything else is taken in.
            </p>
          )}
          <Notes title="Rows with a problem" notes={parsed.problems} open />
          <Details title={`Already in the Stock Book (${parsed.pieces.length - toAdd.length})`} show={!!existing && parsed.pieces.length > toAdd.length}>
            <div className="si-list">
              {parsed.pieces.filter((p) => inBook.has(stockKey(p.stockNo))).map((p) => p.stockNo).join(", ")}
            </div>
          </Details>
          <Notes title="Empty rows, not imported" notes={parsed.empty} />

          {parsed.lookAlikes.length > 0 && (
            <Details title="Values that differ only in spaces or capitals" show>
              <p className="hint">Imported exactly as written. Tidy the sheet if they should be the same.</p>
              <ul className="si-notes">
                {parsed.lookAlikes.map((l, i) => (
                  <li key={i}>{l.column}: {l.values.map((v) => `“${v}”`).join(" and ")}</li>
                ))}
              </ul>
            </Details>
          )}

          <h2>A few pieces as they were read</h2>
          <p className="hint">Check these against the sheet before importing.</p>
          <div className="si-scroll">
            <table className="si-table">
              <thead>
                <tr>
                  <th>Row</th><th>Stock no.</th><th>Date</th><th>Design number</th><th>Category</th>
                  <th>Gold</th><th>Gross</th><th>Net</th><th>Party</th><th>Diamond lines</th>
                </tr>
              </thead>
              <tbody>
                {sample.map((p) => (
                  <tr key={p.row}>
                    <td>{p.row}</td><td>{p.stockNo}</td><td>{p.date}</td><td>{p.designNo}</td>
                    <td>{p.category}</td><td>{p.goldDetails}</td><td>{p.grossWt}</td><td>{p.netWt}</td>
                    <td>{p.partyName}</td>
                    <td>
                      {p.lines.map((l, i) => (
                        <div key={i} className="si-line">
                          {l.breakupWt} ct, {l.pcs} pcs, {l.shape} {l.sieve}, {l.code}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <h2>Earlier imports</h2>
      {importsError && <div className="notice">The list of imports could not be read. {importsError}</div>}
      {imports && imports.length === 0 && <p className="hint">No imports yet.</p>}
      {imports && imports.length > 0 && (
        <ul className="si-imports">
          {imports.map((s) => (
            <li key={s.id}>
              <div>
                <b>{when(s.at)}</b> by {s.by}
                <br />{s.file || "workbook"}: {s.count} pieces still in the book
              </div>
              {canUndo && (
                <button type="button" className="btn" disabled={!!busy} onClick={() => void undo(s)}>
                  Undo this import
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {undoNote && (
        <div className="si-done">
          <b>{undoNote.removed} pieces removed.</b>
          {undoNote.error && <div className="notice si-error">{undoNote.error}</div>}
          {undoNote.kept.length > 0 && (
            <>
              <div>{undoNote.kept.length} pieces were kept:</div>
              <ul className="si-notes">
                {undoNote.kept.map((k, i) => <li key={i}>{k.stockNo}: {k.why}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// The first two pieces and the first few with more than one diamond line, so
// a multi-line piece can be checked against the sheet.
function samplePieces(pieces: ImportPiece[]): ImportPiece[] {
  const out = pieces.slice(0, 2);
  for (const p of pieces) {
    if (out.length >= 5) break;
    if (p.lines.length > 1 && !out.includes(p)) out.push(p);
  }
  return out;
}

function Details({ title, show, children }: { title: string; show: boolean; children: React.ReactNode }) {
  if (!show) return null;
  return (
    <details className="si-details">
      <summary>{title}</summary>
      {children}
    </details>
  );
}

function Notes({ title, notes, open }: { title: string; notes: RowNote[]; open?: boolean }) {
  if (notes.length === 0) return null;
  return (
    <details className="si-details" open={open}>
      <summary>{title} ({notes.length})</summary>
      <ul className="si-notes">
        {notes.map((n, i) => (
          <li key={i}>Row {n.row}{n.stockNo ? `, ${n.stockNo}` : ""}: {n.why}</li>
        ))}
      </ul>
    </details>
  );
}
