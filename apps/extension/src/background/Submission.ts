import {
  ChatAttachmentId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  ModelSelection,
  ORCHESTRATION_V2_WS_METHODS,
  type PreviewAnnotationPayload,
  ProjectId,
  RuntimeMode,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Base64 from "effect/encoding/Base64";

import type { Environment } from "../shared/Environment.ts";
import { annotationMessage, messageTitle, screenshotName } from "./AnnotationContext.ts";
import type { ProjectView, ShellView } from "./Shell.ts";
import * as T3Client from "./T3Client.ts";

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const SEND_TIMEOUT = "60 seconds";

export class ModelMissingError extends Schema.TaggedError<ModelMissingError>()(
  "ModelMissingError",
  { project: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `${this.project} has no model yet. Start one thread in it from T3 Code, or choose a default model, then retry.`;
  }
}

export class ScreenshotUnreadableError extends Schema.TaggedError<ScreenshotUnreadableError>()(
  "ScreenshotUnreadableError",
  { annotationId: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "A screenshot could not be read. Remove that attachment and mark it again.";
  }
}

/** Where a request goes: an existing thread, or a new one in a project's checkout. */
export type SubmissionTarget =
  | { readonly type: "thread"; readonly threadId: string }
  | {
      readonly type: "new-thread";
      readonly project: ProjectView;
      /** Null for the project's own folder. */
      readonly worktreePath: string | null;
    };

export interface SubmissionInput {
  readonly environment: Environment;
  readonly shell: ShellView;
  readonly target: SubmissionTarget;
  /** Names the command, the message and any new thread, so T3 Code runs a retry only once. */
  readonly requestId: string;
  readonly comment: string;
  readonly annotations: ReadonlyArray<PreviewAnnotationPayload>;
}

export class Submission extends Context.Service<
  Submission,
  {
    readonly send: (
      input: SubmissionInput,
    ) => Effect.Effect<
      { readonly threadId: string },
      T3Client.T3ClientError | ModelMissingError | ScreenshotUnreadableError
    >;
  }
>()("@t3-annotate/extension/background/Submission") {}

const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const decodeRuntimeMode = Schema.decodeUnknownEffect(RuntimeMode);

const make = Effect.gen(function* () {
  const client = yield* T3Client.T3Client;

  const send: Submission["Service"]["send"] = Effect.fn("Submission.send")(
    function* (input) {
      const { environment, requestId } = input;
      const rpc = yield* client.rpc(environment);
      const rejected = (operation: string) => (cause: { readonly message?: string | undefined }) =>
        new T3Client.EnvironmentRejectedError({
          label: environment.label,
          operation,
          detail: cause.message,
        });

      /** Pending until a message claims it; T3 Code is told to drop it when the send fails. */
      const uploadScreenshot = Effect.fn("Submission.uploadScreenshot")(function* (
        annotation: PreviewAnnotationPayload,
      ) {
        if (annotation.screenshot === null) return { annotation, screenshot: undefined };
        const bytes = yield* Effect.fromResult(
          Base64.decode(annotation.screenshot.dataUrl.slice(PNG_DATA_URL_PREFIX.length)),
        ).pipe(
          Effect.mapError(
            (cause) => new ScreenshotUnreadableError({ annotationId: annotation.id, cause }),
          ),
        );
        const image = {
          type: "image" as const,
          name: screenshotName(annotation.id),
          mimeType: "image/png" as const,
          sizeBytes: bytes.byteLength,
        };
        const operation = "store the screenshot";
        const upload = yield* rpc[WS_METHODS.attachmentsCreateUploadUrl](image).pipe(
          Effect.mapError(rejected(operation)),
        );
        yield* Effect.addFinalizer((exit) =>
          exit._tag === "Success"
            ? Effect.void
            : Effect.ignore(
                rpc[WS_METHODS.attachmentsDelete]({ attachmentId: upload.attachmentId }),
              ),
        );
        yield* client.upload(environment, {
          relativeUrl: upload.relativeUrl,
          mimeType: image.mimeType,
          bytes,
        });
        return {
          annotation,
          screenshot: { ...image, id: ChatAttachmentId.make(upload.attachmentId) },
        };
      });

      const resolveModel = Effect.fn("Submission.resolveModel")(function* (project: ProjectView) {
        const { settings } = yield* rpc[WS_METHODS.serverGetConfig]({}).pipe(
          Effect.mapError(rejected("read its settings")),
        );
        const latest = input.shell.threads
          .filter((thread) => thread.projectId === project.id)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        const selection =
          project.defaultModelSelection ?? settings.defaultModelSelection ?? latest?.modelSelection;
        const modelSelection = yield* decodeModelSelection(selection).pipe(
          Effect.mapError((cause) => new ModelMissingError({ project: project.title, cause })),
        );
        const runtimeMode = yield* decodeRuntimeMode(settings.defaultRuntimeMode).pipe(
          Effect.orElseSucceed(() => DEFAULT_RUNTIME_MODE),
        );
        return { modelSelection, runtimeMode };
      });

      const model =
        input.target.type === "new-thread" ? yield* resolveModel(input.target.project) : null;
      const items = yield* Effect.forEach(input.annotations, uploadScreenshot, { concurrency: 3 });
      const message = {
        messageId: MessageId.make(`message:${requestId}`),
        ...annotationMessage(input.comment, items),
      };
      const commandId = CommandId.make(`t3-annotate:${requestId}`);

      if (input.target.type === "thread") {
        const threadId = input.target.threadId;
        yield* rpc[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId,
          threadId: ThreadId.make(threadId),
          ...message,
          // T3 Code's setting decides whether a running thread is steered or queued.
          deliveryIntent: "auto",
          dispatchMode: { type: "start_immediately" },
        }).pipe(Effect.mapError(rejected("take the request")));
        return { threadId };
      }

      const { project, worktreePath } = input.target;
      const [first] = input.annotations;
      const launched = yield* rpc[ORCHESTRATION_V2_WS_METHODS.launchThread]({
        commandId,
        creationSource: "web",
        // Required: T3 Code claims the uploads by thread id.
        threadId: ThreadId.make(requestId),
        projectId: ProjectId.make(project.id),
        title: first === undefined ? "Annotation" : messageTitle(input.comment, first),
        generateTitle: true,
        modelSelection: model!.modelSelection,
        runtimeMode: model!.runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy:
          worktreePath === null ? { type: "root" } : { type: "existing_worktree", worktreePath },
        initialMessage: message,
      }).pipe(Effect.mapError(rejected("start a thread")));
      return { threadId: launched.threadId };
    },
    (effect, { environment }) =>
      effect.pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: SEND_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new T3Client.EnvironmentUnreachableError({
                label: environment.label,
                cause: `No answer in ${SEND_TIMEOUT}.`,
              }),
            ),
        }),
      ),
  );

  return Submission.of({ send });
});

export const layer = Layer.effect(Submission, make);
