import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * A deliberately short list, not the recommended set.
 *
 * The recommended rules on a codebase this size answer with hundreds of findings on the first run, most of them
 * style, and a wall of warnings teaches everyone to ignore the wall. These are the ones that catch mistakes the
 * type checker cannot see, in a project that is mostly asynchronous work and React state:
 *
 * - a promise nobody waited for, which is this app's characteristic bug: the run carries on, the write lands later
 *   or never, and the failure appears somewhere else entirely
 * - a promise passed where a plain function was expected, so an error vanishes into a handler that cannot catch it
 * - a value that is written and never read, which usually means a rename only half happened
 * - the hook rules, where the effect that silently keeps stale state comes from
 *
 * Widen it when these are at zero and staying there. `npm run lint` runs in the GitLab `verify` job
 * (manual until a Windows runner is registered, see .gitlab-ci.yml), so a new rule has to be at zero first.
 */
export default tseslint.config(
  {
    ignores: [".next/**", ".next-*/**", ".release/**", "dist/**", "out/**", "node_modules/**", "data/**", "data-*/**",
      "tests/.tmp/**", "build/**", "next-env.d.ts"],
  },
  // The rules that matter most need types, and types come from tsconfig, which covers .ts and .tsx. The .mjs scripts
  // and tests are outside it; linting them type-aware would mean a second project just for them. They get the one
  // rule that needs no types, below.
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [tseslint.configs.base],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  // The desktop shell and the Chrome extension are plain JavaScript and had no rule at all: `eslint --print-config
  // electron/main.js` listed none, on the code with the most churn and the most promises nobody awaits (audit
  // 2026-10-21, item 40). They get the two promise rules, with types from tsconfig.desktop.json.
  {
    files: ["electron/**/*.js", "extensions/**/*.js"],
    extends: [tseslint.configs.base],
    languageOptions: {
      parserOptions: { project: ["./tsconfig.desktop.json"], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    },
  },
  // Tests and scripts still carry a few bindings nothing reads (a destructured value kept for its position, a fixture
  // prepared and not asserted on). They are warnings, so `npm run lint` passes on shipped code and still shows them;
  // clear each one when its file is next touched, and raise this to error once the count is zero. A name dropped
  // from an object by a rest pattern (`const { id, ...rest } = row`) is used, not unused.
  {
    files: ["**/*.mjs"],
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }],
    },
  },
);
