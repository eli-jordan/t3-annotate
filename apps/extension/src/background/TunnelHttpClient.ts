import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { HttpClientError, TransportError } from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const HEADER_END = "\r\n\r\n";

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> => {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined;
};

const indexOf = (bytes: Uint8Array, text: string, from = 0): number => {
  const codes = [...text].map((char) => char.charCodeAt(0));
  for (let index = from; index <= bytes.length - codes.length; index += 1) {
    if (codes.every((code, offset) => bytes[index + offset] === code)) return index;
  }
  return -1;
};

const decodeChunked = (body: Uint8Array): Uint8Array<ArrayBuffer> => {
  const chunks: Array<Uint8Array> = [];
  let offset = 0;
  while (true) {
    const lineEnd = indexOf(body, "\r\n", offset);
    const size =
      lineEnd < 0
        ? Number.NaN
        : Number.parseInt(new TextDecoder().decode(body.subarray(offset, lineEnd)), 16);
    const start = lineEnd + 2;
    if (Number.isNaN(size) || start + size > body.length) {
      throw new Error("The response ended inside a chunk.");
    }
    if (size === 0) return concat(chunks);
    chunks.push(body.subarray(start, start + size));
    offset = start + size + 2;
  }
};

/** Reads a whole HTTP/1.1 response sent with `Connection: close`. */
export const parseHttpResponse = (bytes: Uint8Array): Response => {
  const end = indexOf(bytes, HEADER_END);
  if (end < 0) throw new Error("The connection closed before a response arrived.");
  const [statusLine = "", ...lines] = new TextDecoder()
    .decode(bytes.subarray(0, end))
    .split("\r\n");
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1]);
  const headers = new Headers(
    lines.map((line): [string, string] => {
      const colon = line.indexOf(":");
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    }),
  );
  const body = bytes.subarray(end + HEADER_END.length);
  return new Response(
    headers.get("transfer-encoding") === "chunked" ? decodeChunked(body) : new Uint8Array(body),
    { status, headers },
  );
};

const exchange = (tunnelUrl: string, request: Uint8Array<ArrayBuffer>, signal: AbortSignal) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const socket = new WebSocket(tunnelUrl);
    const received: Array<Uint8Array> = [];
    let opened = false;
    socket.binaryType = "arraybuffer";
    signal.addEventListener("abort", () => socket.close());
    socket.addEventListener("open", () => {
      opened = true;
      socket.send(request);
    });
    socket.addEventListener("message", (event: MessageEvent<ArrayBuffer>) => {
      received.push(new Uint8Array(event.data));
    });
    socket.addEventListener("close", () => {
      if (opened) resolve(concat(received));
      // Browsers hide why a WebSocket was refused: no listener, or the tunnel is switched off.
      else reject(new Error("T3 Code did not open a tunnel to that port."));
    });
  });

/** HTTP over T3 Code's preview tunnel, which carries raw TCP to a loopback port on its machine. */
export const make = (tunnelUrl: string): HttpClient.HttpClient =>
  HttpClient.make((request, url, signal) =>
    Effect.gen(function* () {
      const web = yield* HttpClientRequest.toWeb(request);
      const response = yield* Effect.tryPromise({
        try: async () => {
          const body = new Uint8Array(await web.arrayBuffer());
          const head = [
            `${web.method} ${url.pathname}${url.search} HTTP/1.1`,
            `host: ${url.host}`,
            "connection: close",
            `content-length: ${body.byteLength}`,
            ...[...web.headers].map(([name, value]) => `${name}: ${value}`),
          ].join("\r\n");
          const bytes = concat([new TextEncoder().encode(head + HEADER_END), body]);
          return parseHttpResponse(await exchange(tunnelUrl, bytes, signal));
        },
        catch: (cause) => new TransportError({ request, cause }),
      });
      return HttpClientResponse.fromWeb(request, response);
    }).pipe(
      Effect.mapError(
        (cause) => new HttpClientError({ reason: new TransportError({ request, cause }) }),
      ),
    ),
  );
