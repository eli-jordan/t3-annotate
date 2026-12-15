import { DiscoveredLocalServer, DiscoveredLocalServerList, WS_METHODS } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";

export const BRIDGE_PORT = 47832;
export const BRIDGE_RPC_PATH = "/rpc";

export const LocalServerRepository = Schema.Struct({
  /** The checkout holding the working folder: the main one or a linked worktree. */
  worktreeRoot: Schema.String,
  mainCheckout: Schema.String,
  branch: Schema.NullOr(Schema.String),
});
export type LocalServerRepository = typeof LocalServerRepository.Type;

/** T3 Code's server list entry plus where the server runs, which is what matches it to a project. */
export const BridgeLocalServer = Schema.Struct({
  ...DiscoveredLocalServer.fields,
  workingDirectory: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(LocalServerRepository),
});
export type BridgeLocalServer = typeof BridgeLocalServer.Type;

export const BridgeLocalServerList = Schema.Struct({
  ...DiscoveredLocalServerList.fields,
  servers: Schema.Array(BridgeLocalServer),
});
export type BridgeLocalServerList = typeof BridgeLocalServerList.Type;

/**
 * T3 Code's method name and stream shape, so a T3 Code that reports working folders can replace
 * the bridge. The bridge sends one snapshot and ends the stream.
 */
export const BridgeRpcGroup = RpcGroup.make(
  Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
    payload: Schema.Struct({ configuredUrls: Schema.optional(Schema.Array(Schema.String)) }),
    success: BridgeLocalServerList,
    stream: true,
  }),
);
