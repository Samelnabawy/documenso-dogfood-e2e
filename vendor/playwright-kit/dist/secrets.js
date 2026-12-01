import { existsSync, readFileSync } from "node:fs";
import { inspect } from "node:util";
import { createAwsSecretsClient } from "./awsSecrets.js";
import { KitError } from "./errors.js";
/**
 * Secrets at run time (VISION §4 "Sensitive data only as `secret:` references"; owner O7 c:
 * pluggable, Robotesta's vault and a local .env first). The repository holds names only; a
 * provider turns a name into a value at run time. A value is wrapped in `SecretValue`, which
 * prints as `[secret NAME]` in a string, JSON, `util.inspect` or an error, so it never reaches a
 * log or a report by accident. `reveal()` is the one way to read it, at the point of use.
 */
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const REDACTED = (name) => `[secret ${name}]`;
export class SecretValue {
    name;
    #value;
    constructor(name, value) {
        this.name = name;
        this.#value = value;
    }
    /** The value, for the one call that needs it (a fill, a header). Never log the result. */
    reveal() {
        return this.#value;
    }
    toString() {
        return REDACTED(this.name);
    }
    toJSON() {
        return REDACTED(this.name);
    }
    [inspect.custom]() {
        return REDACTED(this.name);
    }
}
/** `secret:NAME` → NAME; anything else → null. A malformed NAME throws SECRET_NAME_INVALID. */
export function parseSecretRef(value) {
    if (!value.startsWith("secret:"))
        return null;
    const name = value.slice("secret:".length);
    if (!NAME.test(name))
        throw new KitError("SECRET_NAME_INVALID");
    return name;
}
/** A data value: a `secret:` reference resolves through the provider; other text stays as it is. */
export async function resolveValue(value, provider) {
    const name = parseSecretRef(value);
    return name === null ? value : provider.get(name);
}
/** Parses a .env file: `KEY=value`, optional `export `, `#` comments, '…' or "…" quotes. */
export function parseDotenv(source) {
    const out = new Map();
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (line === "" || line.startsWith("#"))
            continue;
        const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        // Line numbers only: a malformed line may itself hold a value.
        if (!m)
            throw new KitError("DOTENV_INVALID", `line ${i + 1}`);
        let v = m[2];
        const q = v[0];
        if ((q === '"' || q === "'") && v.length >= 2 && v.endsWith(q)) {
            v = v.slice(1, -1);
            if (q === '"')
                v = v.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        }
        else if (q === '"' || q === "'") {
            throw new KitError("DOTENV_INVALID", `line ${i + 1}`);
        }
        else {
            v = v.replace(/\s+#.*$/, "").trim();
        }
        out.set(m[1], v);
    }
    return out;
}
/** The local provider: a .env file next to the tests (never committed; the scaffold ignores it). */
export function createDotenvProvider(options) {
    let cache = null;
    const load = () => {
        if (cache === null)
            cache = existsSync(options.path) ? parseDotenv(readFileSync(options.path, "utf8")) : new Map();
        return cache;
    };
    return {
        kind: "dotenv",
        async get(name) {
            if (!NAME.test(name))
                throw new KitError("SECRET_NAME_INVALID");
            const v = load().get(name);
            if (v === undefined)
                throw new KitError("SECRET_NOT_FOUND", name);
            return new SecretValue(name, v);
        },
    };
}
/** The Robotesta vault provider (client interface only; no endpoint is built in). */
export function createRobotestaVaultProvider(options) {
    return {
        kind: "robotesta-vault",
        async get(name) {
            if (!NAME.test(name))
                throw new KitError("SECRET_NAME_INVALID");
            if (!options.client)
                throw new KitError("VAULT_CLIENT_NOT_CONFIGURED");
            let v;
            try {
                v = await options.client.fetchSecret({ name, run: options.run, account: options.account ?? null });
            }
            catch {
                // The client's own error may quote a value or a token: it is dropped, not chained.
                throw new KitError("SECRET_PROVIDER_FAILED", name);
            }
            if (typeof v !== "string")
                throw new KitError("SECRET_NOT_FOUND", name);
            return new SecretValue(name, v);
        },
    };
}
/**
 * The customer's own AWS Secrets Manager (P8-3): `secret:NAME` reads the secret named `<prefix>NAME` in the signed file's
 * region, with the identity the team's own pipeline holds (awsSecrets.ts). The value is the secret's text as stored.
 */
export function createAwsSecretsManagerProvider(options) {
    const client = options.client ?? createAwsSecretsClient({ region: options.settings.region });
    return {
        kind: "aws-secrets-manager",
        async get(name) {
            if (!NAME.test(name))
                throw new KitError("SECRET_NAME_INVALID");
            return new SecretValue(name, await client.getSecretString(`${options.settings.prefix}${name}`, name));
        },
    };
}
/** The provider the signed file names. */
export function secretProviderFor(kind, options) {
    if (kind === "dotenv")
        return createDotenvProvider({ path: options.dotenvPath });
    if (kind === "robotesta-vault")
        return createRobotestaVaultProvider({ client: options.vaultClient, run: options.run, account: options.account });
    if (kind === "aws-secrets-manager") {
        // The signed file always carries the region for this provider; a policy without it is refused, not guessed.
        if (!options.aws)
            throw new KitError("SECRET_PROVIDER_UNKNOWN");
        return createAwsSecretsManagerProvider({ settings: options.aws, client: options.awsClient });
    }
    throw new KitError("SECRET_PROVIDER_UNKNOWN");
}
