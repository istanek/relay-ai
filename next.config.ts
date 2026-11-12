import type { NextConfig } from "next";
import { createRequire } from "node:module";

const { version } = createRequire(import.meta.url)("./package.json") as { version: string };

const nextConfig: NextConfig = {
  // Isolated checkouts can live below another package-lock.json. Do not let
  // workspace inference nest server.js under the parent repository's path.
  turbopack: { root: process.cwd() },
  outputFileTracingRoot: process.cwd(),
  reactStrictMode: true,
  // The version is inlined at build time so the Diagnostics panel can show it without reading files at runtime.
  env: { SPARK_APP_VERSION: version },
  // Next 16.3 writes AGENTS.md and CLAUDE.md into the project root on first
  // run. Nothing here asked for them.
  agentRules: false,
  // The app ships as a window over its own Node server, so the build has to
  // produce something that starts on its own.
  output: "standalone",
  // A separate build directory lets UI checks run while the desktop app is open.
  distDir: process.env.SPARK_BUILD_DIR || ".next",
  // Left out of the bundle and required at runtime instead. pdfjs wants its
  // own worker and font files beside it, canvas is a native .node binary, and
  // mammoth reaches for files relative to itself - all three break when a
  // bundler flattens them.
  serverExternalPackages: ["pdfjs-dist", "@napi-rs/canvas", "mammoth"],
  // lib/storage/db.ts names data/ as the default database location, and the tracer
  // takes that as a reason to copy whatever is sitting there into the bundle.
  // Without this, a fresh install ships with the last developer's conversations
  // in it.
  outputFileTracingExcludes: {
    "*": ["./data/**/*", "./dist/**/*", "./tests/**/*", "./.release/**/*", "./.git/**/*", "./.env*"],
  },
};

export default nextConfig;
