/** Node-only services loaded together after key recovery, never in the portable profile or edge runtime. */
export { startTelegram } from "../integrations/telegramGateway";
export { startScheduler } from "../team/scheduledTasks";
export { restoreLocalModel } from "../models/localModels";
