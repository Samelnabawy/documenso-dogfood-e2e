import { rules } from "./rules.js";
/**
 * `@robotesta/playwright-kit/eslint`: the scaffold's lint rules as an ESLint plugin (flat config).
 *
 *   import robotesta from "@robotesta/playwright-kit/eslint";
 *   export default [robotesta.configs.recommended];
 */
const plugin = {
    meta: { name: "@robotesta/playwright-kit/eslint", version: "0.1.0" },
    rules,
    configs: {},
};
plugin.configs.recommended = {
    plugins: { robotesta: plugin },
    rules: {
        "robotesta/locator-order": "error",
        "robotesta/raw-locators-only-in-screens": "error",
        "robotesta/no-fixed-waits": "error",
        "robotesta/no-secret-literals": "error",
        "robotesta/kit-only-io": "error",
        "robotesta/no-guard-override": "error",
    },
};
export default plugin;
