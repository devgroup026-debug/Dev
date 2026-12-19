import { denyUnlessPermission } from "@/lib/auth";
import DD_TOOLS_HTML from "@/lib/tools/ddToolsHtml";

export const dynamic = "force-dynamic";

// Bank Tools (DD Form / DD Cancel Form / Cheque) - shown inside an iframe on
// /dashboard/account/bank-tools. It carries firm addresses and account numbers,
// so it is only served to logged-in users with the Account permission.
export async function GET(req: Request) {
  const denied = await denyUnlessPermission(req, "accountStatements");
  if (denied) return denied;
  return new Response(DD_TOOLS_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Frame-Options": "SAMEORIGIN",
    },
  });
}
