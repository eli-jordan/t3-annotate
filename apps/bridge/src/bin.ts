#!/usr/bin/env node

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BRIDGE_PORT } from "@t3-annotate/protocol/bridge";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { HttpRouter } from "effect/http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes createServer.
import * as NodeHttp from "node:http";

import packageJson from "../package.json" with { type: "json" };
import { layerRoutes } from "./http.ts";
import * as PortScanner from "./PortScanner.ts";
import * as Repository from "./Repository.ts";

export class BridgeListenError extends Schema.TaggedError<BridgeListenError>()(
  "BridgeListenError",
  { port: Schema.Number, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not listen on 127.0.0.1:${this.port}. t3-annotate may already be running.`;
  }
}

const serve = Effect.fn("serve")(function* ({ port }: { readonly port: number }) {
  yield* HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provide(PortScanner.layer.pipe(Layer.provide(Repository.layer))),
    Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port })),
    Layer.build,
    Effect.mapError((cause) => new BridgeListenError({ port, cause })),
  );
  yield* Console.log(
    `t3-annotate is running on 127.0.0.1:${port}. Leave it open while you annotate; press Ctrl+C to stop.`,
  );
  return yield* Effect.never;
}, Effect.scoped);

const command = Command.make(
  "t3-annotate",
  {
    port: Flag.Int("port").pipe(
      Flag.withDescription("Loopback port. The extension only looks for the default."),
      Flag.withDefault(BRIDGE_PORT),
    ),
  },
  serve,
).pipe(
  Command.withDescription(
    "Tells the t3-annotate Chrome extension which folder and T3 Code thread a local server belongs to.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: packageJson.version }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
