import { ThreadId } from "@t3tools/contracts";
import type { BridgeLocalServer } from "@t3-annotate/protocol/bridge";
import { describe, expect, it } from "@effect/vitest";

import { matchDestination } from "./matching.ts";
import type { ProjectView, ThreadView } from "./Shell.ts";

const NOW = Date.parse("2026-01-10T00:00:00Z");
const AUTO = { project: null, threads: {} };

const project: ProjectView = { id: "shop", title: "Shop", workspaceRoot: "C:\\code\\shop" };
const thread = (id: string, fields: Partial<ThreadView> = {}): ThreadView => ({
  id,
  projectId: "shop",
  title: id,
  status: "idle",
  updatedAt: "2026-01-01T00:00:00Z",
  modelSelection: {},
  lineage: {},
  ...fields,
});
const server = (folder: string, fields: Partial<BridgeLocalServer> = {}): BridgeLocalServer => ({
  host: "localhost",
  port: 5173,
  url: "http://localhost:5173",
  processName: null,
  pid: 1,
  terminal: null,
  agent: null,
  workingDirectory: folder,
  repository: { worktreeRoot: folder, mainCheckout: "C:\\code\\shop", branch: "main" },
  ...fields,
});
const match = (
  threads: ReadonlyArray<ThreadView>,
  running: BridgeLocalServer | null,
  saved: Parameters<typeof matchDestination>[0]["saved"] = AUTO,
) =>
  matchDestination({ shell: { projects: [project], threads }, server: running, saved, now: NOW });

describe("matchDestination", () => {
  it("prefers a running thread, then the most recent", () => {
    const recent = thread("recent", { updatedAt: "2026-01-09T00:00:00Z" });
    const running = thread("running", { status: "running" });
    const app = server("c:/code/shop/");
    expect(match([thread("old"), recent, running], app).automaticThread).toBe("running");
    expect(match([thread("old"), recent], app).automaticThread).toBe("recent");
  });

  it("puts the thread that started the app first, wherever the app's folder is", () => {
    const app = server("C:\\elsewhere", { agent: { threadId: ThreadId.make("starter") } });
    const found = match([thread("busy", { status: "running" }), thread("starter")], app);
    expect(found).toMatchObject({ automaticProject: "shop", automaticThread: "starter" });
  });

  it("keeps a linked worktree apart from the main checkout", () => {
    const worktreePath = "C:\\trees\\shop-feature";
    const app = server(worktreePath);
    const inMain = thread("main", { status: "running" });
    expect(match([inMain], app)).toMatchObject({
      selected: { worktreePath },
      automaticThread: null,
    });
    const inTree = thread("tree", { worktreePath: "c:\\trees\\shop-feature" });
    expect(match([inMain, inTree], app).automaticThread).toBe("tree");
  });

  it("never targets settled, snoozed, deleted or delegated threads", () => {
    const closed = [
      thread("settled", { settledOverride: "settled" }),
      thread("snoozed", { snoozedUntil: "2026-01-11T00:00:00Z" }),
      thread("deleted", { deletedAt: "2026-01-02T00:00:00Z" }),
      thread("delegated", { delegatedFrom: { threadId: "x" } }),
      thread("subagent", { lineage: { relationshipToParent: "subagent" } }),
    ];
    const found = match(closed, server("C:\\code\\shop"));
    expect(found.threads).toEqual([]);
    expect(found.automaticThread).toBeNull();
  });

  it("asks for a project when nothing matches", () => {
    expect(match([thread("a")], null)).toMatchObject({ selected: null, automaticProject: null });
    expect(match([thread("a")], null).problem).toContain("Choose");
  });

  it("stops when the saved thread is gone instead of choosing another", () => {
    const saved = { project: null, threads: { shop: "gone" } };
    const found = match([thread("other")], server("C:\\code\\shop"), saved);
    expect(found.problem).toContain("saved thread");
  });
});
