"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

// The admin's "Delete this job card" button. Shown to admins only; the server
// refuses anyone else as well.
export default function DeleteJobCard({ id, cardNo }: { id: string; cardNo: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function go() {
    if (!window.confirm(
      `Delete job card ${cardNo}?\n\nThis cannot be undone. The number ${cardNo} will not be used again.`
    )) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/jobcards/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [id] }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not delete.");
      router.push("/jobcards");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete.");
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn jc-delete" disabled={busy} onClick={go}>
        {busy ? "Deleting..." : "Delete this job card"}
      </button>
      {error && <p className="save-error">{error}</p>}
    </>
  );
}
