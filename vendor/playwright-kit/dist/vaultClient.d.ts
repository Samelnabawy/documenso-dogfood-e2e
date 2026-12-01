import type { VaultClient } from "./secrets.js";
/**
 * Robotesta's vault client (U-T2-S1-27 PR A; VISION §10 security of runs item 1): the `VaultClient` the
 * `robotesta-vault` provider calls in a Robotesta run. One POST per secret NAME to the run's own read,
 * `<ROBOTESTA_VAULT_URL>/secret` (the URL is `<api>/kit-vault/runs/<run>`), with the run's vault read token alone.
 * Robotesta answers only for this run, only while it runs, and only the secrets of the account the run leased
 * (ROBOTESTA_TEST_USERNAME, ROBOTESTA_TEST_PASSWORD, ROBOTESTA_TEST_TOTP_CODE). The token is revoked when the run
 * ends and expires within a day.
 *
 * It reads exactly two values of the run's initial environment, as the test inbox does: ROBOTESTA_VAULT_URL (https)
 * and, from the run's secrets file, ROBOTESTA_VAULT_TOKEN (`rtv_<64 hex>`). Nothing here reads a runner key or a run
 * token. Missing or malformed: every read is refused with VAULT_CLIENT_NOT_CONFIGURED. A refusal carries the HTTP
 * status, never a value or the token; the provider turns it into SECRET_PROVIDER_FAILED.
 */
/** One POST of a JSON body with the given headers; answers the status and body. Injectable for tests. */
export type VaultTransport = (url: string, headers: Record<string, string>, body: string) => Promise<{
    status: number;
    body: string;
}>;
export interface RobotestaVaultClientOptions {
    transport?: VaultTransport;
    /** Reads a value of the run's initial environment (default: the kit's initialValue). */
    read?: (name: string) => string | undefined;
}
/**
 * Robotesta's vault client for this run.
 *
 * @param options injectable transport and environment reader (tests). @returns the client; its settings are read on
 *   each fetch, so a client made outside a run only fails when a secret is asked for.
 * @throws (from fetchSecret) KitError VAULT_CLIENT_NOT_CONFIGURED outside a run with a vault; SECRET_PROVIDER_FAILED
 *   for another run's id or a refused read (with its HTTP status, never a value); SECRET_NOT_FOUND for 404.
 */
export declare function createRobotestaVaultClient(options?: RobotestaVaultClientOptions): VaultClient;
/**
 * The client a Robotesta run uses by default: Robotesta's, when the run's environment names a vault
 * (ROBOTESTA_VAULT_URL); undefined elsewhere (the provider then refuses with VAULT_CLIENT_NOT_CONFIGURED).
 *
 * @param read the environment reader (default: the kit's initialValue). @returns the client or undefined.
 */
export declare function robotestaVaultClientForRun(read?: (name: string) => string | undefined): VaultClient | undefined;
