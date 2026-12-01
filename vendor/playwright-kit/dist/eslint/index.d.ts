/**
 * `@robotesta/playwright-kit/eslint`: the scaffold's lint rules as an ESLint plugin (flat config).
 *
 *   import robotesta from "@robotesta/playwright-kit/eslint";
 *   export default [robotesta.configs.recommended];
 */
declare const plugin: {
    meta: {
        name: string;
        version: string;
    };
    rules: Record<string, import("./types.js").RuleModule>;
    configs: Record<string, unknown>;
};
export default plugin;
