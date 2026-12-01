import { type HostEntry } from "./hosts.js";
/**
 * The signed environment file (VISION §4 "Configuration, split by who owns it"; §10 "Declared
 * hosts, per run"). `robotesta.env.yml` is written and signed by Robotesta; the kit reads it,
 * verifies the detached Ed25519 signature in `robotesta.env.yml.sig` against Robotesta's public
 * key, and refuses to run when the file is unsigned or tampered with or the key is missing.
 */
export type EnvironmentKind = "test" | "preview" | "production-safe";
export type DataStrategy = "create" | "lease" | "reserve";
export type SecretProviderName = "robotesta-vault" | "dotenv" | "aws-secrets-manager";
/** Where the `aws-secrets-manager` provider reads (P8-3): the customer's own AWS region and an optional name prefix. */
export interface AwsSecretsSettings {
    region: string;
    /** Put before every `secret:NAME` to make the Secrets Manager SecretId; "" when the file names none. */
    prefix: string;
}
export interface DeclaredAccount {
    /** A literal user name or a `secret:` reference. */
    username: string;
    /** A `secret:` reference (a literal password is refused). */
    password: string;
}
export interface EnvironmentDecl {
    name: string;
    kind: EnvironmentKind;
    hosts: HostEntry[];
    thirdParties: HostEntry[];
    data: DataStrategy | null;
    sessions: {
        start: number | null;
        max: number | null;
    } | null;
    fallback: string | null;
    tests: string | null;
    window: string | null;
    rate: string | null;
    /** The one write a production-safe environment allows: the declared sign-in call. */
    signIn: {
        method: string;
        url: URL;
    } | null;
    /** Admin-provided accounts per role (names and `secret:` references only). */
    accounts: Record<string, DeclaredAccount[]>;
    /** A proxy the team's network requires (e.g. a corporate proxy), declared in the signed file; else none is allowed. */
    proxy: string | null;
}
export interface EnvFile {
    production: HostEntry[];
    environments: EnvironmentDecl[];
    secrets: {
        provider: SecretProviderName;
        aws?: AwsSecretsSettings | null;
    };
}
export interface LoadedEnvFile {
    file: EnvFile;
    /** True only under the local-only escape: then every environment host must be loopback. */
    unsigned: boolean;
}
/** Everything a run may reach and do, derived from the signed file; BASE_URL never widens it. */
export interface RunPolicy {
    environment: string;
    kind: EnvironmentKind;
    /** Production-safe: the declared kind, or any of its hosts or third parties on the production list. */
    productionSafe: boolean;
    hosts: HostEntry[];
    thirdParties: HostEntry[];
    production: HostEntry[];
    signIn: {
        method: string;
        url: URL;
    } | null;
    unsigned: boolean;
    secretsProvider: SecretProviderName;
    /** The customer's AWS Secrets Manager (provider `aws-secrets-manager`); null for any other provider. */
    secretsAws: AwsSecretsSettings | null;
    accounts: Record<string, DeclaredAccount[]>;
    /** The environment's session cap (admission control); null when not declared. */
    sessionsMax: number | null;
    /** How the environment's tests get their data (VISION §10): create rt- records, lease or reserve; null when not declared. */
    data: DataStrategy | null;
    /** The only proxy a run may use outside Robotesta's sandbox (declared in the signed file), or none. */
    proxy: string | null;
}
export interface LoadEnvFileOptions {
    /** Path to robotesta.env.yml. */
    path: string;
    /** Path to the detached signature; default `<path>.sig`. */
    signaturePath?: string;
    /**
     * The process environment (injectable for tests). In CI or the sandbox the compiled-in key
     * (src/robotestaPublicKey.ts) verifies the file; ROBOTESTA_ENV_PUBLIC_KEY (SPKI PEM or base64
     * SPKI DER) is read only on a person's own machine, with a warning.
     */
    env?: NodeJS.ProcessEnv;
    /** Where the escape's warning goes (injectable for tests); default stderr. */
    warn?: (line: string) => void;
}
/** The name of the switch that turns on the local-only escape. Only exactly "true" turns it on. */
export declare const UNSIGNED_LOCAL_ESCAPE = "ROBOTESTA_KIT_UNSIGNED_LOCAL";
/** The file Robotesta's sandbox writes (lane N7): its presence makes every run unattended. */
export declare const SANDBOX_MARKER_FILE = "/run/robotesta/sandbox";
/**
 * A variable as the OUTERMOST process that has it was started with: repository code can only edit
 * the environment of processes it starts, which sit below, so it cannot change this value.
 */
export declare function initialValue(name: string): string | undefined;
/**
 * Robotesta's sandbox (lane N7): `ROBOTESTA_SANDBOX=1` in an initial environment, or the
 * read-only marker file `/run/robotesta/sandbox`. Neither can be set or removed from process.env.
 */
export declare function inSandbox(): boolean;
/**
 * The sandbox's egress proxy (lane N7 sets ROBOTESTA_PROXY_SERVER=http://<proxy-ip>:3128 in the
 * container's initial environment). Read from the initial environment only; accepted only as an
 * `http://` URL whose host is an IP literal, with a port. null outside the sandbox or when unset.
 */
export declare function sandboxProxy(): {
    server: string;
} | null;
/**
 * In CI or the sandbox? True when the process's initial environment or an ancestor's carries a
 * marker, the sandbox's marker file exists, the kit saw a marker when first imported, or the given
 * environment has one. Edits to process.env, and an `env` passed in, can only add to this, never
 * remove from it.
 */
export declare function isUnattended(env: NodeJS.ProcessEnv): boolean;
/** Parses and validates the file's content (already verified). */
export declare function parseEnvFile(source: string): EnvFile;
/**
 * Reads and verifies robotesta.env.yml. Refuses: a missing file, a missing key, a missing or
 * invalid signature. The local-only escape (ROBOTESTA_KIT_UNSIGNED_LOCAL=true, exactly) skips the
 * signature, prints a warning on every load, is refused under CI, and limits every environment
 * to loopback hosts, so it can never reach a production-listed host (the list itself is unsigned
 * then, so the kit does not trust it).
 */
export declare function loadEnvFile(options: LoadEnvFileOptions): LoadedEnvFile;
/** The selected environment's policy. The name comes from configuration or ROBOTESTA_ENV. */
export declare function selectEnvironment(loaded: LoadedEnvFile, name: string | undefined): RunPolicy;
/** Options that name the file, its key and the environment. */
export interface RunPolicyOptions extends LoadEnvFileOptions {
    environment?: string;
}
/** Loads, verifies and selects in one call (the fixtures and the config helper use this). */
export declare function loadRunPolicy(options: RunPolicyOptions): RunPolicy;
/**
 * The base URL of a run. BASE_URL may only choose among the environment's own hosts; it never
 * widens what the run reaches. Without BASE_URL: the environment's first exact host.
 */
export declare function resolveBaseUrl(policy: RunPolicy, baseUrl: string | undefined): string;
