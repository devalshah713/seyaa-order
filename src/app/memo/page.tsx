import Link from "next/link";
import { listMemoHistoryPage, isStorageConfigured } from "@/lib/memoStore";
import { memoHistoryFilters, type MemoHistoryPage } from "@/lib/memoFormat";
import HistoryTable from "./HistoryTable";

export const metadata = { title: "Memo History — Seyaa Solitaire" };
export const dynamic = "force-dynamic";

// The filters live in the address bar, as on the Stock Book: the narrowing is
// done by the database, so the server has to know what is being asked for, and
// a refresh or the back button keeps what somebody had set.
export default async function HistoryPage(props: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  // Read first and always: it is what keeps this page rendered per request.
  const filters = memoHistoryFilters(await props.searchParams);
  if (!isStorageConfigured()) {
    return (
      <div className="wrap">
        <div className="page-head"><h1>Memo History</h1></div>
        <div className="notice">
          Memo storage isn&rsquo;t configured yet. Set the four{" "}
          <code>R2_*</code> environment variables and redeploy, then saved memos
          will appear here.
        </div>
      </div>
    );
  }

  // A store that cannot be read shows the error and never an empty history.
  let page: MemoHistoryPage | null = null;
  let error = "";
  try {
    page = await listMemoHistoryPage(filters);
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not load memos.";
  }

  return (
    <div className="wrap">
      <div className="page-head">
        <h1>Memo History</h1>
        <Link href="/memo/new/gold" className="btn">+ Gold Memo</Link>
        <Link href="/memo/new" className="btn btn-primary">+ New Memo</Link>
      </div>
      {error || !page ? (
        <div className="notice">{error || "Could not load memos."}</div>
      ) : page.counts.all === 0 ? (
        <div className="empty-state">
          <p>No memos yet. Generate the first one to start keeping track.</p>
          <Link href="/memo/new" className="btn btn-primary">Create a Memo</Link>
        </div>
      ) : (
        <HistoryTable page={page} filters={filters} />
      )}
    </div>
  );
}
