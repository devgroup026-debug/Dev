import { getActor } from "@/lib/tasks/permissions";
import { respond } from "@/lib/tasks/http";
import { taskCounts } from "@/lib/tasks/taskService";

// GET /api/tasks/counts - open-task counts for My Day / Important / Planned / All / Assigned to me / Tasks
export async function GET(req: Request) {
  return respond(async () => taskCounts(await getActor(req)));
}
