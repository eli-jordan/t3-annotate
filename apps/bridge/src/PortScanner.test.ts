import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpServer } from "effect/http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The scan needs a real listening socket.
import * as NodeHttp from "node:http";

import {
  describePorts,
  parseLsofListeners,
  parseLsofWorkingDirectories,
  parseProcNetTcp,
  parsePsThreads,
} from "./PortScanner.ts";
import * as PortScanner from "./PortScanner.ts";
import * as Repository from "./Repository.ts";

const layerServer = NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 });

const layerTest = PortScanner.layer.pipe(
  Layer.provide(Repository.layer),
  Layer.provideMerge(layerServer),
  Layer.provideMerge(NodeServices.layer),
);

describe("PortScanner", () => {
  // Runs on Windows, macOS and Linux in CI, where each reads its own system tables.
  it.effect("finds a listener's process, folder and checkout", () =>
    Effect.gen(function* () {
      const server = yield* HttpServer.HttpServer;
      const path = yield* Path.Path;
      const { scan } = yield* PortScanner.PortScanner;
      const port = "port" in server.address ? server.address.port : 0;
      const found = (yield* scan).find((entry) => entry.port === port);
      const workingDirectory = yield* HostProcess.WorkingDirectory;
      expect(found?.pid).toBe(process.pid);
      expect(found?.workingDirectory).toBe(path.resolve(workingDirectory));
      expect(workingDirectory.startsWith(found?.repository?.worktreeRoot ?? "missing")).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it("reads lsof listeners and working folders", () => {
    const raw = "p41\ncnode\nf12\nn127.0.0.1:5173\nf13\nn[::1]:5173\np42\ncdb\nf3\nn10.0.0.4:80\n";
    expect(parseLsofListeners(raw).listeners).toEqual([
      { port: 5173, pid: 41 },
      { port: 5173, pid: 41 },
    ]);
    expect(parseLsofWorkingDirectories("p41\nfcwd\nn/work/my app\n")).toEqual(
      new Map([[41, "/work/my app"]]),
    );
  });

  it("reads only T3 Code's variable from a macOS environment", () => {
    const raw = "   41 node server.js PATH=/bin T3CODE_THREAD_ID=thread-1 HOME=/me\n   42 other\n";
    expect(parsePsThreads(raw)).toEqual(new Map([[41, "thread-1"]]));
  });

  it("reads loopback and wildcard listeners from /proc/net/tcp", () => {
    const row = (address: string, state: string, inode: string) =>
      `   0: ${address} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1`;
    const raw = [
      "  sl  local_address rem_address   st",
      row("0100007F:1435", "0A", "900"),
      row("0100007F:1436", "01", "901"),
      row("0400000A:1437", "0A", "902"),
    ].join("\n");
    expect(parseProcNetTcp(raw)).toEqual([{ port: 5173, inode: "900" }]);
  });

  it("reports a shared port only where its processes agree", () => {
    const worker = { name: "node", threadId: "thread-1", workingDirectory: "/app" };
    const listeners = [
      { port: 3000, pid: 1 },
      { port: 3000, pid: 2 },
    ];
    const agreeing = new Map([
      [1, worker],
      [2, worker],
    ]);
    const differing = new Map([
      [1, worker],
      [2, { name: "node", threadId: "thread-2", workingDirectory: "/other" }],
    ]);
    expect(describePorts(listeners, agreeing)).toMatchObject([
      { pid: null, threadId: "thread-1", workingDirectory: "/app" },
    ]);
    expect(describePorts(listeners, differing)).toMatchObject([
      { pid: null, threadId: null, workingDirectory: null },
    ]);
  });
});
