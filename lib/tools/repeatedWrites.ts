/**
 * A run that keeps writing one file whole.
 *
 * The owner's trial of 2026-12-11 (run mxj1675nv5to5j): a brief asked for a length of "~3-5 kB", and two writers
 * brought their file down to it by writing all of it again, 32 and 24 times, which took 21 of the run's 24 minutes;
 * the third writer wrote once. Every one of those writes succeeded and its result names the bytes, which is what the
 * models steered by. Nothing told them that each step sent the whole file through the model again, or that a file
 * close enough could be left alone.
 *
 * From the third whole write of one file in one run on, the result of write_file carries this hint. It states the
 * count, names the cheaper step when the run has it, and says that a file which meets the task is left as it is. The
 * write itself is never refused, delayed or changed: a run may have a reason to write a file whole again, and the hint
 * is true either way.
 */
export const REPEATED_WRITE_FROM = 3;

/** count: this run's completed whole writes of the file, this one included. canEdit: the run is offered edit_file. */
export function repeatedWriteHint(count: number, path: string, canEdit: boolean): string | undefined {
  if (count < REPEATED_WRITE_FROM) return;
  return `This run has now written the whole of ${path} ${count} times, and every such write sends the complete file again. `
    + (canEdit ? "For a further change, use edit_file with the exact text to replace. " : "Write it again only for a change the task still needs. ")
    + "If this file already meets the task, leave it as it is: go on to what remains of the task, or give your answer.";
}
