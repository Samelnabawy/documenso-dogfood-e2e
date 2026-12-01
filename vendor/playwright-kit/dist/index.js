/**
 * @robotesta/playwright-kit — the open kit of a Robotesta test repository (Apache-2.0).
 * Lint rules: `@robotesta/playwright-kit/eslint`.
 */
export { KitError } from "./errors.js";
export { derivedText, evaluateDerivedExpectation, parseDerivedExpectation, } from "./derive.js";
export { parseEnvYaml } from "./envYaml.js";
export { entryTouchesProduction, parseHostEntry } from "./hosts.js";
export { loadEnvFile, loadRunPolicy, parseEnvFile, resolveBaseUrl, selectEnvironment, inSandbox, initialValue, isUnattended, sandboxProxy, SANDBOX_MARKER_FILE, UNSIGNED_LOCAL_ESCAPE, } from "./envFile.js";
export { decideRequest, GuardRecord, guardApiRequest, installHostGuard } from "./hostGuard.js";
export { createDotenvProvider, createAwsSecretsManagerProvider, createRobotestaVaultProvider, parseDotenv, parseSecretRef, resolveValue, secretProviderFor, SecretValue, } from "./secrets.js";
export { createAwsSecretsClient, signGetSecretValue } from "./awsSecrets.js";
export { DATA_SETS_DIR, GOLDEN_RECORDS_DIR, openTestData, readDataSet, readGoldenRecords, readRecipes, RECIPES_DIR, } from "./testData.js";
export { createRobotestaVaultClient } from "./vaultClient.js";
export { testInbox } from "./testInbox.js";
export { AccountPool, runRecordName } from "./accountPool.js";
export { assertAuthDirProtected, assertUploadable, AUTH_DIR, authStatePath, saveAuthState } from "./authDir.js";
export { assertNoRecording, assertSetupProject, signInWithForm } from "./signIn.js";
export { defineRobotestaConfig } from "./config.js";
export { expect, test } from "./fixtures.js";
