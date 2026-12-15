import { WS_METHODS } from "@t3tools/contracts";
import {
  BRIDGE_PORT,
  BRIDGE_RPC_PATH,
  type BridgeLocalServer,
  BridgeRpcGroup,
} from "@t3-annotate/protocol/bridge";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";

import type { Environment } from "../shared/Environment.ts";
import { isLocalHostname } from "../shared/pageAddress.ts";
import * as T3Client from "./T3Client.ts";
import * as TunnelHttpClient from "./TunnelHttpClient.ts";

export const BRIDGE_COMMAND = "npx github:eli-jordan/t3-annotate#helper";
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}${BRIDGE_RPC_PATH}`;
const BRIDGE_TIMEOUT = "8 seconds";

export class BridgeUnavailableError extends Schema.TaggedError<BridgeUnavailableError>()(
  "BridgeUnavailableError",
  { label: Schema.NullOr(Schema.String), cause: Schema.Defect() },
) {
  override get message(): string {
    const where = this.label === null ? "on this computer" : `on ${this.label}`;
    return `The t3-annotate helper isn't running ${where}. Start it there with this command and leave it open:`;
  }
}

export class BridgeClient extends Context.Service<
  BridgeClient,
  {
    /**
     * The server behind `page`, or null when the bridge runs but can't say. The bridge beside a
     * page on localhost is local; any other page's is on the T3 Code machine.
     */
    readonly findServer: (
      environment: Environment,
      page: URL,
    ) => Effect.Effect<BridgeLocalServer | null, BridgeUnavailableError | T3Client.T3ClientError>;
  }
>()("@t3-annotate/extension/background/BridgeClient") {}

const pagePort = (page: URL): number =>
  page.port === "" ? (page.protocol === "https:" ? 443 : 80) : Number(page.port);

const make = Effect.gen(function* () {
  const fetchClient = yield* HttpClient.HttpClient;
  const t3 = yield* T3Client.T3Client;

  const listServers = Effect.fn("BridgeClient.listServers")(function* (
    http: HttpClient.HttpClient,
    label: string | null,
  ) {
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolHttp({ url: BRIDGE_URL }).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        Layer.provide(RpcSerialization.layerNdjson),
      ),
    );
    const client = yield* RpcClient.make(BridgeRpcGroup).pipe(Effect.provideContext(protocol));
    const snapshot = yield* client[WS_METHODS.subscribeDiscoveredLocalServers]({}).pipe(
      Stream.runHead,
      Effect.timeout(BRIDGE_TIMEOUT),
      Effect.mapError((cause) => new BridgeUnavailableError({ label, cause })),
    );
    return Option.isSome(snapshot) ? snapshot.value.servers : [];
  }, Effect.scoped);

  const findServer: BridgeClient["Service"]["findServer"] = Effect.fn("BridgeClient.findServer")(
    function* (environment, page) {
      const localPage = isLocalHostname(page.hostname);
      const servers =
        !localPage && T3Client.isRemote(environment.httpBaseUrl)
          ? yield* listServers(
              TunnelHttpClient.make(yield* t3.tunnelUrl(environment, BRIDGE_PORT)),
              environment.label,
            )
          : yield* listServers(fetchClient, null);
      // Another host's port says nothing about what listens on that port here.
      const sameMachine = localPage || page.hostname === new URL(environment.httpBaseUrl).hostname;
      const port = pagePort(page);
      return (sameMachine && servers.find((server) => server.port === port)) || null;
    },
  );

  return BridgeClient.of({ findServer });
});

export const layer = Layer.effect(BridgeClient, make).pipe(Layer.provide(FetchHttpClient.layer));
