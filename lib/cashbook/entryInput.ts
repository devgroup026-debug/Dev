// Validate + normalise the body of a create/edit NORMAL entry request.
// Two shapes: money moved through an account, or a staff member spending from their own advance.
import CashAccount from "@/models/CashAccount";
import CashCategory from "@/models/CashCategory";
import { CbActor, CbError, isDateStr, toPaise, todayIST } from "./server";

export async function parseEntryInput(b: any, actor: CbActor) {
  if (!["IN", "OUT"].includes(b.direction)) throw new CbError(400, "Choose Cash In or Cash Out");
  const amountPaise = toPaise(b.amount);

  const date = b.date ? b.date : todayIST();
  if (!isDateStr(date)) throw new CbError(400, "Invalid date");
  if (date > todayIST()) throw new CbError(400, "A future date is not allowed");

  const fromAdvance = b.paidFrom === "STAFF_ADVANCE";
  let mode: "CASH" | "BANK" | "UPI" = b.mode;
  let account: any = null;
  let staff = "";

  if (fromAdvance) {
    // Staff spends from the advance they hold: only an expense, never touches the main accounts.
    if (b.direction !== "OUT") throw new CbError(400, "Only Cash Out (expense) can be paid from advance");
    mode = "CASH";
    staff = actor.has("cashbookAdvance") && typeof b.staff === "string" && b.staff.trim() ? b.staff.trim() : actor.username;
  } else {
    if (!["CASH", "BANK", "UPI"].includes(mode)) throw new CbError(400, "Choose a payment mode");
    account = await CashAccount.findById(b.accountId);
    if (!account || !account.active) throw new CbError(400, "Choose an account");
    const wantType = mode === "CASH" ? "CASH" : "BANK";
    if (account.type !== wantType)
      throw new CbError(400, mode === "CASH" ? "Choose a Cash account for Cash" : "Choose a Bank account for Bank/UPI");
  }

  const cat: any = await CashCategory.findById(b.categoryId);
  if (!cat || !cat.active) throw new CbError(400, "Choose a category");
  if (cat.direction !== "BOTH" && cat.direction !== b.direction) throw new CbError(400, "This category is not for this direction");
  if (cat.system) throw new CbError(400, "This category is used only from the Cash payment received screen");

  const particulars = String(b.particulars || "").trim();
  if (!particulars) throw new CbError(400, "Enter particulars");

  return {
    date,
    direction: b.direction as "IN" | "OUT",
    amountPaise,
    mode,
    account: account ? account._id : null,
    paidFrom: (fromAdvance ? "STAFF_ADVANCE" : "ACCOUNT") as "STAFF_ADVANCE" | "ACCOUNT",
    staff,
    categoryId: cat._id,
    categoryName: cat.name,
    particulars,
    remark: String(b.remark || "").trim(),
    attachmentKey: typeof b.attachmentKey === "string" && b.attachmentKey.startsWith("cashbook-bills/") ? b.attachmentKey : "",
  };
}
