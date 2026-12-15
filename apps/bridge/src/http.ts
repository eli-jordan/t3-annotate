import { WS_METHODS } from "@t3tools/contracts";
import { BRIDGE_RPC_PATH, BridgeRpcGroup } from "@t3-annotate/protocol/bridge";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import * as PortScanner from "./PortScanner.ts";

const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Browsers send Origin with every POST, so a web page cannot pass as an extension. A request
 * without one is a local program, or the extension through T3 Code's tunnel. Checking Host stops a
 * page that points its own domain name at 127.0.0.1.
 */
export const isAllowedRequest = (request: {
  readonly peer: string | undefined;
  readonly host: string | undefined;
  readonly origin: string | undefined;
}): boolean =>
  request.peer !== undefined &&
  LOOPBACK_PEERS.has(request.peer) &&
  LOOPBACK_NAMES.has(request.host?.replace(/:\d+$/, "") ?? "") &&
  (request.origin === undefined || /^chrome-extension:\/\/[a-p]{32}$/.test(request.origin));

const layerGuard = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const allowed = isAllowedRequest({
        peer: Option.getOrUndefined(request.remoteAddress),
        host: request.headers.host,
        origin: request.headers.origin,
      });
      return allowed ? yield* httpEffect : HttpServerResponse.empty({ status: 403 });
    }),
  { global: true },
);

const layerHandlers = BridgeRpcGroup.toLayer(
  Effect.gen(function* () {
    const scanner = yield* PortScanner.PortScanner;
    return {
      [WS_METHODS.subscribeDiscoveredLocalServers]: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            const servers = yield* scanner.scan;
            return { servers, scannedAt: DateTime.formatIso(yield* DateTime.now) };
          }),
        ),
    };
  }),
);

export const layerRoutes = RpcServer.layerHttp({
  group: BridgeRpcGroup,
  path: BRIDGE_RPC_PATH,
  protocol: "http",
}).pipe(
  Layer.provide(layerHandlers),
  Layer.provide(RpcSerialization.layerNdjson),
  Layer.provide(layerGuard),
);
