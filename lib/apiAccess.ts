// Server-side access rules for /api, checked by proxy.ts on every request.
// Pure functions only (no database), so proxy.ts can import this file.
//
// Most APIs are shared by many pages (items, orders, firms...) and only need
// a valid login. The rules below are for the sensitive ones: a user needs ANY
// of the listed permission keys (Settings > User Access), or be a boss.

export const OWNERS = ["chintan", "hitesh"];

export function isBossUser(username: string, permissions: Record<string, unknown> | undefined | null): boolean {
  return permissions?.boss === true || OWNERS.includes(String(username || "").trim().toLowerCase());
}

type Rule = { prefix: string; anyOf: string[]; methods?: string[]; except?: string[] };

// First matching rule wins. "boss" means boss only.
const RULES: Rule[] = [
  { prefix: "/api/admin", anyOf: ["boss"] },
  { prefix: "/api/backup", anyOf: ["backup"], except: ["/api/backup/auto"] },
  { prefix: "/api/employee-ledger", anyOf: ["boss"] },
  { prefix: "/api/employees", anyOf: ["boss"], methods: ["POST", "PUT", "PATCH", "DELETE"] },
  { prefix: "/api/account-statements", anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/account-ledger", anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/account", anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/reconciliation", anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/firm-bank-accounts", anyOf: ["accountStatements"] },
  { prefix: "/api/dd-entries", anyOf: ["accountStatements", "dashboardSummary"] },
  { prefix: "/api/dashboard-summary", anyOf: ["dashboardSummary"] },
  { prefix: "/api/team-performance", anyOf: ["dashboardSummary"] },
  { prefix: "/api/ext-tokens", anyOf: ["boss"] },
];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + "/");

/** Permission keys needed for this call (any one is enough), or null when a login is enough. */
export function requiredPermissions(path: string, method: string): string[] | null {
  for (const r of RULES) {
    if (!under(path, r.prefix)) continue;
    if (r.except?.some((e) => under(path, e))) return null;
    if (r.methods && !r.methods.includes(method.toUpperCase())) return null;
    return r.anyOf;
  }
  return null;
}

export function hasAnyPermission(username: string, permissions: Record<string, unknown> | null | undefined, anyOf: string[]): boolean {
  if (isBossUser(username, permissions)) return true;
  if (anyOf.includes("boss")) return false;
  return anyOf.some((k) => permissions?.[k] === true);
}

// APIs a Chrome extension may call with its own secret token (x-oms-token)
// instead of the login cookie. Everything else still needs the cookie.
const EXTENSION_PREFIXES = [
  "/api/gem-bids",
  "/api/gem-sync",
  "/api/gem-order-intake",
  "/api/gem-orders",
  "/api/gem-results",
  "/api/gem-credentials",
  "/api/gem-captcha-ocr",
  "/api/companies",
  "/api/bills",
];

export const EXT_TOKEN_HEADER = "x-oms-token";

export const isExtensionPath = (path: string) => EXTENSION_PREFIXES.some((p) => under(path, p));
