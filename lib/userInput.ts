export type UserInput = {
  username?: string;
  password?: string;
  managerUsername?: string;
  permissions?: Record<string, boolean>;
};

/** Keeps only the fields a user form may set, with the right types. */
export function cleanUserInput(body: any, creating: boolean): { error?: string; data?: UserInput } {
  const data: UserInput = {};
  if (creating || body?.username !== undefined) {
    if (typeof body?.username !== "string" || !body.username.trim()) return { error: "Username is required" };
    data.username = body.username.trim();
  }
  // On edit a blank password means "keep the current one".
  if (creating || body?.password) {
    if (typeof body?.password !== "string" || body.password.length < 8) {
      return { error: "Password kam se kam 8 akshar ka hona chahiye" };
    }
    data.password = body.password;
  }
  if (typeof body?.managerUsername === "string") data.managerUsername = body.managerUsername.trim();
  if (body?.permissions && typeof body.permissions === "object") {
    data.permissions = Object.fromEntries(
      Object.entries(body.permissions).filter(([k]) => /^\w+$/.test(k)).map(([k, v]) => [k, v === true]),
    );
  }
  return { data };
}
