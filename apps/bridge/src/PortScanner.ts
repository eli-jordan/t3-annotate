// Adapted from T3 Code's apps/server/src/preview/PortScanner.ts. Copyright (c) T3 Tools Inc., MIT License.
import { ThreadId } from "@t3tools/contracts";
import type { BridgeLocalServer } from "@t3-annotate/protocol/bridge";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { LSOF_LOCAL_HOST_TOKENS } from "@t3tools/shared/preview";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { queryWindowsProcessEnvironments } from "./process/windowsProcessEnvironment.ts";
import { queryWindowsTcpListeners } from "./process/windowsTcpListeners.ts";
import * as Repository from "./Repository.ts";

/** T3 Code's agents launch with this set to their thread, and every job they start inherits it. */
export const AGENT_THREAD_ENV = "T3CODE_THREAD_ID";

const COMMAND_TIMEOUT = "5 seconds";

export interface Listener {
  readonly port: number;
  readonly pid: number | null;
}

interface ProcessDetails {
  readonly name: string | null;
  readonly threadId: string | null;
  readonly workingDirectory: string | null;
}

const UNKNOWN_PROCESS: ProcessDetails = { name: null, threadId: null, workingDirectory: null };

export class PortScanner extends Context.Service<
  PortScanner,
  {
    /** Every loopback or wildcard TCP listener, including ones no thread started. */
    readonly scan: Effect.Effect<ReadonlyArray<BridgeLocalServer>>;
  }
>()("t3-annotate/PortScanner") {}

const parsePortFromLsofName = (name: string): number | null => {
  const trimmed = name.split(" ", 1)[0]?.trim() ?? "";
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon < 0 || !LSOF_LOCAL_HOST_TOKENS.has(trimmed.slice(0, lastColon))) return null;
  const port = Number.parseInt(trimmed.slice(lastColon + 1), 10);
  return Number.isFinite(port) && port > 0 && port < 65536 ? port : null;
};

/** Reads `lsof -F pcn` records: a `p` and a `c` line per process, then an `n` line per socket. */
export const parseLsofListeners = (raw: string) => {
  const listeners: Array<Listener> = [];
  const names = new Map<number, string>();
  let pid: number | null = null;
  for (const line of raw.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) pid = Number.parseInt(value, 10) || null;
    else if (line.startsWith("c") && pid !== null) names.set(pid, value.trim());
    else if (line.startsWith("n")) {
      const port = parsePortFromLsofName(value);
      if (port !== null) listeners.push({ port, pid });
    }
  }
  return { listeners, names };
};

/** Reads `lsof -d cwd -F pn` records. */
export const parseLsofWorkingDirectories = (raw: string): ReadonlyMap<number, string> => {
  const directories = new Map<number, string>();
  let pid: number | null = null;
  for (const line of raw.split("\n")) {
    if (line.startsWith("p")) pid = Number.parseInt(line.slice(1), 10) || null;
    else if (line.startsWith("n") && pid !== null) directories.set(pid, line.slice(1));
  }
  return directories;
};

const AGENT_THREAD_ASSIGNMENT = new RegExp(`(?:^|\\s)${AGENT_THREAD_ENV}=(\\S+)`);

/**
 * Reads macOS `ps -E -o pid=,command=`, which appends each process's launch environment to its
 * argv with spaces, so an argument that spells the assignment out also matches.
 */
export const parsePsThreads = (raw: string): ReadonlyMap<number, string> => {
  const threads = new Map<number, string>();
  for (const line of raw.split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    const thread = match && AGENT_THREAD_ASSIGNMENT.exec(match[2]!)?.[1];
    if (match && thread) threads.set(Number(match[1]), thread);
  }
  return threads;
};

const PROC_TCP_LISTEN = "0A";

/** Each 32-bit word of the hex address is little-endian. */
const procLocalAddress = (hex: string): boolean => {
  if (hex.length === 8) return hex === "00000000" || hex === "0100007F";
  if (hex.length !== 32) return false;
  if (hex === "0".repeat(32) || hex === `${"0".repeat(24)}01000000`) return true;
  return hex.startsWith(`${"0".repeat(16)}FFFF0000`) && procLocalAddress(hex.slice(24));
};

export const parseProcNetTcp = (
  raw: string,
): ReadonlyArray<{ readonly port: number; readonly inode: string }> =>
  raw
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      const [address, portHex] = fields[1]?.split(":") ?? [];
      const inode = fields[9];
      if (fields[3] !== PROC_TCP_LISTEN || !address || !portHex || !inode) return [];
      if (!procLocalAddress(address.toUpperCase())) return [];
      return [{ port: Number.parseInt(portHex, 16), inode }];
    });

const unanimous = <A>(values: ReadonlyArray<A | null>): A | null =>
  values.length > 0 && values.every((value) => value === values[0]) ? values[0]! : null;

/**
 * One entry per port. Workers sharing a socket agree on their folder and thread; unrelated
 * processes on the same port (one on IPv4, one on IPv6) don't, and then neither is reported.
 */
export const describePorts = (
  listeners: ReadonlyArray<Listener>,
  processes: ReadonlyMap<number, ProcessDetails>,
) => {
  const pidsByPort = new Map<number, Set<number | null>>();
  for (const { port, pid } of listeners) {
    pidsByPort.set(port, (pidsByPort.get(port) ?? new Set()).add(pid));
  }
  return [...pidsByPort]
    .toSorted(([left], [right]) => left - right)
    .map(([port, pids]) => {
      const details = [...pids].map(
        (pid) => (pid === null ? undefined : processes.get(pid)) ?? UNKNOWN_PROCESS,
      );
      return {
        port,
        pid: unanimous([...pids]),
        name: unanimous(details.map(({ name }) => name)),
        threadId: unanimous(details.map(({ threadId }) => threadId)),
        workingDirectory: unanimous(details.map(({ workingDirectory }) => workingDirectory)),
      };
    });
};

const processIds = (listeners: ReadonlyArray<Listener>): ReadonlyArray<number> => [
  ...new Set(listeners.flatMap(({ pid }) => (pid === null ? [] : [pid]))),
];

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repository = yield* Repository.Repository;
  const platform = yield* HostProcess.Platform;
  const path = yield* Path.Path;

  // lsof and ps exit nonzero when any one process could not be read, with the rest on stdout.
  const run = (command: string, args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make(command, args)).pipe(
      Effect.timeout(COMMAND_TIMEOUT),
      Effect.tapError((cause) => Effect.logWarning(`Running ${command} failed.`, cause)),
      Effect.orElseSucceed(() => ""),
    );
  const readProc = (path: string) =>
    fileSystem.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  const scanWindows = Effect.gen(function* () {
    const listeners = yield* queryWindowsTcpListeners();
    const environments = yield* queryWindowsProcessEnvironments(
      processIds(listeners),
      AGENT_THREAD_ENV,
    );
    const processes = new Map(
      [...environments].map(([pid, { value, workingDirectory }]) => [
        pid,
        { name: null, threadId: value || null, workingDirectory },
      ]),
    );
    return describePorts(listeners, processes);
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.tapError((cause) => Effect.logWarning("Listing local servers failed.", cause)),
    Effect.orElseSucceed(() => []),
  );

  const scanMac = Effect.gen(function* () {
    const { listeners, names } = parseLsofListeners(
      yield* run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]),
    );
    const pids = processIds(listeners);
    if (pids.length === 0) return [];
    const list = pids.join(",");
    const [threads, directories] = yield* Effect.all(
      [
        run("ps", ["-E", "-ww", "-o", "pid=,command=", "-p", list]).pipe(
          Effect.map(parsePsThreads),
        ),
        run("lsof", ["-a", "-d", "cwd", "-p", list, "-F", "pn"]).pipe(
          Effect.map(parseLsofWorkingDirectories),
        ),
      ],
      { concurrency: 2 },
    );
    const processes = new Map(
      pids.map((pid) => [
        pid,
        {
          name: names.get(pid) || null,
          threadId: threads.get(pid) ?? null,
          workingDirectory: directories.get(pid) ?? null,
        },
      ]),
    );
    return describePorts(listeners, processes);
  });

  const findSocketOwners = Effect.fn("PortScanner.findSocketOwners")(function* (
    inodes: ReadonlySet<string>,
  ) {
    const entries = yield* fileSystem
      .readDirectory("/proc")
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const owners = yield* Effect.forEach(
      entries.filter((entry) => /^\d+$/.test(entry)),
      Effect.fnUntraced(function* (pid) {
        const fds = yield* fileSystem
          .readDirectory(`/proc/${pid}/fd`)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        const links = yield* Effect.forEach(fds, (fd) =>
          fileSystem.readLink(`/proc/${pid}/fd/${fd}`).pipe(Effect.orElseSucceed(() => "")),
        );
        return links.flatMap((link) => {
          const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
          return inode !== undefined && inodes.has(inode) ? [{ inode, pid: Number(pid) }] : [];
        });
      }),
      { concurrency: 16 },
    );
    return owners.flat();
  });

  const scanLinux = Effect.gen(function* () {
    const tables = yield* Effect.forEach(["/proc/net/tcp", "/proc/net/tcp6"], readProc);
    const sockets = tables.flatMap(parseProcNetTcp);
    const owners = yield* findSocketOwners(new Set(sockets.map(({ inode }) => inode)));
    const listeners = sockets.flatMap(({ port, inode }): ReadonlyArray<Listener> => {
      const pids = owners.filter((owner) => owner.inode === inode);
      return pids.length === 0 ? [{ port, pid: null }] : pids.map(({ pid }) => ({ port, pid }));
    });
    const prefix = `${AGENT_THREAD_ENV}=`;
    const processes = yield* Effect.forEach(
      processIds(listeners),
      Effect.fnUntraced(function* (pid) {
        const environment = yield* readProc(`/proc/${pid}/environ`);
        const details: ProcessDetails = {
          name: (yield* readProc(`/proc/${pid}/comm`)).trim() || null,
          threadId:
            environment
              .split("\0")
              .find((entry) => entry.startsWith(prefix))
              ?.slice(prefix.length) || null,
          workingDirectory: yield* fileSystem
            .readLink(`/proc/${pid}/cwd`)
            .pipe(Effect.orElseSucceed(() => null)),
        };
        return [pid, details] as const;
      }),
      { concurrency: 16 },
    );
    return describePorts(listeners, new Map(processes));
  });

  const scan = Effect.gen(function* () {
    const ports = yield* platform === "win32"
      ? scanWindows
      : platform === "linux"
        ? scanLinux
        : scanMac;
    return yield* Effect.forEach(
      ports,
      Effect.fnUntraced(function* ({ port, pid, name, threadId, workingDirectory }) {
        // Windows stores the folder with a trailing separator.
        const directory = workingDirectory === null ? null : path.resolve(workingDirectory);
        return {
          host: "localhost",
          port,
          url: `http://localhost:${port}`,
          processName: name,
          pid,
          terminal: null,
          agent: threadId?.trim() ? { threadId: ThreadId.make(threadId.trim()) } : null,
          workingDirectory: directory,
          repository: directory === null ? null : yield* repository.find(directory),
        };
      }),
      { concurrency: 8 },
    );
  }).pipe(Effect.withSpan("PortScanner.scan"));

  return PortScanner.of({ scan });
});

export const layer = Layer.effect(PortScanner, make);
