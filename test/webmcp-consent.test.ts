import { describe, it, expect, vi } from "vitest";
import { resolveDecision, createGate, installConsent } from "../src/index.js";
import type { ToolDescriptor, ConsentPrompt } from "../src/index.js";

const readTool: ToolDescriptor = { name: "read", readOnly: true };
const writeTool: ToolDescriptor = { name: "write", readOnly: false };

describe("resolveDecision", () => {
  it("defaults: readOnly -> auto, write -> confirm", () => {
    expect(resolveDecision(undefined, readTool, {})).toBe("auto");
    expect(resolveDecision(undefined, writeTool, {})).toBe("confirm");
  });

  it("object policy by name", () => {
    const policy = { write: "deny", read: "confirm" } as const;
    expect(resolveDecision(policy, writeTool, {})).toBe("deny");
    expect(resolveDecision(policy, readTool, {})).toBe("confirm");
  });

  it("object policy '*' wildcard default", () => {
    const policy = { "*": "deny" } as const;
    expect(resolveDecision(policy, writeTool, {})).toBe("deny");
    // exact name still wins over the wildcard
    expect(resolveDecision({ "*": "deny", write: "auto" } as const, writeTool, {})).toBe("auto");
  });

  it("object policy with no match falls back to the readOnly default", () => {
    const policy = { other: "deny" } as const;
    expect(resolveDecision(policy, readTool, {})).toBe("auto");
    expect(resolveDecision(policy, writeTool, {})).toBe("confirm");
  });

  it("function policy", () => {
    const policy = (tool: ToolDescriptor, args: unknown) =>
      (args as { danger?: boolean }).danger ? "deny" : "auto";
    expect(resolveDecision(policy, writeTool, { danger: true })).toBe("deny");
    expect(resolveDecision(policy, writeTool, { danger: false })).toBe("auto");
  });
});

describe("createGate", () => {
  it("auto runs and returns the result", async () => {
    const run = vi.fn(() => "ok");
    const prompt = vi.fn<ConsentPrompt>(() => true);
    const gate = createGate({ "*": "auto" }, prompt);
    await expect(gate(writeTool, {}, run)).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("deny rejects and never runs", async () => {
    const run = vi.fn();
    const gate = createGate({ "*": "deny" }, () => true);
    await expect(gate(writeTool, {}, run)).rejects.toThrow("Denied by policy: write");
    expect(run).not.toHaveBeenCalled();
  });

  it("confirm + approve runs", async () => {
    const run = vi.fn(() => "done");
    const gate = createGate({ "*": "confirm" }, () => true);
    await expect(gate(writeTool, {}, run)).resolves.toBe("done");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("confirm + deny rejects and never runs", async () => {
    const run = vi.fn();
    const gate = createGate({ "*": "confirm" }, () => false);
    await expect(gate(writeTool, {}, run)).rejects.toThrow("Denied by user: write");
    expect(run).not.toHaveBeenCalled();
  });

  it("awaits an async prompt", async () => {
    const run = vi.fn(() => "async-ok");
    const gate = createGate({ "*": "confirm" }, async () => Promise.resolve(true));
    await expect(gate(writeTool, {}, run)).resolves.toBe("async-ok");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

function makeTarget() {
  const registered: Record<string, (args: unknown) => unknown> = {};
  const registerTool = vi.fn((tool: { name: string; execute: (a: unknown) => unknown }) => {
    registered[tool.name] = tool.execute;
  });
  return {
    registered,
    registerTool,
    target: { modelContext: { registerTool } },
  };
}

describe("installConsent", () => {
  it("consults the prompt for a write tool; approve runs the underlying execute", async () => {
    const t = makeTarget();
    const prompt = vi.fn<ConsentPrompt>(() => true);
    const underlying = vi.fn(() => "wrote");
    const handle = installConsent({ target: t.target, prompt });

    t.target.modelContext.registerTool({ name: "save", execute: underlying });
    const result = await t.registered.save({ id: 1 });

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0][0].tool.name).toBe("save");
    expect(underlying).toHaveBeenCalledWith({ id: 1 });
    expect(result).toBe("wrote");
    handle.uninstall();
  });

  it("deny throws and never calls the underlying execute", async () => {
    const t = makeTarget();
    const prompt = vi.fn<ConsentPrompt>(() => false);
    const underlying = vi.fn(() => "wrote");
    const handle = installConsent({ target: t.target, prompt });

    t.target.modelContext.registerTool({ name: "save", execute: underlying });
    await expect(t.registered.save({})).rejects.toThrow("Denied by user: save");
    expect(underlying).not.toHaveBeenCalled();
    handle.uninstall();
  });

  it("readOnly tool runs without prompting", async () => {
    const t = makeTarget();
    const prompt = vi.fn<ConsentPrompt>(() => true);
    const underlying = vi.fn(() => "read-result");
    const handle = installConsent({ target: t.target, prompt });

    t.target.modelContext.registerTool({
      name: "peek",
      annotations: { readOnlyHint: true },
      execute: underlying,
    });
    const result = await t.registered.peek({});

    expect(prompt).not.toHaveBeenCalled();
    expect(underlying).toHaveBeenCalledTimes(1);
    expect(result).toBe("read-result");
    handle.uninstall();
  });

  it("uninstall() restores the original registerTool reference", () => {
    const t = makeTarget();
    const original = t.target.modelContext.registerTool;
    const handle = installConsent({ target: t.target, prompt: () => true });
    expect(t.target.modelContext.registerTool).not.toBe(original);
    handle.uninstall();
    expect(t.target.modelContext.registerTool).toBe(original);
  });

  it("is safe against a double install (single patch)", () => {
    const t = makeTarget();
    const original = t.target.modelContext.registerTool;
    const a = installConsent({ target: t.target, prompt: () => true });
    const patched = t.target.modelContext.registerTool;
    const b = installConsent({ target: t.target, prompt: () => true });
    expect(t.target.modelContext.registerTool).toBe(patched);
    b.uninstall();
    a.uninstall();
    expect(t.target.modelContext.registerTool).toBe(original);
  });
});
