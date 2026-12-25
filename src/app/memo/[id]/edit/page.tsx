import { notFound } from "next/navigation";
import ReadError from "@/components/ReadError";
import { getMemo } from "@/lib/memoStore";
import MemoForm from "../../new/MemoForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit Memo — Seyaa Solitaire" };

export default async function EditMemoPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // A record that is not there is a 404; one that could not be read says why.
  let memo: Awaited<ReturnType<typeof getMemo>> = null;
  try {
    memo = await getMemo(params.id);
  } catch (err) {
    return <ReadError what="memo" error={err} back={{ href: "/memo", label: "← Memo History" }} />;
  }
  if (!memo) notFound();

  return (
    <MemoForm
      initial={{
        id: memo.id,
        memoNo: memo.memoNo,
        kind: memo.kind,
        to: memo.to,
        through: memo.through,
        mobile: memo.mobile,
        date: memo.date,
        purpose: memo.purpose,
        comment: memo.comment,
        items: memo.items,
        goldItems: memo.goldItems,
        againstMemoNo: memo.againstMemoNo,
      }}
    />
  );
}
