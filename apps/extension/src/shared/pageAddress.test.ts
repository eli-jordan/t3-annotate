import { describe, expect, it } from "@effect/vitest";

import { withoutSecrets } from "./pageAddress.ts";

describe("withoutSecrets", () => {
  it("drops credentials and keeps the rest of the address", () => {
    expect(withoutSecrets("http://me:pw@localhost:5173/cart?tab=2&access_token=abc#step-2")).toBe(
      "http://localhost:5173/cart?tab=2#step-2",
    );
    expect(withoutSecrets("http://localhost:5173/#id_token=abc")).toBe("http://localhost:5173/");
  });
});
