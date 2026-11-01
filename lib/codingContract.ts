import type { TaskContract } from "./types";
import { isBrowserUrl } from "./browserAcceptance";

/** The same minimum scope needed to dispatch a coding worker must be present
 * before its parent freezes the contract by creating an image or running a command. */
export function codingContractRequirement(contract: TaskContract | null | undefined, hasWorkerArtifacts = false): string | null {
  if (!contract?.checks.length) return "Define the original task contract with structured acceptance checks before dispatching the coding worker.";
  if (contract.checks.some(check => check.kind === "command")) return "Coding parent checks must be structured file/source criteria. Arbitrary command checks belong to the worker; the parent runs project checks pinned by the harness at handoff.";
  if (!hasWorkerArtifacts && !contract.checks.some(check => ["file_exists", "file_contains", "browser"].includes(check.kind) && check.target.trim()
    && !(check.kind === "browser" && isBrowserUrl(check.target)))) return "Add an expected output file as a file_exists, file_contains or workspace HTML browser check so the parent can review the worker's actual result.";
  return null;
}
