import mongoose from "mongoose";
import Task from "@/models/Task";
import TaskList from "@/models/TaskList";
import { TaskActor, TaskError, usersCollection } from "./permissions";
import { ACTIVE_STATUSES, TaskListDTO } from "./types";

// Shared task lists (Microsoft To Do style). Anyone may create one; the owner
// or an admin renames it, changes members or deletes it. Members see and work
// on every task in the list (see permissions.ts visibilityFilter / canWorkOn).

export const LIST_COLORS = ["blue", "indigo", "violet", "rose", "orange", "emerald", "teal", "slate"] as const;

const str = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const canManage = (actor: TaskActor, list: any) => actor.role === "admin" || list.owner === actor.username;

async function knownUsers(names: string[]): Promise<string[]> {
  const unique = [...new Set(names.map((n) => str(n, 100)).filter(Boolean))];
  if (!unique.length) return [];
  const found = await usersCollection().find({ username: { $in: unique } }, { projection: { username: 1 } }).toArray();
  const set = new Set<string>(found.map((u: any) => u.username));
  for (const n of unique) if (["chintan", "hitesh"].includes(n.toLowerCase())) set.add(n);
  const missing = unique.find((n) => !set.has(n));
  if (missing) throw new TaskError(400, `User "${missing}" not found`);
  return unique;
}

function toDTO(actor: TaskActor, l: any, openCount: number): TaskListDTO {
  return {
    _id: String(l._id),
    name: l.name,
    color: l.color || "blue",
    owner: l.owner,
    members: l.members || [],
    openCount,
    canManage: canManage(actor, l),
  };
}

async function loadList(actor: TaskActor, id: string) {
  if (!mongoose.isValidObjectId(id)) throw new TaskError(404, "List not found");
  const l: any = await TaskList.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
  if (!l) throw new TaskError(404, "List not found");
  return l;
}

/** GET /api/task-lists - my lists (admin: all lists), with open-task counts. */
export async function listLists(actor: TaskActor): Promise<TaskListDTO[]> {
  const filter = actor.role === "admin" ? { isDeleted: { $ne: true } } : { members: actor.username, isDeleted: { $ne: true } };
  const lists: any[] = await TaskList.find(filter).sort({ createdAt: 1 }).lean();
  if (!lists.length) return [];
  const counts = await Task.aggregate([
    { $match: { listId: { $in: lists.map((l) => String(l._id)) }, isDeleted: { $ne: true }, status: { $in: ACTIVE_STATUSES } } },
    { $group: { _id: "$listId", n: { $sum: 1 } } },
  ]);
  const open = new Map<string, number>(counts.map((c: any) => [c._id, c.n]));
  return lists.map((l) => toDTO(actor, l, open.get(String(l._id)) || 0));
}

/** POST /api/task-lists { name, color?, members? } - anyone. */
export async function createList(actor: TaskActor, body: any) {
  const name = str(body?.name, 60);
  if (!name) throw new TaskError(400, "List name is required");
  const color = LIST_COLORS.includes(body?.color) ? body.color : "blue";
  const members = await knownUsers([actor.username, ...(Array.isArray(body?.members) ? body.members : [])]);
  const l = await TaskList.create({ name, color, owner: actor.username, members });
  return { list: toDTO(actor, l.toObject(), 0) };
}

/** PATCH /api/task-lists/[id] { name?, color?, members? } - owner or admin. A member may leave: { leave: true }. */
export async function updateList(actor: TaskActor, id: string, body: any) {
  const l = await loadList(actor, id);
  if (body?.leave === true) {
    if (l.owner === actor.username) throw new TaskError(400, "The owner cannot leave the list (delete it instead)");
    await TaskList.updateOne({ _id: l._id }, { $pull: { members: actor.username } });
    return { success: true };
  }
  if (!canManage(actor, l)) throw new TaskError(403, "Only the list owner or an admin can change this list");

  const set: Record<string, any> = {};
  if (body?.name !== undefined) {
    const name = str(body.name, 60);
    if (!name) throw new TaskError(400, "List name cannot be empty");
    set.name = name;
  }
  if (body?.color !== undefined) {
    if (!LIST_COLORS.includes(body.color)) throw new TaskError(400, "Invalid color");
    set.color = body.color;
  }
  if (body?.members !== undefined) {
    if (!Array.isArray(body.members)) throw new TaskError(400, "Members must be a list");
    set.members = await knownUsers([l.owner, ...body.members]);
  }
  if (!Object.keys(set).length) throw new TaskError(400, "Nothing to change");
  const updated: any = await TaskList.findByIdAndUpdate(l._id, { $set: set }, { new: true }).lean();
  const open = await Task.countDocuments({ listId: String(l._id), isDeleted: { $ne: true }, status: { $in: ACTIVE_STATUSES } });
  return { list: toDTO(actor, updated, open) };
}

/** DELETE /api/task-lists/[id] - owner or admin. Its tasks are kept and move back to "Tasks". */
export async function deleteList(actor: TaskActor, id: string) {
  const l = await loadList(actor, id);
  if (!canManage(actor, l)) throw new TaskError(403, "Only the list owner or an admin can delete this list");
  await TaskList.updateOne({ _id: l._id }, { $set: { isDeleted: true } });
  const moved = await Task.updateMany({ listId: String(l._id) }, { $set: { listId: null } }, { timestamps: false });
  return { success: true, movedTasks: moved.modifiedCount };
}
