// The image that gets shared on WhatsApp. Rendered as a page so it can be
// screenshotted server-side and look identical every time, rather than relying
// on someone's phone screenshot.
//
// Sized for a phone: narrow, large type, high contrast. Delivered orders are
// left out so the board stays short enough to read in a group chat.
import { listOrders } from "@/lib/memoStore";
import {
  COMPANY,
  OPEN_STATUSES,
  approvalLine,
  approvalOf,
  ORDERS_PER_IMAGE,
  formatDate,
  imagePartCount,
  orderStatusLabel,
  todayInput,
  type OrderStatus,
} from "@/lib/memoFormat";
import Logo from "@/components/Logo";

export const dynamic = "force-dynamic";
export const metadata = { title: "Order Board — Seyaa Solitaire" };
// The board is a fixed 820px picture meant to be shared whole. On a phone the
// page is laid out 820px wide and shown shrunk to fit the screen, so it can be
// read and screenshotted in one piece instead of scrolling sideways.
export const viewport = { width: 820, initialScale: undefined };

export default async function BoardPage(props: {
  searchParams: Promise<{ part?: string }>;
}) {
  const searchParams = await props.searchParams;
  const all = await listOrders().catch(() => []);
  const everyOpen = all.filter((o) => OPEN_STATUSES.includes(o.status));

  // Split into readable parts. Each image is a self-contained page with its
  // own totals for the orders it shows, plus the overall figure, so a single
  // part still makes sense on its own in a group chat.
  const parts = imagePartCount(everyOpen.length);
  const part = Math.min(Math.max(parseInt(searchParams.part || "1", 10) || 1, 1), parts);
  const open = everyOpen.slice((part - 1) * ORDERS_PER_IMAGE, part * ORDERS_PER_IMAGE);

  const groups: { status: OrderStatus; rows: typeof open }[] = OPEN_STATUSES.map((s) => ({
    status: s,
    rows: open.filter((o) => o.status === s),
  }));

  const totalPcs = open.reduce((n, o) => n + (o.pcs || 0), 0);
  const totalCts = Math.round(open.reduce((n, o) => n + (o.diamondCts || 0), 0) * 100) / 100;
  const allPcs = everyOpen.reduce((n, o) => n + (o.pcs || 0), 0);
  const allCts = Math.round(everyOpen.reduce((n, o) => n + (o.diamondCts || 0), 0) * 100) / 100;

  return (
    <div className="board">
      <div className="board-head">
        <Logo height={46} className="mark" />
        <div>
          <h1>{COMPANY.name}</h1>
          <p>
            Order Status · {formatDate(todayInput())}
            {parts > 1 && <> · <strong>Part {part} of {parts}</strong></>}
          </p>
        </div>
      </div>

      {open.length === 0 ? (
        <p className="board-empty">No open orders.</p>
      ) : (
        groups.map((g) =>
          g.rows.length === 0 ? null : (
            <section key={g.status} className="board-group">
              <h2 className={`bg-${g.status}`}>
                {orderStatusLabel(g.status)}
                <span className="bg-count">{g.rows.length}</span>
              </h2>
              <table>
                <thead>
                  <tr>
                    <th className="bw-no">#</th>
                    <th>Product</th>
                    <th className="bw-mid">Gold</th>
                    <th className="bw-num">Cts</th>
                    <th className="bw-num">Pcs</th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((o) => (
                    <tr key={o.id}>
                      <td className="bw-no">{o.orderNo.split("/").pop()}</td>
                      <td>
                        <strong>{o.productName}</strong>
                        {/* An order still waiting on its manager is on the
                            board, because the factory group should see it
                            coming, but it is marked so nobody starts it. */}
                        {approvalOf(o) === "waiting" && (
                          <span className="b-wait">{approvalLine(o)}</span>
                        )}
                        {approvalOf(o) === "sent_back" && (
                          <span className="b-wait">Sent back, not approved</span>
                        )}
                        {(o.size || o.diaShape) && (
                          <span className="b-cust">
                            {[o.size, o.diaShape].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        {o.customer && <span className="b-cust">{o.customer}</span>}
                        {o.stockNo && <span className="b-stock">remake of {o.stockNo}</span>}
                        {/* Every note, newest first, so the current position
                            reads immediately under the product. */}
                        {(o.comments || [])
                          .slice()
                          .reverse()
                          .map((c) => (
                            <span key={c.id} className="b-note">
                              {c.text}
                              <em>{c.by}</em>
                            </span>
                          ))}
                      </td>
                      <td className="bw-mid">{o.goldColor || "—"}</td>
                      <td className="bw-num">{o.diamondCts ? o.diamondCts.toFixed(2) : "—"}</td>
                      <td className="bw-num">{o.pcs}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )
        )
      )}

      <div className="board-foot">
        {parts > 1 ? (
          <>
            <span>
              {open.length} shown here · <strong>{everyOpen.length} open in total</strong>
            </span>
            <span>
              {totalPcs} pcs · {totalCts.toFixed(2)} cts
              <em> (all {parts} parts: {allPcs} pcs · {allCts.toFixed(2)} cts)</em>
            </span>
          </>
        ) : (
          <>
            <span>{open.length} open order{open.length === 1 ? "" : "s"}</span>
            <span>{totalPcs} pcs · {totalCts.toFixed(2)} cts</span>
          </>
        )}
      </div>
    </div>
  );
}
