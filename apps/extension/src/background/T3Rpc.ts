import {
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2RpcSchemas,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

// Requests use T3 Code's own schemas. Results name only the fields read here, so a newer server
// that adds a field, an enum member or an error does not break the extension.

/** Any T3 Code RPC error: every one is a tagged object, and most carry a message. */
const RpcFailure = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
});
export type RpcFailure = typeof RpcFailure.Type;

/** Passed back to T3 Code as received, so it is not narrowed. */
export const ModelSelectionJson = Schema.Record(Schema.String, Schema.Json);

const ServerConfigView = Schema.Struct({
  settings: Schema.Struct({
    defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelectionJson)),
    defaultRuntimeMode: Schema.optionalKey(Schema.String),
  }),
});

const LaunchThread = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: Schema.Struct({ threadId: Schema.String }),
  error: RpcFailure,
});

const DispatchCommand = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: Schema.Unknown,
  error: RpcFailure,
});

const CreateUploadUrl = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: RpcFailure,
});

const DeleteAttachment = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  success: Schema.Unknown,
  error: RpcFailure,
});

const GetConfig = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfigView,
  error: RpcFailure,
});

export const T3RpcGroup = RpcGroup.make(
  LaunchThread,
  DispatchCommand,
  CreateUploadUrl,
  DeleteAttachment,
  GetConfig,
);
