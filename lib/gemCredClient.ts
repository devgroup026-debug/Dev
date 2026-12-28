// Browser helper: one saved GeM login with its password, read only when it is
// needed (the list API /api/gem-credentials never returns passwords).
export type RevealedGemCred = { firmCode: string; gemUserId: string; gemPassword: string; gemMailId: string };

export async function revealGemCred(firmCode: string): Promise<RevealedGemCred> {
  const res = await fetch("/api/gem-credentials/reveal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ firmCode }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Could not read the GeM login");
  return data;
}
