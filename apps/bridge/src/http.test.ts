import { describe, expect, it } from "@effect/vitest";

import { isAllowedRequest } from "./http.ts";

const local = { peer: "127.0.0.1", host: "127.0.0.1:47832", origin: undefined };
const extension = `chrome-extension://${"a".repeat(32)}`;

describe("isAllowedRequest", () => {
  it("answers the extension and local programs", () => {
    expect(isAllowedRequest(local)).toBe(true);
    expect(isAllowedRequest({ ...local, origin: extension })).toBe(true);
    expect(isAllowedRequest({ ...local, peer: "::ffff:127.0.0.1", host: "localhost" })).toBe(true);
  });

  it("refuses web pages, even ones on localhost", () => {
    expect(isAllowedRequest({ ...local, origin: "https://example.com" })).toBe(false);
    expect(isAllowedRequest({ ...local, origin: "http://localhost:5173" })).toBe(false);
    expect(isAllowedRequest({ ...local, origin: "null" })).toBe(false);
  });

  it("refuses a domain name pointed at this machine", () => {
    expect(isAllowedRequest({ ...local, host: "attacker.example:47832" })).toBe(false);
    expect(isAllowedRequest({ ...local, host: undefined })).toBe(false);
  });

  it("refuses other machines", () => {
    expect(isAllowedRequest({ ...local, peer: "192.168.1.20" })).toBe(false);
    expect(isAllowedRequest({ ...local, peer: undefined })).toBe(false);
  });
});
