import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Use the bundler already shipped with Next, only while staging the standalone app.
export async function bundlePhoto(root, standalone) {
  const { webpack } = createRequire(import.meta.url)("next/dist/compiled/webpack/webpack");
  const filename = "photo-runtime.cjs";
  const compiler = webpack({
    mode: "production",
    context: resolve(root),
    target: "node22",
    devtool: false,
    entry: "./scripts/photo-runtime.mjs",
    output: {
      path: resolve(standalone, "skills/relay-blender"),
      filename,
      library: { type: "commonjs2" },
      asyncChunks: false,
    },
    externals: [/^(?:sharp|@napi-rs\/canvas|next)(?:\/|$)/],
    plugins: [
      // PDF.js uses createRequire(import.meta.url) for its native canvas dependency.
      // Resolve it from the shipped CommonJS file, never the build machine's node_modules.
      new webpack.DefinePlugin({
        "import.meta.url": "process.getBuiltinModule('node:url').pathToFileURL(__filename).href",
      }),
    ],
    resolve: { alias: { "@": resolve(root) }, extensions: [".ts", ".js", ".mjs", ".json"] },
    module: {
      rules: [
        { test: /\.(?:ts|[cm]?js)$/, loader: resolve(root, "scripts/photo-loader.cjs") },
      ],
    },
    optimization: { minimize: false, splitChunks: false, runtimeChunk: false },
    performance: false,
  });
  compiler.hooks.shouldEmit.tap("RelayPhoto", compilation => {
    if (compilation.errors.length || compilation.warnings.length) return false;
    const assets = compilation.getAssets();
    if (assets.length !== 1 || assets[0].name !== filename) {
      compilation.errors.push(new Error("Expected one standalone photo runtime"));
      return false;
    }
    const code = assets[0].source.source().toString();
    const base = resolve(root);
    if ([base, base.replaceAll("\\", "/"), JSON.stringify(base).slice(1, -1), pathToFileURL(base).href]
      .some(path => code.includes(path)) || code.includes("photo-register.mjs")) {
      compilation.errors.push(new Error("Standalone photo runtime contains a build-time path or registration"));
      return false;
    }
  });
  try {
    const stats = await new Promise((ok, fail) => {
      compiler.run((error, result) => error ? fail(error) : ok(result));
    });
    if (stats.hasErrors() || stats.hasWarnings()) {
      throw new Error(stats.toString({ all: false, errors: true, warnings: true, errorDetails: false }));
    }
  } finally {
    await new Promise((ok, fail) => compiler.close(error => error ? fail(error) : ok()));
  }
}
