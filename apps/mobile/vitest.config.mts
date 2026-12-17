import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const stub = (file: string) => fileURLToPath(new URL(`./src/test/${file}`, import.meta.url));

export default defineConfig({
  resolve: {
    // Screen tests (QM-184) render with React Native Testing Library. The real react-native and
    // react-native-svg load only under Jest's react-native preset, so both point at stand-ins that
    // render the same host elements.
    alias: [
      { find: /^react-native$/, replacement: stub("react-native.mts") },
      { find: /^react-native-svg$/, replacement: stub("react-native-svg.tsx") },
    ],
  },
  test: {
    // RNTL registers its cleanup and matchers on the runner's global afterEach and expect, as
    // under Jest. Tests still import what they use from vitest.
    globals: true,
    // RNTL requires react-native itself, in CommonJS, which the alias doesn't reach; bundled by the
    // dependency optimizer, its require resolves through the alias too. The bundle then imports the
    // stand-in with Node's own loader, which is why it is a .mts with no JSX: Node strips its types
    // (Node 22.18 and later; CI runs .nvmrc's Node 24).
    deps: { optimizer: { ssr: { enabled: true, include: ["@testing-library/react-native"] } } },
  },
});
