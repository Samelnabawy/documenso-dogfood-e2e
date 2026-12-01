import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { KitError } from "./errors.js";
import { entryTouchesProduction, isLoopbackEntry, onAllowList, parseHostEntry, urlHost, type HostEntry } from "./hosts.js";
import { parseEnvYaml, type YamlValue } from "./envYaml.js";
import { ROBOTESTA_PUBLIC_KEY_PEM } from "./robotestaPublicKey.js";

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

const AWS_REGION = /^[a-z]{2}-[a-z]{4,12}-\d{1,2}$/;
const AWS_SECRET_PREFIX = /^[A-Za-z0-9/_+=.@-]{0,200}$/;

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
  sessions: { start: number | null; max: number | null } | null;
  fallback: string | null;
  tests: string | null;
  window: string | null;
  rate: string | null;
  /** The one write a production-safe environment allows: the declared sign-in call. */
  signIn: { method: string; url: URL } | null;
  /** Admin-provided accounts per role (names and `secret:` references only). */
  accounts: Record<string, DeclaredAccount[]>;
  /** A proxy the team's network requires (e.g. a corporate proxy), declared in the signed file; else none is allowed. */
  proxy: string | null;
}

export interface EnvFile {
  production: HostEntry[];
  environments: EnvironmentDecl[];
  secrets: { provider: SecretProviderName; aws?: AwsSecretsSettings | null };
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
  signIn: { method: string; url: URL } | null;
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
export const UNSIGNED_LOCAL_ESCAPE = "ROBOTESTA_KIT_UNSIGNED_LOCAL";

function parsePublicKey(raw: string): KeyObject {
  let key: KeyObject;
  try {
    const text = raw.trim();
    key = text.includes("-----BEGIN")
      ? createPublicKey(text)
      : createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
  } catch {
    throw new KitError("ENV_PUBLIC_KEY_INVALID");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new KitError("ENV_PUBLIC_KEY_INVALID", "not an Ed25519 key");
  return key;
}

function truthy(v: string | undefined): boolean {
  return v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false";
}

/** The markers of an unattended run: any CI, GitHub Actions, or Robotesta's sandbox (lane N7 sets ROBOTESTA_SANDBOX). */
const UNATTENDED_MARKERS = ["CI", "GITHUB_ACTIONS", "ROBOTESTA_SANDBOX", "BUILDKITE", "GITLAB_CI", "TF_BUILD", "JENKINS_URL"] as const;

/**
 * Taken when the kit is first imported (a fallback where the initial environment cannot be read).
 */
const UNATTENDED_AT_IMPORT = UNATTENDED_MARKERS.some((m) => truthy(process.env[m]));

/** The file Robotesta's sandbox writes (lane N7): its presence makes every run unattended. */
export const SANDBOX_MARKER_FILE = "/run/robotesta/sandbox";

function parseEnviron(environ: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of environ.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) out.set(entry.slice(0, eq), entry.slice(eq + 1));
  }
  return out;
}

/**
 * The INITIAL environments of this process and of every ancestor, nearest first (Linux
 * /proc/<pid>/environ, up to and including PID 1, a container's init): what each process was
 * started with, which no edit of process.env changes. A Playwright worker is started by the runner
 * with the runner's possibly edited environment, so the ancestors count too: the runner's own
 * initial environment, and the CI agent's or the container's above it. null when /proc cannot be
 * read at all (not Linux).
 */
function initialEnvironments(): Map<string, string>[] | null {
  const out: Map<string, string>[] = [];
  let readAny = false;
  let pid: number | null = process.pid;
  for (let depth = 0; pid !== null && pid >= 1 && depth < 64; depth += 1) {
    try {
      out.push(parseEnviron(readFileSync(`/proc/${pid}/environ`, "latin1")));
      readAny = true;
    } catch {
      // another user's process, or no /proc: judged by the rest
    }
    if (pid === 1) break;
    let next: number | null = null;
    try {
      const m = /^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "latin1"));
      next = m ? Number(m[1]) : null;
    } catch {
      next = null;
    }
    pid = next;
  }
  return readAny ? out : null;
}

const INITIAL = initialEnvironments();

/**
 * A variable as the OUTERMOST process that has it was started with: repository code can only edit
 * the environment of processes it starts, which sit below, so it cannot change this value.
 */
export function initialValue(name: string): string | undefined {
  if (!INITIAL) return undefined;
  for (let i = INITIAL.length - 1; i >= 0; i -= 1) {
    const v = INITIAL[i]!.get(name);
    if (v !== undefined) return v;
  }
  return undefined;
}

const PROCESS_UNATTENDED: boolean = (() => {
  if (existsSync(SANDBOX_MARKER_FILE)) return true;
  const initial = INITIAL ? INITIAL.some((e) => UNATTENDED_MARKERS.some((m) => truthy(e.get(m)))) : false;
  // Where the initial environment cannot be read, process.env as first seen is the evidence.
  return initial || UNATTENDED_AT_IMPORT;
})();

/**
 * Robotesta's sandbox (lane N7): `ROBOTESTA_SANDBOX=1` in an initial environment, or the
 * read-only marker file `/run/robotesta/sandbox`. Neither can be set or removed from process.env.
 */
export function inSandbox(): boolean {
  if (existsSync(SANDBOX_MARKER_FILE)) return true;
  return (INITIAL ?? []).some((e) => e.get("ROBOTESTA_SANDBOX") === "1");
}

/**
 * The sandbox's egress proxy (lane N7 sets ROBOTESTA_PROXY_SERVER=http://<proxy-ip>:3128 in the
 * container's initial environment). Read from the initial environment only; accepted only as an
 * `http://` URL whose host is an IP literal, with a port. null outside the sandbox or when unset.
 */
export function sandboxProxy(): { server: string } | null {
  if (!inSandbox()) return null;
  const raw = initialValue("ROBOTESTA_PROXY_SERVER");
  if (raw === undefined || raw === "") return null;
  const m = /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]):(\d{1,5})\/?$/.exec(raw);
  const ipv4ok = m && (!m[1]!.includes(".") || m[1]!.split(".").every((o) => Number(o) <= 255));
  const port = m ? Number(m[2]) : 0;
  if (!m || !ipv4ok || port < 1 || port > 65535) throw new KitError("PROXY_INVALID", "ROBOTESTA_PROXY_SERVER must be http://<ip>:<port>");
  return { server: `http://${m[1]}:${port}` };
}

/**
 * In CI or the sandbox? True when the process's initial environment or an ancestor's carries a
 * marker, the sandbox's marker file exists, the kit saw a marker when first imported, or the given
 * environment has one. Edits to process.env, and an `env` passed in, can only add to this, never
 * remove from it.
 */
export function isUnattended(env: NodeJS.ProcessEnv): boolean {
  if (PROCESS_UNATTENDED) return true;
  if (existsSync(SANDBOX_MARKER_FILE)) return true;
  if (UNATTENDED_MARKERS.some((m) => truthy(env[m]))) return true;
  return UNATTENDED_MARKERS.some((m) => truthy(process.env[m]));
}

/**
 * Which key verifies the file. In CI or the sandbox: the compiled-in key only (the environment's key
 * is ignored), and none compiled in is a refusal. On a person's own machine: ROBOTESTA_ENV_PUBLIC_KEY,
 * with a visible warning, or else the compiled-in key.
 */
function verificationKey(env: NodeJS.ProcessEnv, warn: (line: string) => void): KeyObject {
  const compiled = ROBOTESTA_PUBLIC_KEY_PEM.trim();
  if (isUnattended(env)) {
    if (compiled === "") throw new KitError("ROBOTESTA_KEY_NOT_BUILT_IN", "this kit build carries no Robotesta key; CI and the sandbox accept no other");
    return parsePublicKey(compiled);
  }
  const rawKey = env.ROBOTESTA_ENV_PUBLIC_KEY;
  if (rawKey !== undefined && rawKey.trim() !== "") {
    warn("ROBOTESTA KIT WARNING ROBOTESTA_ENV_PUBLIC_KEY: robotesta.env.yml is verified with a key from the environment (local runs only)");
    return parsePublicKey(rawKey);
  }
  if (compiled !== "") return parsePublicKey(compiled);
  throw new KitError("ENV_PUBLIC_KEY_MISSING");
}

function invalid(where: string): never {
  throw new KitError("ENV_FILE_INVALID", where);
}

type Obj = { [key: string]: YamlValue };

function asObj(v: YamlValue | undefined, where: string): Obj {
  if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v)) invalid(`${where} must be a mapping`);
  return v;
}

function onlyKeys(o: Obj, allowed: readonly string[], where: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) invalid(`${where} has an unknown key`);
}

function str(v: YamlValue | undefined, where: string): string {
  if (typeof v !== "string" || v.trim() === "") invalid(`${where} must be a text`);
  return v;
}

function optStr(v: YamlValue | undefined, where: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "number") return String(v);
  return str(v, where);
}

function optInt(v: YamlValue | undefined, where: string): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) invalid(`${where} must be a positive whole number`);
  return v;
}

function hostList(v: YamlValue | undefined, where: string, required: boolean): HostEntry[] {
  if (v === undefined || v === null) {
    if (required) invalid(`${where} is required`);
    return [];
  }
  if (!Array.isArray(v)) invalid(`${where} must be a list`);
  if (required && v.length === 0) invalid(`${where} may not be empty`);
  return v.map((h, i) => {
    const e = typeof h === "string" ? parseHostEntry(h) : null;
    if (!e) invalid(`${where}[${i}] is not a host`);
    return e;
  });
}

function oneOf<T extends string>(v: YamlValue | undefined, allowed: readonly T[], where: string): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) invalid(`${where} is not one of ${allowed.join(", ")}`);
  return v as T;
}

const ENV_KEYS = ["name", "kind", "hosts", "third_parties", "data", "sessions", "fallback", "tests", "window", "rate", "sign_in", "accounts", "proxy"] as const;

/** `http://host:port` or `https://host:port` (no user info, no path): a declared proxy. */
function parseProxy(v: YamlValue | undefined, where: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") invalid(`${where} must be a text`);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    invalid(`${where} is not a URL`);
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.port || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) {
    invalid(`${where} must be http(s)://host:port`);
  }
  return `${u.protocol}//${u.host}`;
}
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

function parseEnvironment(v: YamlValue, i: number, production: HostEntry[]): EnvironmentDecl {
  const where = `environments[${i}]`;
  const o = asObj(v, where);
  onlyKeys(o, ENV_KEYS, where);
  const name = str(o.name, `${where}.name`);
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) invalid(`${where}.name must be lower-case letters, digits and '-'`);
  const kind = oneOf(o.kind, ["test", "preview", "production-safe"] as const, `${where}.kind`);
  const hosts = hostList(o.hosts, `${where}.hosts`, true);
  const thirdParties = hostList(o.third_parties, `${where}.third_parties`, false);
  const data = o.data === undefined || o.data === null ? null : oneOf(o.data, ["create", "lease", "reserve"] as const, `${where}.data`);
  let sessions: EnvironmentDecl["sessions"] = null;
  if (o.sessions !== undefined && o.sessions !== null) {
    const s = asObj(o.sessions, `${where}.sessions`);
    onlyKeys(s, ["start", "max"], `${where}.sessions`);
    sessions = { start: optInt(s.start, `${where}.sessions.start`), max: optInt(s.max, `${where}.sessions.max`) };
  }
  let signIn: EnvironmentDecl["signIn"] = null;
  if (o.sign_in !== undefined && o.sign_in !== null) {
    const s = asObj(o.sign_in, `${where}.sign_in`);
    onlyKeys(s, ["method", "url"], `${where}.sign_in`);
    const method = oneOf(s.method, ["POST", "PUT", "PATCH"] as const, `${where}.sign_in.method`);
    let url: URL;
    try {
      url = new URL(str(s.url, `${where}.sign_in.url`));
    } catch {
      invalid(`${where}.sign_in.url is not an absolute URL`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") invalid(`${where}.sign_in.url must be http or https`);
    if (!onAllowList(urlHost(url), hosts)) invalid(`${where}.sign_in.url must be on the environment's hosts`);
    signIn = { method, url };
  }
  const accounts: Record<string, DeclaredAccount[]> = {};
  if (o.accounts !== undefined && o.accounts !== null) {
    const a = asObj(o.accounts, `${where}.accounts`);
    for (const [role, list] of Object.entries(a)) {
      if (!ROLE.test(role)) invalid(`${where}.accounts has an invalid role`);
      if (!Array.isArray(list) || list.length === 0) invalid(`${where}.accounts.${role} must be a non-empty list`);
      accounts[role] = list.map((item, k) => {
        const ao = asObj(item, `${where}.accounts.${role}[${k}]`);
        onlyKeys(ao, ["username", "password"], `${where}.accounts.${role}[${k}]`);
        const password = str(ao.password, `${where}.accounts.${role}[${k}].password`);
        // A password in the repository is a secret in the repository: names only.
        if (!password.startsWith("secret:")) invalid(`${where}.accounts.${role}[${k}].password must be a secret: reference`);
        return { username: str(ao.username, `${where}.accounts.${role}[${k}].username`), password };
      });
    }
  }
  const decl: EnvironmentDecl = {
    name,
    kind,
    hosts,
    thirdParties,
    data,
    sessions,
    fallback: optStr(o.fallback, `${where}.fallback`),
    tests: optStr(o.tests, `${where}.tests`),
    window: optStr(o.window, `${where}.window`),
    rate: optStr(o.rate, `${where}.rate`),
    signIn,
    accounts,
    proxy: parseProxy(o.proxy, `${where}.proxy`),
  };
  // Production-safe never creates or deletes data: reserved read-only records only (VISION §10).
  if (isProductionSafe(decl, production) && decl.data !== null && decl.data !== "reserve") {
    invalid(`${where}.data must be reserve on a production-safe environment`);
  }
  return decl;
}

function isProductionSafe(env: EnvironmentDecl, production: readonly HostEntry[]): boolean {
  if (env.kind === "production-safe") return true;
  return [...env.hosts, ...env.thirdParties].some((h) => entryTouchesProduction(h, production));
}

/** Parses and validates the file's content (already verified). */
export function parseEnvFile(source: string): EnvFile {
  const root = asObj(parseEnvYaml(source), "the file");
  onlyKeys(root, ["production", "environments", "secrets"], "the file");
  // The production list is mandatory (VISION §10): an empty one is a misconfiguration, not "none".
  const production = hostList(root.production, "production", true);
  if (!Array.isArray(root.environments) || root.environments.length === 0) invalid("environments must be a non-empty list");
  const environments = root.environments.map((e, i) => parseEnvironment(e, i, production));
  const names = new Set<string>();
  for (const e of environments) {
    if (names.has(e.name)) invalid("environments has a duplicate name");
    names.add(e.name);
  }
  for (const e of environments) if (e.fallback !== null && (!names.has(e.fallback) || e.fallback === e.name)) invalid("a fallback names no other environment");
  const s = asObj(root.secrets, "secrets");
  onlyKeys(s, ["provider", "region", "prefix"], "secrets");
  const provider = oneOf(s.provider, ["robotesta-vault", "dotenv", "aws-secrets-manager"] as const, "secrets.provider");
  let aws: AwsSecretsSettings | null = null;
  if (provider === "aws-secrets-manager") {
    const region = str(s.region, "secrets.region");
    if (!AWS_REGION.test(region)) invalid("secrets.region is not an AWS region");
    const prefix = s.prefix === undefined || s.prefix === null ? "" : str(s.prefix, "secrets.prefix");
    if (!AWS_SECRET_PREFIX.test(prefix)) invalid("secrets.prefix may hold letters, digits and /_+=.@- only");
    aws = { region, prefix };
  } else if (s.region !== undefined || s.prefix !== undefined) {
    invalid("secrets.region and secrets.prefix belong to the aws-secrets-manager provider only");
  }
  return { production, environments, secrets: { provider, aws } };
}

/** A proxy (already `http(s)://host:port`) on `localhost`, `127.0.0.0/8` or `::1`. */
function isLoopbackProxy(proxy: string): boolean {
  const name = new URL(proxy).hostname.toLowerCase();
  return name === "localhost" || name === "[::1]" || /^127\.(?:[0-9]{1,3}\.){2}[0-9]{1,3}$/.test(name);
}

/**
 * Reads and verifies robotesta.env.yml. Refuses: a missing file, a missing key, a missing or
 * invalid signature. The local-only escape (ROBOTESTA_KIT_UNSIGNED_LOCAL=true, exactly) skips the
 * signature, prints a warning on every load, is refused under CI, and limits every environment
 * to loopback hosts, so it can never reach a production-listed host (the list itself is unsigned
 * then, so the kit does not trust it).
 */
export function loadEnvFile(options: LoadEnvFileOptions): LoadedEnvFile {
  const env = options.env ?? process.env;
  if (!existsSync(options.path)) throw new KitError("ENV_FILE_MISSING", "robotesta.env.yml");
  const bytes = readFileSync(options.path);
  if (env[UNSIGNED_LOCAL_ESCAPE] === "true") {
    if (isUnattended(env)) throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", "CI or the sandbox");
    const file = parseEnvFile(bytes.toString("utf8"));
    for (const e of file.environments) {
      if (e.kind === "production-safe") throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} is production-safe`);
      if (![...e.hosts, ...e.thirdParties].every(isLoopbackEntry)) {
        throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} has a host that is not loopback`);
      }
      // An unsigned proxy could carry the run anywhere: loopback only (localhost, 127.0.0.0/8, ::1).
      if (e.proxy !== null && !isLoopbackProxy(e.proxy)) {
        throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} has a proxy that is not loopback`);
      }
    }
    (options.warn ?? ((line: string) => process.stderr.write(`${line}\n`)))(
      `ROBOTESTA KIT WARNING ${UNSIGNED_LOCAL_ESCAPE}: robotesta.env.yml is NOT verified; loopback hosts and proxy only`,
    );
    return { file, unsigned: true };
  }
  const key = verificationKey(env, options.warn ?? ((line: string) => process.stderr.write(`${line}\n`)));
  const sigPath = options.signaturePath ?? `${options.path}.sig`;
  if (!existsSync(sigPath)) throw new KitError("ENV_SIGNATURE_MISSING", "robotesta.env.yml.sig");
  const sigText = readFileSync(sigPath, "utf8").trim();
  const signature = Buffer.from(sigText, "base64");
  if (signature.length !== 64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(sigText)) throw new KitError("ENV_SIGNATURE_INVALID", "not an Ed25519 signature");
  let ok = false;
  try {
    ok = verify(null, bytes, key, signature);
  } catch {
    ok = false;
  }
  if (!ok) throw new KitError("ENV_SIGNATURE_INVALID", "robotesta.env.yml does not match its signature");
  return { file: parseEnvFile(bytes.toString("utf8")), unsigned: false };
}

/** The selected environment's policy. The name comes from configuration or ROBOTESTA_ENV. */
export function selectEnvironment(loaded: LoadedEnvFile, name: string | undefined): RunPolicy {
  if (name === undefined || name === "") throw new KitError("ENVIRONMENT_NOT_SELECTED", "set ROBOTESTA_ENV");
  const e = loaded.file.environments.find((x) => x.name === name);
  if (!e) throw new KitError("ENVIRONMENT_UNKNOWN", name.replace(/[^a-z0-9-]/gi, "?").slice(0, 40));
  return {
    environment: e.name,
    kind: e.kind,
    productionSafe: isProductionSafe(e, loaded.file.production),
    hosts: e.hosts,
    thirdParties: e.thirdParties,
    production: loaded.file.production,
    signIn: e.signIn,
    unsigned: loaded.unsigned,
    secretsProvider: loaded.file.secrets.provider,
    secretsAws: loaded.file.secrets.aws ?? null,
    accounts: e.accounts,
    sessionsMax: e.sessions?.max ?? null,
    data: e.data,
    proxy: e.proxy,
  };
}

/** Options that name the file, its key and the environment. */
export interface RunPolicyOptions extends LoadEnvFileOptions {
  environment?: string;
}

/** Loads, verifies and selects in one call (the fixtures and the config helper use this). */
export function loadRunPolicy(options: RunPolicyOptions): RunPolicy {
  const env = options.env ?? process.env;
  return selectEnvironment(loadEnvFile(options), options.environment ?? env.ROBOTESTA_ENV);
}

/**
 * The base URL of a run. BASE_URL may only choose among the environment's own hosts; it never
 * widens what the run reaches. Without BASE_URL: the environment's first exact host.
 */
export function resolveBaseUrl(policy: RunPolicy, baseUrl: string | undefined): string {
  if (baseUrl !== undefined && baseUrl !== "") {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new KitError("BASE_URL_NOT_DECLARED", "BASE_URL is not a URL");
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !onAllowList(urlHost(url), policy.hosts)) {
      throw new KitError("BASE_URL_NOT_DECLARED", `BASE_URL is not a host of environment ${policy.environment}`);
    }
    return url.origin;
  }
  const first = policy.hosts.find((h) => !h.wildcard);
  if (!first) throw new KitError("BASE_URL_NOT_DECLARED", `environment ${policy.environment} has only wildcard hosts: set BASE_URL`);
  const scheme = isLoopbackEntry(first) ? "http" : "https";
  return `${scheme}://${first.name}${first.port === null ? "" : `:${first.port}`}`;
}
