/**
 * @robotesta/playwright-kit — the open kit of a Robotesta test repository (Apache-2.0).
 * Lint rules: `@robotesta/playwright-kit/eslint`.
 */
export { KitError, type KitErrorCode } from "./errors.js";
export {
  derivedText,
  evaluateDerivedExpectation,
  parseDerivedExpectation,
  type DerivedExpectation,
  type DerivedExpectationError,
  type DerivedNode,
} from "./derive.js";
export { parseEnvYaml, type YamlValue } from "./envYaml.js";
export { entryTouchesProduction, parseHostEntry, type HostEntry } from "./hosts.js";
export {
  loadEnvFile,
  loadRunPolicy,
  parseEnvFile,
  resolveBaseUrl,
  selectEnvironment,
  inSandbox,
  initialValue,
  isUnattended,
  sandboxProxy,
  SANDBOX_MARKER_FILE,
  UNSIGNED_LOCAL_ESCAPE,
  type DeclaredAccount,
  type AwsSecretsSettings,
  type EnvFile,
  type EnvironmentDecl,
  type EnvironmentKind,
  type LoadedEnvFile,
  type LoadEnvFileOptions,
  type RunPolicy,
  type RunPolicyOptions,
} from "./envFile.js";
export { decideRequest, GuardRecord, guardApiRequest, installHostGuard, type GuardDecision, type GuardRefusal, type GuardRefusalCode } from "./hostGuard.js";
export {
  createDotenvProvider,
  createAwsSecretsManagerProvider,
  createRobotestaVaultProvider,
  parseDotenv,
  parseSecretRef,
  resolveValue,
  secretProviderFor,
  SecretValue,
  type SecretProvider,
  type VaultClient,
} from "./secrets.js";
export { createAwsSecretsClient, signGetSecretValue, type AwsCredentialsValue, type AwsSecretsClient, type AwsSecretsClientOptions, type AwsTransport } from "./awsSecrets.js";
export {
  DATA_SETS_DIR,
  GOLDEN_RECORDS_DIR,
  openTestData,
  readDataSet,
  readGoldenRecords,
  readRecipes,
  RECIPES_DIR,
  type CreatedRecord,
  type DataRecipe,
  type DataValue,
  type LeasedRecord,
  type RecipeOptions,
  type RecipeRecord,
  type RecipeRequest,
  type ResetLeasedRecord,
  type TestData,
  type TestDataOptions,
} from "./testData.js";
export { createRobotestaVaultClient, type RobotestaVaultClientOptions, type VaultTransport } from "./vaultClient.js";
export { testInbox, type InboxTransport, type TestEmail, type TestInbox, type TestInboxOptions, type WaitForEmailOptions } from "./testInbox.js";
export { AccountPool, runRecordName, type AccountLease, type AccountPoolOptions, type CreatedAccountSource, type PoolAccount } from "./accountPool.js";
export { assertAuthDirProtected, assertUploadable, AUTH_DIR, authStatePath, saveAuthState } from "./authDir.js";
export { assertNoRecording, assertSetupProject, signInWithForm, type FormSignIn } from "./signIn.js";
export { defineRobotestaConfig, type RobotestaConfigOptions } from "./config.js";
export { expect, test, type KitRuntimeOptions, type SignInFixture, type SignInStep } from "./fixtures.js";
