import Link from "next/link";
import { currentSession } from "@/lib/currentUser";
import { canUseModule } from "@/lib/access";
import { isStockBookConfigured } from "@/lib/stockBookStore";
import ImportClient from "./ImportClient";

export const metadata = { title: "Import stock — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// Anyone with the Stock Book may import; only an admin may undo an import. The
// route enforces both, so this page is a courtesy, not the lock.
export default async function StockImportPage() {
  const session = await currentSession();
  const allowed = !!session && (session.role === "admin" || canUseModule(session, "stockbook"));
  const isAdmin = session?.role === "admin";
  return (
    <div className="wrap jg-wrap">
      <div className="page-head">
        <h1>Import stock from Excel</h1>
        <Link href="/stockbook" className="btn">Back to the book</Link>
      </div>
      {!allowed ? (
        <div className="notice">Only someone with the Stock Book can import stock.</div>
      ) : !isStockBookConfigured() ? (
        <div className="notice">Storage is not set up yet, so nothing can be imported.</div>
      ) : (
        <ImportClient canUndo={isAdmin} />
      )}
    </div>
  );
}
