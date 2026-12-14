import Link from "next/link";
import { requireAdmin } from "@/lib/currentUser";
import { isStockBookConfigured } from "@/lib/stockBookStore";
import ImportClient from "./ImportClient";

export const metadata = { title: "Import stock — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// Only an admin may import: one import adds thousands of entries at once. The
// route refuses everyone else too, so this page is a courtesy, not the lock.
export default async function StockImportPage() {
  const admin = await requireAdmin();
  return (
    <div className="wrap jg-wrap">
      <div className="page-head">
        <h1>Import stock from Excel</h1>
        <Link href="/stockbook" className="btn">Back to the book</Link>
      </div>
      {!admin ? (
        <div className="notice">Only an admin can import stock.</div>
      ) : !isStockBookConfigured() ? (
        <div className="notice">Storage is not set up yet, so nothing can be imported.</div>
      ) : (
        <ImportClient />
      )}
    </div>
  );
}
