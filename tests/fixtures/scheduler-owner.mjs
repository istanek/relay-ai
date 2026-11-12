import { db } from "../../lib/storage/db.ts";
import { tickTasks, settleTasks } from "../../lib/team/scheduledTasks.ts";

// Only launched by the isolated process-ownership regression test.
db();
process.on("message", async message => {
  if (message === "exit") process.exit(0);
  if (message !== "tick") return;
  try {
    tickTasks(); process.send({ type: "ticked" });
    await settleTasks(); process.send({ type: "settled" });
  } catch (error) { process.send({ type: "failure", message: String(error) }); }
});
process.send({ type: "ready" });
