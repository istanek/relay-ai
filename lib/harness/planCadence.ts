/** A checkpoint asks the owner to report progress. It never turns tool counts into checked boxes. */
export function planCadence(initial: readonly { status: string }[]) {
  let hasPlan = initial.length > 0;
  const statuses = (steps: readonly { status: string }[]) => steps.map(step => step.status).join(",");
  let last = statuses(initial);
  let interval = 5;
  let open = initial.some(item => item.status !== "completed");
  let rounds = 0;
  let prompted = false;
  return {
    observe(batch: readonly { name: string; done: boolean; requirements?: number; steps?: readonly { status: string }[] }[]) {
      const plan = batch.filter(item => item.name === "update_plan" && item.done && item.steps).at(-1);
      if (plan?.steps) {
        // Long builds may span several checkpoints on one step. Avoid repeated forced updates with no change.
        const next = statuses(plan.steps);
        interval = hasPlan && next === last ? 10 : 5;
        last = next;
        hasPlan = true;
        open = plan.steps.some(item => item.status !== "completed");
        rounds = 0;
        prompted = false;
        return false;
      }
      // A complex contract may arrive without any plan. Invite the owner to supply one, never derive status from requirements.
      if (!hasPlan && batch.some(item => item.done && item.name === "set_task_contract" && (item.requirements ?? 0) >= 3)) {
        open = true;
        rounds = 0;
        prompted = true;
        return true;
      }
      if (!open || !batch.some(item => item.done && item.name !== "update_plan")) return false;
      rounds++;
      // A parallel batch is one opportunity to report, even when it contains many reads.
      if (rounds < interval && !(rounds >= 2 && batch.some(item => item.name === "verify_task"))) return false;
      rounds = 0;
      prompted = true;
      return true;
    },
    consume() {
      const due = prompted;
      prompted = false;
      return due;
    },
  };
}

export const planReminder = "Progress checkpoint. Use update_plan now. If missing, create a short plan from the requirements. "
  + "Mark finished steps completed as soon as evidence supports them. Set at most one step to in_progress. "
  + "Keep unfinished or blocked steps open and explain any blocker in notes. "
  + "This is a progress report only. Continue the task after the checkpoint.";
