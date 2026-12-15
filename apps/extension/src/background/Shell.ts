import * as Schema from "effect/Schema";

import { ModelSelectionJson } from "./T3Rpc.ts";

const NullableString = Schema.optionalKey(Schema.NullOr(Schema.String));

// The fields read from T3 Code's shell snapshot. See the note in T3Rpc.ts.
export const ProjectView = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.String,
  defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelectionJson)),
  archivedAt: NullableString,
});
export type ProjectView = typeof ProjectView.Type;

export const ThreadView = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  updatedAt: Schema.String,
  worktreePath: NullableString,
  modelSelection: ModelSelectionJson,
  activeRunId: NullableString,
  settledOverride: NullableString,
  settledAt: NullableString,
  snoozedUntil: NullableString,
  deletedAt: NullableString,
  delegatedFrom: Schema.optionalKey(Schema.Unknown),
  lineage: Schema.Struct({
    relationshipToParent: NullableString,
    sideChat: Schema.optionalKey(Schema.Boolean),
    workflowStep: Schema.optionalKey(Schema.Boolean),
  }),
});
export type ThreadView = typeof ThreadView.Type;

export const ShellView = Schema.Struct({
  projects: Schema.Array(ProjectView),
  threads: Schema.Array(ThreadView),
});
export type ShellView = typeof ShellView.Type;
