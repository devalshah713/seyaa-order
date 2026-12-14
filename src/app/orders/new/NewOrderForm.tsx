"use client";
// The one place a new order is written.
//
// Everything a piece needs to be made is asked for here, because an order that
// reaches the factory missing its size or its shape comes back as a phone call
// the next morning. What is deliberately not here: the party, the
// manufacturer, the design number and a delivery date. The owner puts those on
// afterwards, and a seller who is shown them fills them in wrongly.
//
// The same form edits an order (/orders/[id]/edit), so correcting an order
// asks exactly the questions writing one did. Given `edit`, it opens filled in
// with the order and saves to the edit route instead of making a new one.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Picker from "@/components/Picker";
import { DIA_CERTIFICATIONS, GOLD_DETAILS } from "@/lib/memoFormat";
import { DIA_SHAPES, formatShapes, otherShapes, parseShapes } from "@/lib/pdConfig";
import { photoSrc, uploadToCloudinary } from "@/lib/cloudinary";
import { readReply } from "@/lib/readReply";

const BLANK = {
  productName: "",
  category: "",
  subCategory: "",
  subSubCategory: "",
  goldColor: "",
  pcs: "1",
  size: "",
  diaShape: "",
  // A shape the list does not have, written in by hand.
  otherShape: "",
  diamondCts: "",
  diaCertification: "",
  sieveSize: "",
  stonePcs: "",
  stockNo: "",
  photoPath: "",
  photoPublicId: "",
  instructions: "",
};

type Field = keyof typeof BLANK;

export type EditTarget = {
  id: string;
  orderNo: string;
  // When the page was opened on the order, so a save over somebody else's
  // newer change is refused instead of quietly undoing it.
  updatedAt: string;
  // A seller correcting a sent-back order: saving also sends it in again.
  resubmit: boolean;
  sentBackReason: string;
  // The party, offered to an admin only. Undefined hides the box.
  customer?: string;
};

export default function NewOrderForm({
  prefill,
  fromCad,
  edit,
}: {
  // Boxes filled in from an approved CAD request. Everything is still the
  // seller's to check and change before saving.
  prefill?: Partial<typeof BLANK>;
  // The request it came from, sent with the order so the order route can mark
  // the request with the order it became.
  fromCad?: { id: string; no: string };
  // An existing order being corrected.
  edit?: EditTarget;
} = {}) {
  const router = useRouter();
  const [f, setF] = useState(() => {
    const start = { ...BLANK, ...(prefill || {}) };
    // A prefilled line can hold a shape the list does not have; it goes in the
    // written box rather than being lost.
    return {
      ...start,
      diaShape: formatShapes(parseShapes(start.diaShape)),
      otherShape: start.otherShape || otherShapes(start.diaShape).join(", "),
    };
  });
  const [categories, setCategories] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [customer, setCustomer] = useState(edit?.customer ?? "");
  // Moves on with every save, so a second press after a half-finished one is
  // not mistaken for somebody else's change.
  const [seenAt, setSeenAt] = useState(edit?.updatedAt ?? "");
  // Saved, but not sent in again. The page stays so it can say so.
  const [savedOnly, setSavedOnly] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const set = (k: Field, v: string) => setF((s) => ({ ...s, [k]: v }));

  // The category list is the admin's, so it is read rather than written in
  // here. A list that has not arrived yet leaves the box empty and says so.
  useEffect(() => {
    let off = false;
    fetch("/api/parties?kinds=category")
      .then((r) => (r.ok ? r.json() : { lists: {} }))
      .then((d) => {
        if (off) return;
        const rows = (d.lists?.category || []) as { name: string }[];
        setCategories(rows.map((e) => e.name));
      })
      .catch(() => {});
    return () => { off = true; };
  }, []);

  async function pickPhoto(file: File) {
    setError("");
    setUploading(true);
    try {
      // Straight from this browser to Cloudinary, exactly as a PD sheet's
      // photo goes. Shrunk first because a phone photo is several megabytes.
      const small = await compress(file);
      const shot = await uploadToCloudinary(small, file.name);
      setF((cur) => ({ ...cur, photoPath: shot.secure_url, photoPublicId: shot.public_id }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The picture did not upload. Try again.");
    } finally {
      setUploading(false);
    }
  }

  // The complaint names the box, and the page puts the cursor in it. "Please
  // fill in all required fields" sends somebody hunting down a long form.
  function complain(message: string, box: string) {
    setError(message);
    const el = document.getElementById(box) as HTMLElement | null;
    // Focus first, then scroll. On a phone focusing opens the keyboard, and
    // the browser's own scroll to the field lands wherever it likes; doing it
    // in this order the last word is ours, and "center" keeps the box in the
    // half of the screen the keyboard leaves showing.
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // Every shape ticked, read back off the one line of text they are kept in.
  const shapes = parseShapes(f.diaShape);
  const toggleShape = (shape: string) =>
    set(
      "diaShape",
      formatShapes(
        parseShapes(
          shapes.includes(shape)
            ? formatShapes(shapes.filter((s) => s !== shape))
            : formatShapes([...shapes, shape])
        )
      )
    );

  function firstProblem(): [string, string] | null {
    if (!f.productName.trim()) return ["Write what is being made, in words.", "o-made"];
    if (!f.photoPath) {
      return ["Add the reference picture.", "o-picture"];
    }
    if (!f.category) return ["Choose a category.", "o-category"];
    if (!f.goldColor) return ["Choose the gold details.", "o-gold"];
    if (!(Math.round(Number(f.pcs)) >= 1)) {
      return ["Enter the quantity in pieces. It must be a whole number, at least 1.", "o-pcs"];
    }
    if (!f.size.trim()) return ["Enter the size, for example 7 INCH or US7.", "o-size"];
    if (!shapes.length && !otherShapes(f.otherShape).length) {
      return ["Tick at least one diamond shape, or write the shape in the box under the list.", "o-shape"];
    }
    if (!(Number(f.diamondCts) > 0)) {
      return ["Enter the approximate diamond weight in carats.", "o-cts"];
    }
    if (!f.diaCertification) {
      return ["Choose whether the diamonds are certified.", "o-certi"];
    }
    return null;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const problem = firstProblem();
    if (problem) { complain(problem[0], problem[1]); return; }

    setSaving(true);
    if (edit) { await saveEdit(edit); return; }
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...f,
          // The ticks and the written shapes travel as the one line an order
          // keeps them in.
          diaShape: [f.diaShape, f.otherShape].filter((s) => s.trim()).join(", "),
          ...(fromCad ? { fromCadId: fromCad.id } : {}),
        }),
      });
      const data = await readReply(res, "Could not save the order.");
      const order = data.order as { id?: string } | undefined;
      if (!order?.id) {
        throw new Error(
          "The order was saved, but this page could not open it. Find it on the Orders list."
        );
      }
      router.push(`/orders/${order.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the order.");
      setSaving(false);
    }
  }

  // The edit's save. Everything the form holds goes, checked by the same
  // function on the server that checks a new order. Nothing the form does not
  // show is sent, so nothing it does not show can be changed.
  async function saveEdit(target: EditTarget) {
    setSavedOnly(false);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(target.id)}/edit`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...f,
          otherShape: undefined,
          diaShape: [f.diaShape, f.otherShape].filter((s) => s.trim()).join(", "),
          ...(target.customer !== undefined ? { customer } : {}),
          updatedAt: seenAt,
        }),
      });
      const data = await readReply(res, "Could not save the changes.");
      const order = data.order as { updatedAt?: string } | undefined;
      // 207: the changes are in, the sending in is not. Said, and the page
      // stays, so pressing the button again tries the sending in again.
      if (typeof data.error === "string" && data.error) {
        if (order?.updatedAt) setSeenAt(order.updatedAt);
        setSavedOnly(true);
        setError(data.error);
        setSaving(false);
        return;
      }
      router.push(`/orders/${target.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the changes.");
      setSaving(false);
    }
  }

  const photoUrl = photoSrc(f.photoPath);

  return (
    <div className="wrap">
      <div className="page-head">
        <h1>{edit ? `Edit ${edit.orderNo}` : "New Order"}</h1>
        {edit ? (
          <Link href={`/orders/${edit.id}`} className="btn">← Back to the order</Link>
        ) : (
          <Link href="/orders" className="btn">← All orders</Link>
        )}
      </div>

      {edit?.resubmit && (
        <p className="pd-from-order">
          This order was sent back to you.
          {edit.sentBackReason ? <> Reason: <b>{edit.sentBackReason}</b></> : null}
          <br />
          Correct it below. Saving sends it in again, and the approvals start
          again from the beginning.
        </p>
      )}

      {fromCad && (
        <p className="pd-from-order">
          Filled in from CAD request <b>{fromCad.no}</b>, with its approved CAD as
          the picture.
          <br />
          Check every box and fill in what is missing. When you save, {fromCad.no}{" "}
          is marked with this order.
        </p>
      )}

      <form className="ord-form" onSubmit={save}>
        <fieldset className="group">
          <legend>What is being made</legend>
          <label className="field" htmlFor="o-made">
            <span>In words <em className="need">must be filled</em></span>
            <input
              id="o-made"
              value={f.productName}
              onChange={(e) => set("productName", e.target.value)}
              placeholder="50PTS EACH OVAL BEZEL TENNIS BRACELET"
              // Not when editing: on a phone it opens the keyboard over the
              // order the person came to read.
              autoFocus={!edit}
            />
          </label>
          <p className="group-hint">
            Write it the way you would say it to the factory.
          </p>
        </fieldset>

        <fieldset className="group">
          <legend>Reference picture</legend>
          <p className="group-hint">
            Every order needs one. It cannot be saved without it.
          </p>
          {f.photoPath ? (
            <div className="photo-prev ord-prev">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photoUrl} alt="Reference" />
              <div className="prev-side">
                {/* On a phone the picture is the step most likely to go wrong,
                    so it says out loud that it worked rather than leaving a
                    thumbnail to be squinted at. */}
                <p className="pic-done">Picture added.</p>
                <div className="prev-btns">
                  <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                    Replace
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setF((cur) => ({ ...cur, photoPath: "", photoPublicId: "" }))}
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              id="o-picture"
              className={`photo-drop ord-drop${uploading ? " is-busy" : ""}`}
              role="button"
              // Reachable by the complaint, which puts the cursor in whatever
              // box is empty — on a plain div focus() has nothing to hold.
              tabIndex={0}
              aria-busy={uploading}
              onClick={() => { if (!uploading) fileRef.current?.click(); }}
              onKeyDown={(e) => {
                if (!uploading && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  fileRef.current?.click();
                }
              }}
            >
              {uploading ? "Uploading the picture…" : "Take a photo, or choose one from the phone"}
            </div>
          )}
          <input
            ref={fileRef} type="file" accept="image/*" hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void pickPhoto(file);
              e.target.value = "";
            }}
          />
        </fieldset>

        <fieldset className="group">
          <legend>Product</legend>
          <label className="field" htmlFor="o-category">
            <span>Category <em className="need">must be filled</em></span>
            <Picker
              id="o-category"
              value={f.category}
              onChange={(v) => set("category", v)}
              options={categories}
              prompt="Choose a category…"
            />
          </label>
          {categories.length === 0 && (
            <p className="dia-note">
              Nothing on the category list yet — an admin adds them under Lists.
            </p>
          )}
          <div className="two">
            <label className="field" htmlFor="o-sub">
              <span>Sub-category <em>(optional)</em></span>
              <input
                id="o-sub"
                value={f.subCategory}
                onChange={(e) => set("subCategory", e.target.value)}
                placeholder="Type anything"
              />
            </label>
            <label className="field" htmlFor="o-subsub">
              <span>Sub-sub-category <em>(optional)</em></span>
              <input
                id="o-subsub"
                value={f.subSubCategory}
                onChange={(e) => set("subSubCategory", e.target.value)}
                placeholder="Type anything"
              />
            </label>
          </div>
          <p className="group-hint">
            These two boxes are free. Write whatever the customer said.
          </p>
        </fieldset>

        <fieldset className="group">
          <legend>Gold and size</legend>
          <label className="field" htmlFor="o-gold">
            <span>Gold details <em className="need">must be filled</em></span>
            <Picker
              id="o-gold"
              value={f.goldColor}
              onChange={(v) => set("goldColor", v)}
              options={GOLD_DETAILS}
              prompt="Choose the gold…"
            />
          </label>
          <div className="two">
            <label className="field" htmlFor="o-pcs">
              <span>Quantity in pieces <em className="need">must be filled</em></span>
              <input
                id="o-pcs"
                value={f.pcs}
                inputMode="numeric"
                onChange={(e) => set("pcs", e.target.value)}
                placeholder="1"
              />
            </label>
            <label className="field" htmlFor="o-size">
              <span>Size <em className="need">must be filled</em></span>
              <input
                id="o-size"
                value={f.size}
                onChange={(e) => set("size", e.target.value)}
                placeholder="7 INCH or US7"
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="group">
          <legend>Diamonds</legend>
          <div className="two">
            {/* Focusable so the complaint can put the cursor on the ticks; not
                in the tab order, because the ticks themselves are. */}
            <div className="field" id="o-shape" tabIndex={-1}>
              <span>Diamond shape <em className="need">must be filled</em> <em>(tick every shape the design uses)</em></span>
              <div className="shape-grid">
                {DIA_SHAPES.map((shape) => (
                  <label key={shape} className="shape-opt">
                    <input
                      type="checkbox"
                      checked={shapes.includes(shape)}
                      onChange={() => toggleShape(shape)}
                    />
                    <span>{shape}</span>
                  </label>
                ))}
              </div>
              <label className="field shape-other" htmlFor="o-shape-other">
                <span>Shape not in the list <em>(write it here; put a comma between two)</em></span>
                <input
                  id="o-shape-other"
                  value={f.otherShape}
                  maxLength={200}
                  placeholder="For example Long Cushion, Half Moon"
                  onChange={(e) => set("otherShape", e.target.value)}
                />
              </label>
            </div>
            <label className="field" htmlFor="o-cts">
              <span>Approximate diamond weight (cts) <em className="need">must be filled</em></span>
              <input
                id="o-cts"
                value={f.diamondCts}
                inputMode="decimal"
                onChange={(e) => set("diamondCts", e.target.value)}
                placeholder="3.01"
              />
            </label>
          </div>
          <label className="field" htmlFor="o-certi">
            <span>Certified or not <em className="need">must be filled</em></span>
            <select
              id="o-certi"
              value={f.diaCertification}
              onChange={(e) => set("diaCertification", e.target.value)}
            >
              <option value="">Choose…</option>
              {DIA_CERTIFICATIONS.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </label>
          <p className="group-hint">
            A design is either certified or it is not, and the factory has to be
            told which.
            <br />
            It does not change the price.
          </p>
          <div className="two">
            <label className="field" htmlFor="o-sieve">
              <span>Sieve or size <em>(optional)</em></span>
              <input
                id="o-sieve"
                value={f.sieveSize}
                onChange={(e) => set("sieveSize", e.target.value)}
                placeholder="+1.30-1.40"
              />
            </label>
            <label className="field" htmlFor="o-stones">
              <span>Approximate stone pieces <em>(optional)</em></span>
              <input
                id="o-stones"
                value={f.stonePcs}
                inputMode="numeric"
                onChange={(e) => set("stonePcs", e.target.value)}
                placeholder="56"
              />
            </label>
          </div>
        </fieldset>

        <fieldset className="group">
          <legend>Anything else</legend>
          <label className="field" htmlFor="o-stock">
            <span>Stock number <em>(only if an existing piece is being remade)</em></span>
            <input
              id="o-stock"
              value={f.stockNo}
              onChange={(e) => set("stockNo", e.target.value)}
              placeholder="optional"
            />
          </label>
          {edit?.customer !== undefined && (
            <label className="field" htmlFor="o-party">
              <span>Party <em>(optional; only an admin sees this box)</em></span>
              <input
                id="o-party"
                value={customer}
                onChange={(e) => setCustomer(e.target.value)}
                placeholder="optional"
              />
            </label>
          )}
          <label className="field" htmlFor="o-notes">
            <span>Special instructions <em>(optional)</em></span>
            <textarea
              id="o-notes"
              value={f.instructions}
              onChange={(e) => set("instructions", e.target.value)}
              placeholder="Make it light weight. Bezel setting only."
            />
          </label>
        </fieldset>

        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={saving || uploading}>
            {saving
              ? "Saving…"
              : !edit
              ? "Save order"
              : edit.resubmit
              ? savedOnly ? "Send in again" : "Save and send in again"
              : "Save changes"}
          </button>
        </div>
        {error && <p className="save-error">{error}</p>}
        {savedOnly && edit && (
          <p className="hint">
            <Link href={`/orders/${edit.id}`}>Open the order</Link>
          </p>
        )}
        {edit ? (
          <p className="hint">
            The change is written in the order&rsquo;s notes with your username.
            <br />
            The status, the manufacturer and the design number are changed on
            the order&rsquo;s own page, not here.
          </p>
        ) : (
          <p className="hint">
            The order number, the time and your username are added by the portal.
            <br />
            The party, the manufacturer and the design number are put on afterwards.
          </p>
        )}
      </form>
    </div>
  );
}

// Shrink large camera photos in the browser so uploads stay small and fast.
async function compress(file: File): Promise<Blob> {
  if (file.size < 400_000) return file;
  const img = document.createElement("img");
  const url = URL.createObjectURL(file);
  try {
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const max = 1200;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    return blob || file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}
