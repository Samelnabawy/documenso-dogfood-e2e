import { inspect } from "node:util";
import { type AwsSecretsClient } from "./awsSecrets.js";
import type { AwsSecretsSettings, SecretProviderName } from "./envFile.js";
export declare class SecretValue {
    #private;
    readonly name: string;
    constructor(name: string, value: string);
    /** The value, for the one call that needs it (a fill, a header). Never log the result. */
    reveal(): string;
    toString(): string;
    toJSON(): string;
    [inspect.custom](): string;
}
export interface SecretProvider {
    readonly kind: SecretProviderName;
    /** Resolves a NAME; throws KitError SECRET_NOT_FOUND or SECRET_PROVIDER_FAILED (no value, no cause). */
    get(name: string): Promise<SecretValue>;
}
/** `secret:NAME` → NAME; anything else → null. A malformed NAME throws SECRET_NAME_INVALID. */
export declare function parseSecretRef(value: string): string | null;
/** A data value: a `secret:` reference resolves through the provider; other text stays as it is. */
export declare function resolveValue(value: string, provider: SecretProvider): Promise<string | SecretValue>;
/** Parses a .env file: `KEY=value`, optional `export `, `#` comments, '…' or "…" quotes. */
export declare function parseDotenv(source: string): Map<string, string>;
/** The local provider: a .env file next to the tests (never committed; the scaffold ignores it). */
export declare function createDotenvProvider(options: {
    path: string;
}): SecretProvider;
/**
 * What the kit needs from Robotesta's vault: one value per NAME, scoped to this run and, when
 * there is one, the leased account; revoked by Robotesta at the end of the run (VISION §10,
 * security of runs item 1). The endpoint and its authentication are Robotesta-side work, not
 * part of the kit: a client is passed in.
 */
export interface VaultClient {
    fetchSecret(request: {
        name: string;
        run: string;
        account: string | null;
    }): Promise<string>;
}
/** The Robotesta vault provider (client interface only; no endpoint is built in). */
export declare function createRobotestaVaultProvider(options: {
    client?: VaultClient;
    run: string;
    account?: string | null;
}): SecretProvider;
/**
 * The customer's own AWS Secrets Manager (P8-3): `secret:NAME` reads the secret named `<prefix>NAME` in the signed file's
 * region, with the identity the team's own pipeline holds (awsSecrets.ts). The value is the secret's text as stored.
 */
export declare function createAwsSecretsManagerProvider(options: {
    settings: AwsSecretsSettings;
    client?: AwsSecretsClient;
}): SecretProvider;
/** The provider the signed file names. */
export declare function secretProviderFor(kind: SecretProviderName, options: {
    dotenvPath: string;
    vaultClient?: VaultClient;
    run: string;
    account?: string | null;
    aws?: AwsSecretsSettings | null;
    awsClient?: AwsSecretsClient;
}): SecretProvider;
