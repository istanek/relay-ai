"use strict";

const { stripTypeScriptTypes } = require("node:module");

// Keep the same erasable TypeScript subset as the source CLI.
module.exports = function photoLoader(source) {
  const code = this.resourcePath.endsWith(".ts") ? stripTypeScriptTypes(source) : source;
  // Some JS dependencies carry pointers to development maps in their published source.
  return code.replace(/^[ \t]*\/\/[#@][ \t]*source(?:Mapping)?URL=.*$/gm, "");
};
