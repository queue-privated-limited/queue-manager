// Runtime fingerprint for over-the-air updates (QM-71, ADR-004).
// This is a managed project (no android/ folder), so package.json scripts never reach the native
// app. Without this skip, editing `test` or `build:web` would give a new runtime version and
// installed phones would silently stop receiving updates.
const { DEFAULT_SOURCE_SKIPS, SourceSkips } = require("@expo/fingerprint");

/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  // Keep the defaults (they skip the app version, among others); a config value replaces them.
  sourceSkips: DEFAULT_SOURCE_SKIPS | SourceSkips.PackageJsonScriptsAll,
};
