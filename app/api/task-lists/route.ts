import { getActor } from "@/lib/tasks/permissions";
import { readBody, respond } from "@/lib/tasks/http";
import { createList, listLists } from "@/lib/tasks/listService";

// GET /api/task-lists - shared lists I am a member of (admin: all), with open counts
export async function GET(req: Request) {
  return respond(async () => listLists(await getActor(req)));
}

// POST /api/task-lists { name, color?, members? } - anyone can create a list
export async function POST(req: Request) {
  return respond(async () => {
    const actor = await getActor(req);
    return createList(actor, await readBody(req));
  }, 201);
}
