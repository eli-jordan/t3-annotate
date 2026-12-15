// Adapted from T3 Code's apps/server/src/process/windowsProcessEnvironment.ts. Copyright (c) T3 Tools Inc., MIT License.
import * as NodeModule from "node:module";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const QUERY_TIMEOUT = "10 seconds";
const KERNEL32 = "t3-annotate-peb-kernel32";
const NTDLL = "t3-annotate-peb-ntdll";
const PROCESS_QUERY_INFORMATION_VM_READ = 0x0410;
const PROCESS_BASIC_INFORMATION_BYTES = 48;
const PROCESS_PARAMETERS_BYTES = 0x3f8;
const MAX_ENV_BYTES = 0x400000;

// A single-executable server resolves packages on disk only through `require`.
const requireForFfi = NodeModule.createRequire(import.meta.url);

export interface WindowsProcessEnvironment {
  /** The variable's value, or null when the process does not have it. */
  readonly value: string | null;
  readonly workingDirectory: string | null;
}

/** Lazily loads `ffi-rs` and opens kernel32/ntdll on first use; returns null if unavailable. */
export const NativeBinding = Context.Reference<typeof import("ffi-rs") | null>(
  "t3-annotate/process/windowsProcessEnvironment/NativeBinding",
  {
    defaultValue: () => {
      try {
        const loaded = requireForFfi("ffi-rs") as typeof import("ffi-rs");
        loaded.open({ library: KERNEL32, path: "kernel32.dll" });
        loaded.open({ library: NTDLL, path: "ntdll.dll" });
        return loaded;
      } catch {
        return null;
      }
    },
  },
);

/** Reads `pids` directly from each 64-bit process PEB via FFI; returns null if FFI cannot run. */
export const readNativeWindowsProcessEnvironments = (
  loaded: typeof import("ffi-rs"),
  pids: ReadonlyArray<number>,
  variable: string,
): ReadonlyMap<number, WindowsProcessEnvironment> | null => {
  try {
    const { DataType, load } = loaded;
    const infoBuf = Buffer.alloc(PROCESS_BASIC_INFORMATION_BYTES);
    const retBuf = Buffer.alloc(4);
    const pebBuf = Buffer.alloc(8);
    const paramsBuf = Buffer.alloc(PROCESS_PARAMETERS_BYTES);
    const readOut = Buffer.alloc(8);
    const prefix = `${variable.toLowerCase()}=`;

    const readInto = (handle: bigint, address: bigint, target: Buffer): boolean => {
      if (address === 0n || target.length === 0) return false;
      readOut.fill(0);
      const ok = load({
        library: KERNEL32,
        funcName: "ReadProcessMemory",
        retType: DataType.I32,
        paramsType: [
          DataType.BigInt,
          DataType.BigInt,
          DataType.U8Array,
          DataType.BigInt,
          DataType.U8Array,
        ],
        paramsValue: [handle, address, target, BigInt(target.length), readOut],
      }) as number;
      return ok !== 0 && readOut.readBigUInt64LE(0) === BigInt(target.length);
    };

    const processes = new Map<number, WindowsProcessEnvironment>();
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 0 || processes.has(pid)) continue;
      const handle = load({
        library: KERNEL32,
        funcName: "OpenProcess",
        retType: DataType.BigInt,
        paramsType: [DataType.U32, DataType.I32, DataType.U32],
        paramsValue: [PROCESS_QUERY_INFORMATION_VM_READ, 0, pid],
      }) as bigint;
      if (handle === 0n || handle === -1n || handle === 0xffffffffffffffffn) continue;
      try {
        const status = load({
          library: NTDLL,
          funcName: "NtQueryInformationProcess",
          retType: DataType.I32,
          paramsType: [
            DataType.BigInt,
            DataType.I32,
            DataType.U8Array,
            DataType.U32,
            DataType.U8Array,
          ],
          paramsValue: [handle, 0, infoBuf, PROCESS_BASIC_INFORMATION_BYTES, retBuf],
        }) as number;
        if (status !== 0) continue;
        const pebAddress = infoBuf.readBigUInt64LE(8);
        if (pebAddress === 0n || !readInto(handle, pebAddress + 0x20n, pebBuf)) continue;
        const paramsAddress = pebBuf.readBigUInt64LE(0);
        if (paramsAddress === 0n || !readInto(handle, paramsAddress, paramsBuf)) continue;
        const directoryLength = paramsBuf.readUInt16LE(0x38);
        const directoryAddress = paramsBuf.readBigUInt64LE(0x40);
        const envAddress = paramsBuf.readBigUInt64LE(0x80);
        const envSizeBig = paramsBuf.readBigInt64LE(0x3f0);
        if (envSizeBig <= 0n || envSizeBig > BigInt(MAX_ENV_BYTES)) continue;
        const directoryBuf = Buffer.alloc(directoryLength);
        const hasDirectory = readInto(handle, directoryAddress, directoryBuf);
        const envBuf = Buffer.allocUnsafe(Number(envSizeBig));
        if (!readInto(handle, envAddress, envBuf)) continue;
        let value: string | null = null;
        for (const entry of envBuf.toString("utf16le").split("\0")) {
          if (entry.length === 0) break;
          if (
            entry.length >= prefix.length &&
            entry.slice(0, prefix.length).toLowerCase() === prefix
          ) {
            value = entry.slice(prefix.length);
            break;
          }
        }
        processes.set(pid, {
          value,
          workingDirectory: hasDirectory ? directoryBuf.toString("utf16le") : null,
        });
      } finally {
        load({
          library: KERNEL32,
          funcName: "CloseHandle",
          retType: DataType.I32,
          paramsType: [DataType.BigInt],
          paramsValue: [handle],
        });
      }
    }
    return processes;
  } catch {
    return null;
  }
};

// Windows exposes no other process's environment through WMI or a CLI, so this reads it from the
// process's PEB, which is what Process Explorer does. x64 offsets; WOW64 processes still carry an
// x64 PEB. A process this user cannot open (another user's, protected) is left out.
const script = (pids: ReadonlyArray<number>, variable: string) => `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class T3ProcessEnvironment {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, IntPtr[] info, int length, out int returned);
  static byte[] Read(IntPtr handle, IntPtr address, long size) {
    var buffer = new byte[size];
    IntPtr read;
    return ReadProcessMemory(handle, address, buffer, new IntPtr(size), out read) && read.ToInt64() == size ? buffer : null;
  }
  static string Field(string text) { return text.Replace('\\t', ' ').Replace('\\r', ' ').Replace('\\n', ' '); }
  public static string Describe(int pid, string name) {
    if (IntPtr.Size != 8) return null;
    var handle = OpenProcess(0x0410, false, pid);
    if (handle == IntPtr.Zero) return null;
    try {
      var info = new IntPtr[6];
      int returned;
      if (NtQueryInformationProcess(handle, 0, info, 48, out returned) != 0) return null;
      var peb = Read(handle, info[1] + 0x20, 8);
      if (peb == null) return null;
      var parameters = Read(handle, new IntPtr(BitConverter.ToInt64(peb, 0)), 0x3F8);
      if (parameters == null) return null;
      var directory = Read(handle, new IntPtr(BitConverter.ToInt64(parameters, 0x40)), BitConverter.ToUInt16(parameters, 0x38));
      var environmentSize = BitConverter.ToInt64(parameters, 0x3F0);
      if (directory == null || environmentSize <= 0 || environmentSize > 0x400000) return null;
      var environment = Read(handle, new IntPtr(BitConverter.ToInt64(parameters, 0x80)), environmentSize);
      if (environment == null) return null;
      string value = null;
      foreach (var entry in Encoding.Unicode.GetString(environment).Split('\\0')) {
        if (entry.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase)) { value = entry.Substring(name.Length + 1); break; }
      }
      return pid + "\\t" + (value == null ? "0\\t" : "1\\t" + Field(value)) + "\\t" + Encoding.Unicode.GetString(directory);
    } finally {
      CloseHandle(handle);
    }
  }
}
'@
foreach ($id in @(${pids.join(",")})) {
  $row = [T3ProcessEnvironment]::Describe($id, '${variable}')
  if ($row) { Write-Output $row }
}
`;

const encodePowerShell = (source: string) => Buffer.from(source, "utf16le").toString("base64");

/** Reads `pid\thas\tvalue\tworking folder` rows. */
const parseWindowsProcessEnvironments = (
  raw: string,
): ReadonlyMap<number, WindowsProcessEnvironment> => {
  const processes = new Map<number, WindowsProcessEnvironment>();
  for (const line of raw.split(/\r?\n/g)) {
    const [pid, has, value, workingDirectory] = line.split("\t");
    if (!/^\d+$/.test(pid ?? "")) continue;
    processes.set(Number(pid), {
      value: has === "1" ? (value ?? "") : null,
      workingDirectory: workingDirectory || null,
    });
  }
  return processes;
};

/** Each readable process's working folder and value of `variable`. */
export const queryWindowsProcessEnvironments = Effect.fn("windowsProcessEnvironment.query")(
  function* (pids: ReadonlyArray<number>, variable: string) {
    if (pids.length === 0) return new Map<number, WindowsProcessEnvironment>();
    const binding = yield* NativeBinding;
    if (binding !== null) {
      const native = yield* Effect.sync(() =>
        readNativeWindowsProcessEnvironments(binding, pids, variable),
      );
      if (native !== null) return native;
    }
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* spawner
      .string(
        ChildProcess.make(windowsPowerShellPath(yield* HostProcess.Environment), [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          encodePowerShell(script(pids, variable)),
        ]),
      )
      .pipe(Effect.timeout(QUERY_TIMEOUT));
    return parseWindowsProcessEnvironments(output);
  },
);
