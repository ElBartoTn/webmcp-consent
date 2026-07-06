/** Public types for @mcptrail/webmcp-consent. */

export interface JSONSchema {
  type?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: unknown[];
  [k: string]: unknown;
}

export interface WebMcpTool {
  name: string;
  description?: string;
  inputSchema?: JSONSchema;
  annotations?: { readOnlyHint?: boolean; [k: string]: unknown };
  execute: (args: unknown) => unknown;
}

export interface ToolDescriptor {
  name: string;
  description?: string;
  readOnly: boolean;
  annotations?: WebMcpTool["annotations"];
}

/** What the policy says to do with a tool call. */
export type Decision = "auto" | "confirm" | "deny";

/**
 * A policy maps a tool to a {@link Decision}. Either a lookup table keyed by
 * tool name (with a `"*"` wildcard default), or a function evaluated per call.
 */
export type Policy =
  | Record<string, Decision>
  | ((tool: ToolDescriptor, args: unknown) => Decision);

/** Asks a human to approve or reject a `confirm` call. */
export type ConsentPrompt = (req: {
  tool: ToolDescriptor;
  args: unknown;
}) => boolean | Promise<boolean>;

export interface InstallOptions {
  /** Approval policy. Default: writes need `confirm`, reads are `auto`. */
  policy?: Policy;
  /** Human approver for `confirm` decisions. Default: a built-in modal. */
  prompt?: ConsentPrompt;
  /** Object carrying `.modelContext`. Default: `navigator`. */
  target?: unknown;
}

export interface ConsentHandle {
  /** Restore the original `registerTool`. */
  uninstall(): void;
}
