// Server-side access rules for /api, checked by proxy.ts on every request.
// Pure functions only (no database), so proxy.ts can import this file.
//
// Most APIs are shared by many pages (items, orders, firms...) and only need a
// valid login. The rules below are for the sensitive ones: the user needs ANY
// of the listed permission keys (Settings > User Access), or must be a boss.
// Keep them in step with the <BlockGuard permission=...> of the pages that call
// the API.

const OWNERS = ["chintan", "hitesh"];

export function isBossUser(username: unknown, permissions: Record<string, unknown> | null | undefined): boolean {
  return permissions?.boss === true || OWNERS.includes(String(username || "").trim().toLowerCase());
}

type Rule = { prefix: string; anyOf: string[]; methods?: string[] };

const READ = ["GET", "HEAD"];

// First matching rule wins (prefix + method). An empty anyOf means boss only.
const RULES: Rule[] = [
  { prefix: "/api/admin", anyOf: [] },
  { prefix: "/api/employee-ledger", anyOf: [] },
  { prefix: "/api/employees", anyOf: [] },
  { prefix: "/api/attendance", anyOf: [] },
  { prefix: "/api/account-statements", methods: READ, anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/account-statements", anyOf: ["accountStatements"] },
  { prefix: "/api/account-ledger", anyOf: ["accountStatements"] },
  { prefix: "/api/account", anyOf: ["accountStatements"] },
  { prefix: "/api/reconciliation", anyOf: ["accountStatements", "bankReconciliation"] },
  { prefix: "/api/firm-bank-accounts", anyOf: ["accountStatements"] },
  { prefix: "/api/dd-entries", methods: READ, anyOf: ["accountStatements", "dashboardSummary"] },
  { prefix: "/api/dd-entries", anyOf: ["accountStatements"] },
  { prefix: "/api/dashboard-summary", anyOf: ["dashboardSummary"] },
  { prefix: "/api/team-performance", anyOf: ["dashboardSummary"] },
  { prefix: "/api/document-vault", anyOf: ["gemBids"] },
  { prefix: "/api/gem-bids/dd-badges", anyOf: ["gemBids", "accountStatements"] },
  // The firm list is read by many pages; only saving a firm is restricted.
  { prefix: "/api/companies", methods: ["POST", "PUT", "PATCH", "DELETE"], anyOf: ["addMyCompanies"] },
];

/** The path as the router will see it, so an encoded path cannot skip a rule. Null when it is malformed. */
function plainPath(path: string): string | null {
  try {
    return decodeURIComponent(path).replace(/\/{2,}/g, "/").toLowerCase();
  } catch {
    return null;
  }
}

/** May this user call this API? True when no rule covers it (a login is enough). */
export function mayCall(
  path: string,
  method: string,
  user: { username: string; permissions: Record<string, unknown> },
): boolean {
  if (isBossUser(user.username, user.permissions)) return true;
  const p = plainPath(path);
  if (p === null) return false;
  const rule = RULES.find(
    (r) => (p === r.prefix || p.startsWith(r.prefix + "/")) && (!r.methods || r.methods.includes(method.toUpperCase())),
  );
  return !rule || rule.anyOf.some((k) => user.permissions[k] === true);
}
