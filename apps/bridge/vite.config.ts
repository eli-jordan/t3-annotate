import { defineConfig } from "vite-plus";

// Everything but the native library is bundled, so `npx t3-annotate` installs little.
export default defineConfig({
  ssr: { noExternal: true, external: ["ffi-rs"] },
  build: {
    ssr: "src/bin.ts",
    target: "node22",
    license: { fileName: "THIRD_PARTY_LICENSES.md" },
    rolldownOptions: { output: { entryFileNames: "bin.mjs", chunkFileNames: "[name]-[hash].mjs" } },
  },
});
