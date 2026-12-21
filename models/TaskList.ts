// @/models/TaskList.ts
// Shared task lists (Microsoft To Do style): "office", "LINK GENERATOR", ...
// Every member sees and can add/complete the list's tasks. Anyone can create a
// list; only its owner or an admin can rename it, change members or delete it.
import { Schema, model, models } from "mongoose";

const TaskListSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    color: { type: String, default: "blue" },
    owner: { type: String, required: true }, // username
    members: { type: [String], default: [] }, // usernames, always includes the owner
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "task_lists" }
);

TaskListSchema.index({ members: 1, isDeleted: 1 });

export default models.TaskList || model("TaskList", TaskListSchema);
