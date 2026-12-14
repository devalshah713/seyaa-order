// The boxes on the order form, checked in one place.
//
// Creating an order and editing one both run through this, so the two can
// never disagree about what an order must have: a box that is compulsory when
// the order is written is compulsory when it is corrected, with the same words
// in the complaint.
//
// The checks run in the order the form asks the questions, and the first one
// that fails is the one reported, exactly as the create route always did.
import "server-only";
import { listPartyNames } from "./memoStore";
import {
  GOLD_DETAILS, isDiaCertification, type DiaCertification,
} from "./memoFormat";
import { joinShapes } from "./pdConfig";

export type OrderFields = {
  productName: string;
  category: string;
  subCategory: string;
  subSubCategory: string;
  goldColor: string;
  pcs: number;
  size: string;
  diaShape: string;
  diamondCts: number;
  sieveSize: string;
  stonePcs: number | undefined;
  diaCertification: DiaCertification;
  instructions: string;
  photoPath: string;
  photoPublicId: string;
};

export type FieldCheck =
  | { ok: true; fields: OrderFields }
  | { ok: false; status: 400 | 503; error: string };

export function str(v: unknown, max = 120): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
export function num(v: unknown): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return isFinite(n) && n > 0 ? n : 0;
}

// An uploaded picture comes back as a URL, and a browser has to be able to
// open it again later, so that is the one thing checked.
function isLink(v: string): boolean {
  return /^https?:\/\/\S+$/i.test(v);
}

const no = (error: string): FieldCheck => ({ ok: false, status: 400, error });

// Every one of these is checked on the server and not only in the page. The
// page can be bypassed; this cannot.
export async function checkOrderFields(src: Record<string, unknown>): Promise<FieldCheck> {
  const productName = str(src.productName);
  if (!productName) return no("Write what is being made, in words.");

  const category = str(src.category, 80);
  if (!category) return no("Choose a category.");

  const goldColor = str(src.goldColor, 40).toUpperCase();
  if (!goldColor) return no("Choose the gold details.");
  if (!GOLD_DETAILS.includes(goldColor)) return no("Choose the gold details from the list.");

  const pcs = Math.round(num(src.pcs));
  if (pcs < 1) return no("Enter the quantity in pieces. It must be a whole number, at least 1.");

  const size = str(src.size, 60);
  if (!size) return no("Enter the size, for example 7 INCH or US7.");

  // One shape or several: a piece set with round and pear is one order, not
  // two. The shapes on the list are ticked; a shape the list does not have is
  // written in by hand, and both are kept on the one line.
  const diaShape = joinShapes(str(src.diaShape, 300));
  if (!diaShape) {
    return no("Tick at least one diamond shape, or write the shape in the box under the list.");
  }

  const diamondCts = num(src.diamondCts);
  if (!diamondCts) return no("Enter the approximate diamond weight in carats.");

  const photoPath = str(src.photoPath, 500);
  if (!photoPath) return no("Add the reference picture.");
  if (!isLink(photoPath)) return no("The reference picture did not upload. Try the picture again.");

  // Certified or not: a design is one or the other, and the factory has to be
  // told which. It changes no figure; see DiaCertification.
  const diaCertification = str(src.diaCertification, 20);
  if (!isDiaCertification(diaCertification)) return no("Choose whether the diamonds are certified.");

  // The category is a controlled list, so a name that is not on it is a typo
  // or a hand-made request either way. A list that cannot be read is said as
  // that, never treated as an empty list.
  let categories: string[];
  try {
    const lists = await listPartyNames(["category"]);
    categories = (lists.category || []).map((e) => e.name);
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: err instanceof Error ? err.message : "Something went wrong.",
    };
  }
  if (!categories.includes(category)) return no("Choose a category from the list.");

  return {
    ok: true,
    fields: {
      productName,
      category,
      subCategory: str(src.subCategory, 80),
      subSubCategory: str(src.subSubCategory, 80),
      goldColor,
      pcs,
      size,
      diaShape,
      diamondCts,
      sieveSize: str(src.sieveSize, 60),
      stonePcs: Math.round(num(src.stonePcs)) || undefined,
      diaCertification,
      instructions: str(src.instructions, 1000),
      photoPath,
      photoPublicId: str(src.photoPublicId, 200),
    },
  };
}
