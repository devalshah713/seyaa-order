// The workbook file into the Stock tab's pieces, in the browser.
//
// Only the import page imports this, and it loads the reader when a file is
// chosen, so the library is fetched by that page alone and never reaches the
// server or the Worker. The universal build is used because it is the same
// code the parser test runs under Node, so what was tested is what runs.
import { findStockSheet, parseStockSheet, type ParsedSheet, type Sheet } from "./stockImport";

export async function readStockWorkbook(file: Blob | ArrayBuffer): Promise<ParsedSheet> {
  const { default: readXlsxFile } = await import("read-excel-file/universal");
  const sheets = (await readXlsxFile(file)) as unknown as Sheet[];
  return parseStockSheet(findStockSheet(sheets));
}
