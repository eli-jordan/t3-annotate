#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { build, type InlineConfig } from "vite";

const CHROME_TARGET = "chrome126";

export class ExtensionBuildError extends Schema.TaggedError<ExtensionBuildError>()(
  "ExtensionBuildError",
  { entry: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Building ${this.entry} failed.`;
  }
}

export const buildExtension = Effect.fn("buildExtension")(function* (options: {
  readonly outDir: string;
}) {
  const path = yield* Path.Path;
  const root = path.join(import.meta.dirname, "..");
  const vendor = path.join(root, "../../vendor/t3code");
  const preview = path.join(vendor, "apps/desktop/src/preview");
  const reactGrab = yield* path.fromFileUrl(new URL(import.meta.resolve("react-grab/primitives")));
  const outDir = path.resolve(root, options.outDir);

  const fileSystem = yield* FileSystem.FileSystem;

  const run = (entry: string, config: InlineConfig) =>
    Effect.tryPromise({
      try: () => build({ root, configFile: false, logLevel: "warn", ...config }),
      catch: (cause) => new ExtensionBuildError({ entry, cause }),
    });

  yield* run("service worker and popup", {
    // A dependency's browser build needs `document`, which a service worker lacks.
    resolve: { conditions: ["worker", "module", "browser", "production"] },
    build: {
      outDir,
      emptyOutDir: true,
      target: CHROME_TARGET,
      modulePreload: false,
      chunkSizeWarningLimit: 1_000,
      license: { fileName: "licenses/service-worker.md" },
      rolldownOptions: {
        input: {
          popup: path.join(root, "popup.html"),
          connections: path.join(root, "connections.html"),
          "service-worker": path.join(root, "src/background/service-worker.ts"),
        },
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "chunks/[name]-[hash].js",
          assetFileNames: "assets/[name][extname]",
        },
      },
    },
  });

  // Chrome loads content scripts as classic scripts, so each is one self-contained file.
  yield* Effect.forEach(["content", "page-world"], (entry) =>
    run(entry, {
      publicDir: false,
      resolve: {
        alias: [
          { find: "#t3code/PickPreload", replacement: path.join(preview, "PickPreload.ts") },
          { find: "#t3code/PageWorld", replacement: path.join(preview, "PageWorld.ts") },
          { find: "#t3code/GuestProtocol", replacement: path.join(preview, "GuestProtocol.ts") },
          {
            find: "#t3code/AnnotationStyles",
            replacement: path.join(preview, "AnnotationStyles.generated.ts"),
          },
          // Copied files sit outside any package, so their own imports need a location.
          {
            find: /^@t3tools\/shared\/(.+)$/,
            replacement: `${path.join(vendor, "packages/shared/src")}/$1.ts`,
          },
          { find: "react-grab/primitives", replacement: reactGrab },
          // T3 Code's picker runs unchanged: only what Electron gives it is replaced.
          { find: /^electron$/, replacement: path.join(root, "src/content/electron.ts") },
          {
            find: /^\.\/PageWorldBridge\.ts$/,
            replacement: path.join(root, "src/content/PageWorldBridge.ts"),
          },
        ],
      },
      build: {
        outDir,
        emptyOutDir: false,
        chunkSizeWarningLimit: 1_000,
        license: { fileName: `licenses/${entry}.md` },
        target: CHROME_TARGET,
        rolldownOptions: {
          input: path.join(root, `src/content/${entry}.ts`),
          output: { format: "iife", entryFileNames: `${entry}.js` },
        },
      },
    }),
  );
  yield* fileSystem.copyFile(path.join(root, "../../LICENSE"), path.join(outDir, "LICENSE"));
});

const command = Command.make(
  "build",
  {
    outDir: Flag.String("out-dir").pipe(
      Flag.withDescription("Where to write the unpacked extension, relative to apps/extension."),
      Flag.withDefault("dist"),
    ),
  },
  buildExtension,
).pipe(Command.withDescription("Build the Chrome extension."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
