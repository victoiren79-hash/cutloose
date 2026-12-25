import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// `CUTLOOSE_STANDALONE=1` is used only by the hosted-showcase staging script
// (scripts/build-hosted.ts); normal local builds keep `next start` semantics.
const standalone = process.env.CUTLOOSE_STANDALONE === "1";

const nextConfig: NextConfig = {
  ...(standalone ? { output: "standalone" as const, outputFileTracingRoot: resolve(HERE, "../..") } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  // The dashboard reads trial bundles and the demo repository from the
  // repository checkout at request time (see src/lib/data.ts).
  outputFileTracingIncludes: {
    "/**": ["../../evals/fixtures/**/*", "../../examples/demo-repo/.cutloose.yml", "../../examples/demo-repo/package.json"],
  },
};

export default nextConfig;
