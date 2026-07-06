import type {
  Decision,
  Policy,
  ConsentPrompt,
  ToolDescriptor,
  WebMcpTool,
  InstallOptions,
  ConsentHandle,
} from "./types.js";

/** Build a {@link ToolDescriptor} from a registered WebMCP tool. */
export function descriptorOf(tool: WebMcpTool): ToolDescriptor {
  return {
    name: tool.name,
    description: tool.description,
    readOnly: !!tool.annotations?.readOnlyHint,
    annotations: tool.annotations,
  };
}

/**
 * Resolve the {@link Decision} for a tool call under a {@link Policy}.
 *
 * - function policy: called with `(tool, args)`.
 * - object policy: looked up by `tool.name`, then a `"*"` wildcard.
 * - no policy / no match: `tool.readOnly ? "auto" : "confirm"`.
 */
export function resolveDecision(
  policy: Policy | undefined,
  tool: ToolDescriptor,
  args: unknown,
): Decision {
  if (typeof policy === "function") return policy(tool, args);
  if (policy) {
    const hit = policy[tool.name] ?? policy["*"];
    if (hit) return hit;
  }
  return tool.readOnly ? "auto" : "confirm";
}

/**
 * A pure consent gate. Given a tool, its args, and a `run` thunk that performs
 * the underlying call, it enforces the policy: `deny` throws, `confirm` asks
 * the prompt (throwing if rejected), `auto` runs straight through.
 */
export function createGate(
  policy: Policy | undefined,
  prompt: ConsentPrompt,
): (tool: ToolDescriptor, args: unknown, run: () => unknown) => Promise<unknown> {
  return async (tool, args, run) => {
    const decision = resolveDecision(policy, tool, args);
    if (decision === "deny") {
      throw new Error(`Denied by policy: ${tool.name}`);
    }
    if (decision === "confirm") {
      const ok = await prompt({ tool, args });
      if (!ok) throw new Error(`Denied by user: ${tool.name}`);
      return await run();
    }
    return await run();
  };
}

/** Marker for detecting (and reversing) our patch of `registerTool`. */
const PATCH_FLAG = "__wmcpConsentPatched" as const;

interface ModelContextLike {
  registerTool: (tool: WebMcpTool) => unknown;
  [PATCH_FLAG]?: boolean;
}

/**
 * Built-in approver: renders a minimal centered modal (Approve / Deny) when a
 * DOM is present, otherwise auto-approves so headless environments never hang.
 */
export const defaultPrompt: ConsentPrompt = ({ tool, args }) => {
  if (typeof document === "undefined") return true;

  return new Promise<boolean>((resolve) => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-wmcp-consent", "overlay");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;" +
      "justify-content:center;background:rgba(0,0,0,0.5);font-family:system-ui,sans-serif;";

    const card = document.createElement("div");
    card.setAttribute("data-wmcp-consent", "card");
    card.style.cssText =
      "background:#fff;color:#111;max-width:420px;width:90%;padding:20px;border-radius:12px;" +
      "box-shadow:0 10px 40px rgba(0,0,0,0.3);";

    const title = document.createElement("div");
    title.setAttribute("data-wmcp-consent", "title");
    title.style.cssText = "font-weight:600;font-size:15px;margin-bottom:8px;";
    title.textContent = `Allow tool: ${tool.name}?`;

    const pre = document.createElement("pre");
    pre.setAttribute("data-wmcp-consent", "args");
    pre.style.cssText =
      "background:#f4f4f5;border-radius:8px;padding:10px;font-size:12px;overflow:auto;" +
      "max-height:180px;margin:0 0 16px;white-space:pre-wrap;word-break:break-word;";
    try {
      pre.textContent = JSON.stringify(args, null, 2);
    } catch {
      pre.textContent = String(args);
    }

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";

    const finish = (ok: boolean) => {
      overlay.remove();
      resolve(ok);
    };

    const deny = document.createElement("button");
    deny.setAttribute("data-wmcp-consent", "deny");
    deny.textContent = "Deny";
    deny.style.cssText =
      "padding:8px 14px;border-radius:8px;border:1px solid #d4d4d8;background:#fff;cursor:pointer;";
    deny.onclick = () => finish(false);

    const approve = document.createElement("button");
    approve.setAttribute("data-wmcp-consent", "approve");
    approve.textContent = "Approve";
    approve.style.cssText =
      "padding:8px 14px;border-radius:8px;border:none;background:#111;color:#fff;cursor:pointer;";
    approve.onclick = () => finish(true);

    row.append(deny, approve);
    card.append(title, pre, row);
    overlay.append(card);
    document.body.append(overlay);
  });
};

/**
 * Wrap `navigator.modelContext.registerTool` (or a custom `target`) so every
 * registered tool's `execute` is gated behind the consent policy.
 */
export function installConsent(options: InstallOptions = {}): ConsentHandle {
  const host = (options.target ?? (globalThis as { navigator?: unknown }).navigator) as
    | { modelContext?: ModelContextLike }
    | undefined;

  const mc = host?.modelContext;
  if (!mc || typeof mc.registerTool !== "function") {
    throw new Error("installConsent: target has no modelContext.registerTool");
  }

  const gate = createGate(options.policy, options.prompt ?? defaultPrompt);

  // Guard against double-patching: a second install is a no-op that still
  // hands back a working (idempotent) uninstall.
  if (mc[PATCH_FLAG]) {
    return { uninstall() {} };
  }

  const original = mc.registerTool;
  const patched = (tool: WebMcpTool): unknown => {
    const descriptor = descriptorOf(tool);
    const origExecute = tool.execute;
    const wrapped: WebMcpTool = {
      ...tool,
      execute: (args: unknown) => gate(descriptor, args, () => origExecute(args)),
    };
    return original.call(mc, wrapped);
  };

  mc.registerTool = patched;
  mc[PATCH_FLAG] = true;

  return {
    uninstall() {
      // Only restore if our patch is still the live one.
      if (mc.registerTool === patched) {
        mc.registerTool = original;
      }
      delete mc[PATCH_FLAG];
    },
  };
}
