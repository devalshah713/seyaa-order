import { notFound } from "next/navigation";
import ReadError from "@/components/ReadError";
import { getDemand } from "@/lib/demandStore";
import DemandForm from "../../new/DemandForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit Diamond Demand — Seyaa Solitaire" };

export default async function EditDemandPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // A record that is not there is a 404; one that could not be read says why.
  let d: Awaited<ReturnType<typeof getDemand>> = null;
  try {
    d = await getDemand(params.id);
  } catch (err) {
    return <ReadError what="demand" error={err} back={{ href: "/demand", label: "← Demands" }} />;
  }
  if (!d) notFound();

  return (
    <DemandForm
      initial={{
        id: d.id, demandNo: d.demandNo, date: d.date,
        issuedTo: d.issuedTo, notes: d.notes, rows: d.rows,
        pdId: d.pdId, pdNo: d.pdNo,
      }}
    />
  );
}
