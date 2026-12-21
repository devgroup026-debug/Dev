import { getActor } from "@/lib/tasks/permissions";
import { readBody, respond } from "@/lib/tasks/http";
import { deleteList, updateList } from "@/lib/tasks/listService";

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/task-lists/[id] { name?, color?, members? } (owner/admin) or { leave: true } (member)
export async function PATCH(req: Request, { params }: Ctx) {
  return respond(async () => {
    const actor = await getActor(req);
    const { id } = await params;
    return updateList(actor, id, await readBody(req));
  });
}

// DELETE /api/task-lists/[id] - owner/admin; tasks stay and move back to "Tasks"
export async function DELETE(req: Request, { params }: Ctx) {
  return respond(async () => {
    const actor = await getActor(req);
    const { id } = await params;
    return deleteList(actor, id);
  });
}
