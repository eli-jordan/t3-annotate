import { assert, describe, it } from "@effect/vitest";

import { readReactSource, type ReactFiber } from "./reactSource.ts";

const stack = (...urls: ReadonlyArray<string>) => ({
  stack: ["Error: react-stack-top-frame", ...urls.map((url) => `    at render (${url})`)].join(
    "\n",
  ),
});

describe("readReactSource", () => {
  it("names the component and its files, not React's or a dependency's", () => {
    const fiber: ReactFiber = {
      type: "button",
      _debugOwner: { type: { name: "BuyButton" } },
      _debugStack: stack(
        "http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:2:3",
        "http://localhost:5173/src/BuyButton.jsx?t=9:6:25",
      ),
      return: {
        type: { name: "BuyButton" },
        _debugOwner: { type: { name: "App" } },
        _debugStack: stack("webpack-internal:///(app-pages-browser)/./src/App.js:12:3"),
      },
    };
    const frame = { lineNumber: null, columnNumber: null };
    assert.deepStrictEqual(readReactSource(fiber), {
      componentName: "BuyButton",
      stack: [
        { ...frame, functionName: "BuyButton", fileName: "/src/BuyButton.jsx" },
        { ...frame, functionName: "App", fileName: "/src/App.js" },
      ],
    });
  });

  it("does not present a built bundle as a source file", () => {
    const fiber = { type: "a", _debugStack: stack("http://localhost:3000/assets/index-a1.js:1:2") };
    assert.deepStrictEqual(readReactSource(fiber), { componentName: null, stack: [] });
  });
});
