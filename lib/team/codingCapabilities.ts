import { isRegistered, toolSpec } from "../tools/toolRegistry";

/** A coordinator cannot receive arbitrary executable strings through another tool: each tool's `coordinator`
 * (lib/tools/toolRegistry.ts). */
export const codingCoordinatorToolAllowed = (name: string) => !isRegistered(name) || toolSpec(name).coordinator;
