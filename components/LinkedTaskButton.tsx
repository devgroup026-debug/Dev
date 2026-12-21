"use client";
import { FiCheckSquare } from "react-icons/fi";
import { NEW_TASK_EVENT, type NewTaskPrefill } from "@/components/GlobalTaskCreate";

/**
 * Small "make a task about this" icon for order / bid / bill rows. Opens the
 * global New Task form with the title, category and links already filled in;
 * the task then shows the order / bid / bill in its drawer.
 */
export default function LinkedTaskButton({ prefill, className = "" }: { prefill: NewTaskPrefill; className?: string }) {
  return (
    <button
      type="button"
      title="Create a task for this"
      onClick={(e) => {
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent<NewTaskPrefill>(NEW_TASK_EVENT, { detail: prefill }));
      }}
      className={`inline-flex items-center justify-center p-1 rounded-md text-slate-400 hover:text-[#ff9933] hover:bg-[#ff9933]/10 cursor-pointer ${className}`}
    >
      <FiCheckSquare size={12} />
    </button>
  );
}
