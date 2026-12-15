#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const VendorManifest = Schema.Struct({
  repository: Schema.String,
  commit: Schema.String,
  paths: Schema.Array(Schema.String),
  ours: Schema.Array(Schema.String),
});

const decodeManifest = Schema.decodeEffect(Schema.fromJsonString(VendorManifest));

export class VendorGitError extends Schema.TaggedError<VendorGitError>()("VendorGitError", {
  command: Schema.String,
  exitCode: Schema.Number,
}) {
  override get message(): string {
    return `git ${this.command} exited with code ${this.exitCode}.`;
  }
}

export class VendorDriftError extends Schema.TaggedError<VendorDriftError>()("VendorDriftError", {
  commit: Schema.String,
  files: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `vendor/t3code differs from T3 Code at ${this.commit}:\n${this.files.join("\n")}`;
  }
}

const git = Effect.fn("syncT3Code.git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make("git", args, { cwd, stdout: "ignore", stderr: "inherit" }),
  );
  if (exitCode !== 0) {
    return yield* new VendorGitError({ command: args.join(" "), exitCode });
  }
});

/** Every file under `root`, as sorted forward-slash relative paths. */
const listFiles = Effect.fn("syncT3Code.listFiles")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(root, { recursive: true });
  const files = yield* Effect.filter(
    entries.filter((entry) => !/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(entry)),
    (entry) => fs.stat(path.join(root, entry)).pipe(Effect.map((info) => info.type === "File")),
    { concurrency: 16 },
  );
  return files.map((file) => file.replaceAll("\\", "/")).toSorted();
});

export const syncT3Code = Effect.fn("syncT3Code")(function* (options: {
  readonly check: boolean;
  readonly source: Option.Option<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vendorRoot = path.join(import.meta.dirname, "..", "vendor", "t3code");
  const manifest = yield* decodeManifest(
    yield* fs.readFileString(path.join(vendorRoot, "vendor.json")),
  );
  const source = Option.getOrElse(options.source, () => manifest.repository);

  const checkout = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-" });
  yield* git(checkout, ["init", "--quiet"]);
  yield* git(checkout, ["config", "core.autocrlf", "false"]);
  yield* git(checkout, ["config", "core.longpaths", "true"]);
  yield* git(checkout, [
    "sparse-checkout",
    "set",
    "--no-cone",
    ...manifest.paths.map((entry) => `/${entry}`),
    "!*.test.ts",
  ]);
  yield* git(checkout, ["remote", "add", "origin", source]);
  yield* git(checkout, [
    "fetch",
    "--quiet",
    "--depth=1",
    "--filter=blob:none",
    "origin",
    manifest.commit,
  ]);
  yield* git(checkout, ["checkout", "--quiet", "FETCH_HEAD"]);

  const upstream = yield* listFiles(checkout);
  const vendored = (yield* listFiles(vendorRoot)).filter((file) => !manifest.ours.includes(file));

  if (options.check) {
    const changed = yield* Effect.filter(
      upstream,
      (file) =>
        vendored.includes(file)
          ? Effect.zipWith(
              fs.readFileString(path.join(checkout, file)),
              fs.readFileString(path.join(vendorRoot, file)),
              (theirs, ours) => theirs !== ours,
            )
          : Effect.succeed(true),
      { concurrency: 16 },
    );
    const files = [...changed, ...vendored.filter((file) => !upstream.includes(file))];
    if (files.length > 0) return yield* new VendorDriftError({ commit: manifest.commit, files });
    return yield* Console.log(`${upstream.length} files match T3 Code at ${manifest.commit}.`);
  }

  yield* Effect.forEach(vendored, (file) => fs.remove(path.join(vendorRoot, file)), {
    concurrency: 16,
    discard: true,
  });
  yield* Effect.forEach(
    upstream,
    Effect.fnUntraced(function* (file) {
      const target = path.join(vendorRoot, file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.copyFile(path.join(checkout, file), target);
    }),
    { concurrency: 16, discard: true },
  );
  yield* Console.log(`Copied ${upstream.length} files from T3 Code at ${manifest.commit}.`);
}, Effect.scoped);

const command = Command.make(
  "sync-t3code",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Fail if the vendored files differ, without changing them."),
      Flag.withDefault(false),
    ),
    source: Flag.String("source").pipe(
      Flag.withDescription("Fetch from this clone instead of GitHub."),
      Flag.optional,
    ),
  },
  syncT3Code,
).pipe(Command.withDescription("Copy the vendored T3 Code files from the recorded commit."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
