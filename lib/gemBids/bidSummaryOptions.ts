// Shared between the Bid Summary page (client) and its API route (server) -
// kept out of route.ts itself so importing this list from the client page
// never drags that route's server-only imports (mongodb) into the browser bundle.
export const RESULT_OPTIONS = [
  "Not Open",
  "Technical Evaluation",
  "Financial Evaluation",
  "RA Running",
  "Bid Awarded",
  "Bid Lost",
  "Disqualified",
  "Bid Cancelled",
];

// Bid Summary Result -> DD Ledger tender status (ddentries.tenderStatus).
// Empty result ("—") changes nothing in the DD Ledger.
export const RESULT_TO_TENDER_STATUS: Record<string, "ongoing" | "won" | "lost" | "cancelled" | "disqualified"> = {
  "Not Open": "ongoing",
  "Technical Evaluation": "ongoing",
  "Financial Evaluation": "ongoing",
  "RA Running": "ongoing",
  "Bid Awarded": "won",
  "Bid Lost": "lost",
  Disqualified: "disqualified",
  "Bid Cancelled": "cancelled",
};
