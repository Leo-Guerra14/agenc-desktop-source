"use strict";

const { existsSync } = require("node:fs");
const { join } = require("node:path");

/**
 * Only the public source export writes this marker at its root. Without it, the build hooks
 * require the check and its strings file and fail if either is missing.
 */
const PUBLIC_SOURCE_MARKER = ".public-source";

function isPublicSource(root) {
  return existsSync(join(root, PUBLIC_SOURCE_MARKER));
}

module.exports = { PUBLIC_SOURCE_MARKER, isPublicSource };
