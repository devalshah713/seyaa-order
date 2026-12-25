import Link from "next/link";

// What a record's page shows when the record could not be read, as opposed to
// not being there. The two used to look the same: every failure to read came
// out as "404, this page could not be found", which sent people looking for a
// sheet that had been saved perfectly well. A store that cannot be reached is
// a different answer from "there is no such record", and it says so, with the
// reason, so it can be reported and fixed.
export default function ReadError({
  what,
  error,
  back,
}: {
  what: string;
  error: unknown;
  back: { href: string; label: string };
}) {
  const reason = error instanceof Error ? error.message : String(error);
  return (
    <div className="wrap">
      <div className="page-head">
        <Link href={back.href} className="btn">{back.label}</Link>
      </div>
      <div className="notice">
        <p><b>This {what} could not be read just now.</b></p>
        <p>It may well be saved. Nothing has been changed or lost.</p>
        <p>Reload the page in a minute. If it still shows this, send a screenshot of this message.</p>
        <p className="hint">Reason: {reason}</p>
      </div>
    </div>
  );
}
