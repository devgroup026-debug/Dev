import { denyUnlessPermission } from "@/lib/auth";
import { BANK_TOOLS, type BankTool } from "@/lib/tools/ddToolsHtml";

export const dynamic = "force-dynamic";

// Bank Tools pages - ?t=dd (DD Form) | cancel (DD Cancel Form) | cheque. Shown inside an
// iframe on /dashboard/account/bank-tools. They carry firm addresses and account numbers,
// so they are only served to logged-in users with the Account permission.
export async function GET(req: Request) {
  const denied = await denyUnlessPermission(req, "accountStatements");
  if (denied) return denied;
  const t = new URL(req.url).searchParams.get("t") as BankTool | null;
  const html = BANK_TOOLS[t && t in BANK_TOOLS ? t : "dd"];
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Frame-Options": "SAMEORIGIN",
    },
  });
}
