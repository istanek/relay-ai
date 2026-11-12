import { PassThrough } from "node:stream";
import { randomUUID } from "node:crypto";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { startWorkspaceCommand, type CommandResult } from "../tools/workspace";
import { registerRunResource } from "../agent/runResources";
import type { OperationResource } from "../tools/toolOperations";

/** The same process lifetime boundary as run_command, with a protocol stdin.
 * Each run owns its transport; closing it cannot cancel another run's server. */
export class ContainedMcpTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly stderr = new PassThrough();
  readonly controller = new AbortController();
  readonly settled: Promise<boolean>;
  private settle!: (confirmed: boolean) => void;
  private reader = new ReadBuffer(); // Preserve the SDK's existing reply-size limit, including image replies.
  private input?: (text: string) => Promise<void>;
  private done?: Promise<CommandResult>;
  private closed = false;
  private closing?: Promise<void>;
  result?: CommandResult;
  pid: number | null = null;
  private identity?: Promise<OperationResource>;
  private launch: { command: string; args: string[]; env: NodeJS.ProcessEnv };
  private root: string;
  constructor(launch: { command: string; args: string[]; env: NodeJS.ProcessEnv }, root: string, runId?: string) {
    this.launch = launch; this.root = root;
    this.settled = new Promise(resolve => { this.settle = resolve; });
    if (runId) registerRunResource(runId, { id: `mcp:${randomUUID()}`, kind: "mcp-stdio", cancel: reason => { this.controller.abort(reason); }, settled: this.settled });
  }
  async start(): Promise<void> {
    if (this.done || this.closed) throw new Error("The MCP transport has already started or closed.");
    let started!: () => void, failed!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { started = resolve; failed = reject; });
    try {
      this.done = startWorkspaceCommand("MCP server", 24 * 60 * 60 * 1000, this.root, this.controller.signal, {
        program: { executable: this.launch.command, args: this.launch.args }, environment: this.launch.env,
        resourceRole: "stdio", onResource: identity => { this.identity = identity; },
        onInput: send => { this.input = send; },
        onStart: pid => {
          this.pid = pid;
          started();
        },
        onOutput: (stream, text) => {
          if (stream === "stderr") { this.stderr.write(text); return; }
          try {
            this.reader.append(Buffer.from(text));
            for (;;) { const message = this.reader.readMessage(); if (message === null) break; this.onmessage?.(message); }
          } catch (error) { this.onerror?.(error instanceof Error ? error : new Error(String(error))); this.controller.abort(error); }
        },
      });
    } catch (error) { this.closed = true; this.settle(true); throw error; }
    void this.done.then(result => {
      this.result = result; this.closed = true; this.input = undefined; this.reader.clear(); this.stderr.end();
      this.settle(!result.terminationError && Boolean(result.terminationProof?.empty));
      failed(new Error(result.terminationError || result.stderr || "MCP server closed before initialization."));
      this.onclose?.();
    }, error => { this.closed = true; this.settle(false); failed(error); this.onerror?.(error); this.onclose?.(); });
    return ready;
  }
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.input || this.closed) throw new Error("The MCP server is not connected.");
    await this.input(serializeMessage(message));
  }
  async resourceIdentity(): Promise<OperationResource | undefined> { return this.identity; }
  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.controller.abort(new DOMException("MCP session stopped.", "AbortError"));
      if (!this.done) { this.closed = true; this.settle(true); return; }
      // The MCP SDK invokes close without awaiting it after a failed initialize.
      // A rejection here becomes an unhandled rejection even when our caller
      // also awaits close. Uncertainty remains observable through settled and
      // keeps the run resource and its write ownership reserved.
      try { await this.done; } catch { /* settled records the unconfirmed termination. */ }
      await this.settled;
    })();
  }
}
