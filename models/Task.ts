// @/models/Task.ts
import { Schema, model, models } from "mongoose";

// Users are referenced by plain `username` string everywhere (same as
// UrgentTask) - the app has no ObjectId-based user model for sessions.
const ChecklistItem = new Schema(
  {
    text: { type: String, required: true, maxlength: 300 },
    done: { type: Boolean, default: false },
    doneBy: String,
    doneAt: Date,
  },
  { _id: true }
);

const TaskSchema = new Schema(
  {
    taskNo: { type: String, unique: true, required: true },
    title: { type: String, required: true, maxlength: 200, trim: true },
    description: { type: String, maxlength: 5000, default: "" },

    category: {
      type: String,
      enum: ["ORDER", "DELIVERY", "BILLING", "PAYMENT_FOLLOWUP", "BID", "GEM_CATALOGUE", "DOCUMENT", "PURCHASE", "ACCOUNTS", "GENERAL"],
      default: "GENERAL",
    },
    priority: { type: String, enum: ["LOW", "NORMAL", "HIGH", "URGENT"], default: "NORMAL" },
    status: { type: String, enum: ["OPEN", "IN_PROGRESS", "PAUSED", "WAITING", "DONE", "CLOSED", "CANCELLED"], default: "OPEN" },

    firm: { type: String, default: "" },

    // Plain ids + display strings, no refs.
    links: {
      sellerOrderId: String,
      gemOrderNo: String,
      bidId: String,
      bidNo: String,
      billId: String,
      billNo: String,
      buyerName: String,
      buyerPhone: String,
      sheetId: String, // GeM Sync requirement sheet
      sheetName: String,
      gemClarId: String, // GeM clarification / rejection check (gem_clar_bids._id)
    },

    assignedBy: { type: String, required: true },
    assignee: { type: String, required: true },
    watchers: { type: [String], default: [] },

    // Optional: a quick "Add a task" line has no due date (it then is not "Planned").
    dueAt: { type: Date, default: null },
    startedAt: Date,
    completedAt: Date,
    closedAt: Date,
    closedBy: String,

    requiresVerification: { type: Boolean, default: true },
    waitingOn: { type: String, enum: ["BUYER", "STAFF", "MATERIAL", "PAYMENT", "OTHER", null], default: null },
    nextFollowUpAt: Date,
    followUpCount: { type: Number, default: 0 },

    checklist: { type: [ChecklistItem], default: [] },

    // Microsoft To Do style. listId = task_lists _id (null = the user's own "Tasks").
    listId: { type: String, default: null },
    starredBy: { type: [String], default: [] }, // usernames who marked it Important
    myDay: { type: [String], default: [] }, // "username|YYYY-MM-DD" (IST) = in that user's My Day

    // Seen + exact work time.
    seenAt: { type: Date, default: null }, // first time the assignee opened / acknowledged the task
    workSessions: {
      type: [new Schema({ start: { type: Date, required: true }, end: Date, pauseReason: String }, { _id: false })],
      default: [],
    },
    totalWorkSeconds: { type: Number, default: 0 }, // sum of closed sessions
    // URGENT: alert the assignee again every N min (work hours) until done.
    urgentRepeatMins: { type: Number, default: 30 },

    // Kept now, used in later phases (no migration later).
    attachments: [{ name: String, r2Key: String, size: Number, mime: String, uploadedBy: String, uploadedAt: Date }],
    recurrence: {
      enabled: { type: Boolean, default: false },
      rule: { type: String, enum: ["DAILY", "WEEKLY", "MONTHLY", "YEARLY", null], default: null },
      weekdays: [Number],
      dayOfMonth: Number,
      parentTaskId: String,
      nextRunAt: Date,
      // Set on tasks generated from a task_templates doc (source "RECURRING").
      templateId: String,
      occurrenceDate: String, // IST "YYYY-MM-DD" the template rule fired for
    },
    extensionRequest: {
      requestedDueAt: Date,
      reason: String,
      status: { type: String, enum: ["PENDING", "APPROVED", "REJECTED", null], default: null },
      requestedAt: Date,
      decidedBy: String,
    },
    escalationLevel: { type: Number, default: 0 },
    lastReminderAt: Date,

    tags: { type: [String], default: [] },
    isDeleted: { type: Boolean, default: false },
    source: {
      type: String,
      enum: ["WEB", "WHATSAPP", "RECURRING", "MIGRATED_TODO", "MIGRATED_URGENT", "AUTO"],
      default: "WEB",
    },
  },
  { timestamps: true, collection: "tasks" }
);

TaskSchema.index({ assignee: 1, status: 1, dueAt: 1 });
TaskSchema.index({ assignedBy: 1, status: 1 });
TaskSchema.index({ status: 1, nextFollowUpAt: 1 });
TaskSchema.index({ isDeleted: 1, dueAt: 1 });
TaskSchema.index({ listId: 1, status: 1 });
TaskSchema.index({ starredBy: 1 });
TaskSchema.index({ myDay: 1 });
// One task per template + assignee + occurrence: makes fixed-task generation idempotent.
TaskSchema.index(
  { "recurrence.templateId": 1, assignee: 1, "recurrence.occurrenceDate": 1 },
  { unique: true, partialFilterExpression: { "recurrence.templateId": { $type: "string" } }, name: "recurring_occurrence_unique" }
);
TaskSchema.index({ "links.sellerOrderId": 1 });
TaskSchema.index({ "links.bidId": 1 });
TaskSchema.index({ "links.billId": 1 });
TaskSchema.index({ title: "text", description: "text", "links.buyerName": "text", "links.gemOrderNo": "text" });

// Dev hot-reload: drop the cached model so schema edits apply without a restart.
if (process.env.NODE_ENV !== "production" && models.Task) delete (models as any).Task;

export default models.Task || model("Task", TaskSchema);
