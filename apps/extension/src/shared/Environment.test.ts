import { describe, expect, it } from "@effect/vitest";

import { type Environment, renewalDue } from "./Environment.ts";

const session = (tokenType: Environment["tokenType"]): Environment => ({
  environmentId: "env",
  label: "T3 Code",
  httpBaseUrl: "http://localhost:3773",
  accessToken: "token",
  tokenType,
  scopes: [],
  issuedAt: 1_000,
  expiresAt: 3_000,
});

describe("renewalDue", () => {
  it("waits for the second half of a DPoP session", () => {
    expect(renewalDue(session("DPoP"), 1_999)).toBe(false);
    expect(renewalDue(session("DPoP"), 2_000)).toBe(true);
  });

  it("renews a DPoP session that lapsed while the browser was idle", () => {
    expect(renewalDue(session("DPoP"), 10_000)).toBe(true);
  });

  it("never renews a bearer session", () => {
    expect(renewalDue(session("Bearer"), 10_000)).toBe(false);
  });
});
