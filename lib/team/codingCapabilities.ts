import { toolSpec } from "../tools/toolRegistry";

/** A coordinator cannot receive arbitrary executable strings through another tool: each tool's `coordinator`
 * (lib/tools/toolRegistry.ts), false for a tool that does not say and for a name with no entry. */
export const codingCoordinatorToolAllowed = (name: string) => toolSpec(name).coordinator;
