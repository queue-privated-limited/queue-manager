/**
 * Image assets for screen tests (QM-202). Screens `require()` their images, which Metro turns into
 * a numeric asset id; under Vitest that require is Node's, which would read the PNG as JavaScript.
 * Loaded before every test file (vitest.config.mts `setupFiles`), so any number stands in for the
 * asset id. Node's `require.extensions` is the only hook that reaches those requires: Vite's aliases
 * and plugins see imports, not require calls. The mobile tsconfig has no Node types, so the bit of
 * require used here is declared.
 */
declare const require: { extensions: Record<string, (module: { exports: unknown }) => void> };

for (const ext of [".png", ".jpg", ".jpeg", ".gif", ".webp"]) {
  require.extensions[ext] = (module) => {
    module.exports = 1;
  };
}

// A module, so the declaration above stays local to this file.
export {};
