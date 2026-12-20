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

/**
 * A DPoP session renews in the second half of its token's life. T3 Code ignores the token's own
 * expiry when renewing, so a lapsed token renews too, until the session goes unused for 30 days.
 */
export const renewalDue = (environment: Environment, now: number): boolean =>
  environment.tokenType === "DPoP" && now >= (environment.issuedAt + environment.expiresAt) / 2;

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
