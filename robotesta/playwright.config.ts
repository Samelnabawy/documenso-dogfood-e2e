import { defineRobotestaConfig } from "@robotesta/playwright-kit";

const config = defineRobotestaConfig({ rootDir: import.meta.dirname, roles: ["user"], environment: "local" });

export default {
  ...config,
  reporter: [["list"], ["json", { outputFile: "playwright-results/results.json" }]],
};
