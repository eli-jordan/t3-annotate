import * as Schema from "effect/Schema";

/** A T3 Code server this browser is paired with. */
export const Environment = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  httpBaseUrl: Schema.String,
  accessToken: Schema.String,
  tokenType: Schema.Literals(["Bearer", "DPoP"]),
  scopes: Schema.Array(Schema.String),
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
});
export type Environment = typeof Environment.Type;

/** What the popup and the dialog may see: everything but the credentials. */
export interface EnvironmentSummary {
  readonly environmentId: string;
  readonly label: string;
  readonly host: string;
}

export const summarize = (environment: Environment): EnvironmentSummary => ({
  environmentId: environment.environmentId,
  label: environment.label,
  host: new URL(environment.httpBaseUrl).host,
});
