/**
 * Every refusal the kit makes is a `KitError` with a closed code. The message carries the code
 * and identifiers only (a file name, a host, a secret's NAME, a role), never a value: a secret, a
 * password, a token or a line of a file never reaches a message, a log or a report.
 */
export type KitErrorCode =
  // the signed environment file
  | "ENV_FILE_MISSING"
  | "ENV_SIGNATURE_MISSING"
  | "ENV_SIGNATURE_INVALID"
  | "ENV_PUBLIC_KEY_MISSING"
  | "ROBOTESTA_KEY_NOT_BUILT_IN"
  | "KIT_UNSUPPORTED_PLAYWRIGHT"
  | "PROXY_INVALID"
  | "PROXY_OVERRIDDEN"
  | "PROXY_NOT_DECLARED"
  | "CDP_REFUSED"
  | "LAUNCH_SERVER_REFUSED"
  | "ENV_PUBLIC_KEY_INVALID"
  | "ENV_FILE_INVALID"
  | "ENV_UNSIGNED_ESCAPE_REFUSED"
  | "ENVIRONMENT_NOT_SELECTED"
  | "ENVIRONMENT_UNKNOWN"
  | "BASE_URL_NOT_DECLARED"
  // the host guard and the production-safe selection
  | "HOST_GUARD_REFUSED"
  | "TEST_NOT_PROD_SAFE"
  | "KIT_NOT_ACTIVE"
  | "FIXTURE_OVERRIDDEN"
  // setup project and .auth/
  | "SIGN_IN_OUTSIDE_SETUP"
  | "SETUP_RECORDING_ON"
  | "AUTH_DIR_NOT_IGNORED"
  | "AUTH_DIR_COMMITTED"
  | "AUTH_DIR_CHECK_FAILED"
  | "AUTH_FILE_UPLOAD_REFUSED"
  | "ROLE_INVALID"
  // secrets
  | "SECRET_NAME_INVALID"
  | "SECRET_NOT_FOUND"
  | "SECRET_PROVIDER_FAILED"
  | "SECRET_PROVIDER_UNKNOWN"
  | "DOTENV_INVALID"
  | "VAULT_CLIENT_NOT_CONFIGURED"
  | "AWS_CREDENTIALS_NOT_CONFIGURED"
  // the account pool
  | "RUN_ID_INVALID"
  | "POOL_EXHAUSTED"
  | "POOL_ACCOUNT_IN_USE"
  | "POOL_ROLE_UNKNOWN"
  | "LEASE_ALREADY_RELEASED"
  // the data set and the run's rt- records (U-T2-S1-26)
  | "DATA_SET_INVALID"
  | "DATA_KEY_MISSING"
  | "DATA_STRATEGY_NOT_CREATE"
  | "DATA_RECORD_INVALID"
  | "DATA_RECIPE_INVALID"
  | "DATA_RECIPE_FAILED"
  | "DATA_SWEEP_FAILED"
  // leased golden records (U-T2-S1-26 slice 3)
  | "DATA_STRATEGY_NOT_LEASE"
  | "DATA_LEASE_EXHAUSTED"
  | "DATA_LEASE_IN_USE"
  | "DATA_RESET_FAILED"
  // a derived expected value (U-T2-S1-26 slice 5)
  | "DATA_DERIVE_INVALID"
  // the run's test inbox (U-T2-S1-43)
  | "TEST_INBOX_NOT_AVAILABLE"
  | "TEST_INBOX_ADDRESS_INVALID"
  | "TEST_INBOX_READ_FAILED"
  | "TEST_INBOX_TIMEOUT";

export class KitError extends Error {
  readonly code: KitErrorCode;

  /** @param detail identifiers only (a host, a NAME, a line number), never a value. */
  constructor(code: KitErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "KitError";
    this.code = code;
  }
}
