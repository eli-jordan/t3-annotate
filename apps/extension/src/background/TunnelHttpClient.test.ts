import { describe, expect, it } from "@effect/vitest";

import { parseHttpResponse } from "./TunnelHttpClient.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("parseHttpResponse", () => {
  it("joins a chunked body split inside a character", async () => {
    const head = bytes("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
    const [first, second] = [...bytes("é")];
    const body = [
      ...bytes("1\r\n"),
      first!,
      ...bytes("\r\n1\r\n"),
      second!,
      ...bytes("\r\n0\r\n\r\n"),
    ];
    const response = parseHttpResponse(new Uint8Array([...head, ...body]));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("é");
  });

  it("rejects a response cut off part way", () => {
    expect(() => parseHttpResponse(bytes("HTTP/1.1 200 OK\r\n"))).toThrow("before a response");
    const cut = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\nabc";
    expect(() => parseHttpResponse(bytes(cut))).toThrow("inside a chunk");
  });
});
