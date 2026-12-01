import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runRecordName } from "./accountPool.js";
import { derivedText, parseDerivedExpectation } from "./derive.js";
import type { DataStrategy } from "./envFile.js";
import { parseEnvYaml, type YamlValue } from "./envYaml.js";
import { KitError } from "./errors.js";
import { parseSecretRef, type SecretProvider, type SecretValue } from "./secrets.js";

/**
 * Test data per environment (U-T2-S1-26 slice 2; VISION §10 "Data and accounts", SCOPE S2-8 "data sets per app,
 * sensitive values in the vault").
 *
 * - **The data set.** A test reads its environment's data set, `src/data/sets/<environment>.yml` in the test
 *   repository, through the `data` fixture: `data.get('checkout.sku')`. Nested keys read with dots. A value written
 *   `secret:NAME` is never in the repository: it is resolved through the run's secret provider (the Robotesta vault in
 *   a run, `.env` on a laptop) and handed over as a SecretValue (`reveal()` for the one fill that needs it). A key the
 *   set does not hold is refused with DATA_KEY_MISSING (the key only, never a value).
 * - **rt- records.** When the environment declares `data: create`, a test makes its own records: `data.recordName()`
 *   gives the next `rt-<run>-w<worker>-<n>` name (shared with the accounts the kit creates), and
 *   `data.created(name, remove)` registers how to delete it. When the worker ends, every registered record not yet
 *   removed is swept. A sweep that cannot remove one is reported (DATA_SWEEP_FAILED, the count and the names). Any other
 *   strategy (lease, reserve, none; a production-safe environment is always reserve) refuses both.
 * - **Recipes** (P8-4). A team declares, per record kind, how its own app makes and removes a record through the app's own
 *   interface (its HTTP API), in `src/data/recipes/<environment>.yml`:
 *   ```yaml
 *   order:
 *     create: { method: POST, path: /api/orders, body: { name: "{name}", sku: "{sku}" }, id: id }
 *     remove: { method: DELETE, path: "/api/orders/{id}" }
 *   ```
 *   `data.recipe('order', request, { sku: 'A1' })` sends the create through the test's own request context (so the host
 *   guard, the declared hosts and the production block apply to it as to any call), names the record `rt-<run>-w<worker>-<n>`
 *   (`{name}`), takes the id from the answer's `id` field, and registers the remove so a record no test removed is swept when
 *   the worker ends. Only on `data: create`. The recipe holds no code and no secret: a path, a method, a body of text and
 *   numbers with `{field}` placeholders, and the name of the answer field that holds the id.
 * - **Leased golden records** (slice 3). When the environment declares `data: lease`, a test borrows one of the
 *   records a person keeps in the app for testing, listed per kind in `src/data/golden/<environment>.yml`, and says
 *   how to put it back: `data.lease('order', reset)`. Worker i (Playwright's parallel index) holds record i of each
 *   kind, so two workers never hold the same record without talking to each other (the provided accounts' rule); more
 *   workers than records is refused (DATA_LEASE_EXHAUSTED). The record is reset and let go when the test calls
 *   `release()`, else when the test ends, else when the worker ends; a reset that fails keeps the record held (no later
 *   test of the worker, nor of a worker restarted in its place, gets a dirty record: DATA_LEASE_IN_USE) and is tried again when the worker ends, which reports
 *   it (DATA_RESET_FAILED, the kind and index, never a value). Any other strategy refuses a lease
 *   (DATA_STRATEGY_NOT_LEASE); production-safe never leases (a reset is a write).
 */

/** A value of the data set: a plain value, or a SecretValue for a `secret:` entry. */
export type DataValue = string | number | boolean | SecretValue;

/** One record a test created, with its delete. */
export interface CreatedRecord {
  readonly name: string;
  /** Deletes it now (once); the sweep skips it afterwards. */
  remove(): Promise<void>;
}

/** One golden record a worker leased (slice 3). */
export interface LeasedRecord {
  /** The record's kind, as the golden file names it. */
  readonly kind: string;
  /** Its position in the kind's list (from 0): the worker's parallel index. */
  readonly index: number;
  /** The record's field (a `secret:` value is a SecretValue). Throws DATA_KEY_MISSING when the record has none. */
  get(field: string): DataValue;
  /** Whether the record has `field`. */
  has(field: string): boolean;
  /** Resets it now (once) and lets it go; a reset that fails keeps it held and is tried again when the worker ends. */
  release(): Promise<void>;
}

/** What a recipe needs of a request context (Playwright's APIRequestContext fits): one fetch with a method and a JSON body. */
export interface RecipeRequest {
  fetch(
    url: string,
    options: { method: string; data?: unknown },
  ): Promise<{ ok(): boolean; status(): number; json(): Promise<unknown> }>;
  /** Playwright's own: the session the context holds. Read once, when the record is made, to remove it later with a context of the kit's own. */
  storageState?(): Promise<unknown>;
  /** Playwright's own: a context the kit opened for a remove is disposed after it. */
  dispose?(): Promise<void>;
}

/** Options of one `data.recipe` call. */
export interface RecipeOptions {
  /**
   * How to open the request context the remove uses when the worker ends (the test's own `request` is closed by then). Default: the kit
   * opens one from the creating request's session (cookies) and the project's `baseURL` and `extraHTTPHeaders`. A test whose auth is
   * something else (a token it set on its own context, another base URL) passes its own way; the kit disposes the context after the remove.
   */
  removeVia?: () => Promise<RecipeRequest>;
}

/** A record a recipe made: the `rt-` name, the id the app gave it and its remove. */
export interface RecipeRecord extends CreatedRecord {
  /** The id the app answered with (text; the recipe's `id` field). */
  readonly id: string;
}

/** Puts a leased record back the way it was (it receives the record, to find it in the app). */
export type ResetLeasedRecord = (record: LeasedRecord) => Promise<void>;

export interface TestData {
  /** The data set's value for `key` (dotted for nested keys). Throws DATA_KEY_MISSING when the set has none. */
  get(key: string): DataValue;
  /** Whether the data set holds `key`. */
  has(key: string): boolean;
  /** The data set's keys, sorted. */
  keys(): string[];
  /** The next `rt-<run>-w<worker>-<n>` name for a record this worker creates (environment `data: create` only). */
  recordName(): string;
  /** Registers a record this worker created, so it is swept at the end if no test removed it. */
  created(name: string, remove: () => Promise<void>): CreatedRecord;
  /** Leases this worker's golden record of `kind` (environment `data: lease` only), with how to reset it after. */
  lease(kind: string, reset: ResetLeasedRecord): LeasedRecord;
  /**
   * Makes one record of `kind` by the environment's recipe (`src/data/recipes/<environment>.yml`, environment `data: create`
   * only) through `request`, the test's own (guarded) request context, and registers its removal for the sweep. `values` fills
   * the recipe's `{field}` placeholders (text, numbers, true/false); `{name}` is the record's `rt-` name.
   * Throws DATA_RECIPE_INVALID (no recipe for the kind, a placeholder without a value, a value that is not text, a number or
   * true/false, a value named `name` or `id`), DATA_RECIPE_FAILED (the app answered a status that is not 2xx, or a 2xx with no usable
   * id; the status only, never the body; a record made but unreadable is registered with the sweep and named) or DATA_STRATEGY_NOT_CREATE.
   */
  recipe(kind: string, request: RecipeRequest, values?: Readonly<Record<string, string | number | boolean>>, options?: RecipeOptions): Promise<RecipeRecord>;
  /**
   * A derived expected value as the text the test checks (slice 5): `data.derive('total = price * quantity + shipping')`
   * evaluates the formula in the declared grammar (derive.ts) over its inputs, each taken from `inputs` when given
   * (the case's own test data, as Robotesta writes it), else from the data set (a number). Never from the screen.
   * Throws DATA_DERIVE_INVALID (the grammar's code, an input that is not a number, a division by zero) or
   * DATA_KEY_MISSING (an input neither given nor in the set); the formula's names only, never a value.
   */
  derive(formula: string, inputs?: Readonly<Record<string, number>>): string;
}

export interface TestDataOptions {
  /** The test repository's root (the config helper's rootDir). */
  rootDir: string;
  /** The selected environment's name. */
  environment: string;
  /** The environment's declared strategy (null: not declared). */
  strategy: DataStrategy | null;
  /** A production-safe environment never creates records, whatever its strategy says. */
  productionSafe?: boolean;
  /** The run's secret provider. */
  secrets: SecretProvider;
  /** The run id (`local` on a laptop) and the worker process's index (never reused within a run), for record names. */
  run: string;
  worker: number;
  /** The worker's parallel index (Playwright's `parallelIndex`), which picks its golden records; default `worker`. */
  parallelIndex?: number;
  /**
   * Where the run keeps which golden records could not be reset (one marker file per run, kind and index), so a
   * worker restarted after the failed test (same parallel index, a new process) never leases the dirty record. The
   * fixture passes the project's output directory, which Playwright empties when a run starts. Absent: kept in this
   * process only.
   */
  stateDir?: string;
  /** The record name source (default: this worker's own counter); the `data` fixture shares it with the accounts. */
  nextName?: (worker: number) => string;
  /**
   * P8-4: opens a request context for a recipe's remove, from the session the creating request held. The sweep runs after the
   * tests, when the test's own `request` is closed, so the remove cannot use it (the `data` fixture passes one: the kit
   * guards every context it opens). Absent: the remove uses the request given to `recipe`, which must still be open then.
   */
  openRequest?: (storageState: unknown) => Promise<RecipeRequest>;
}

/** The data set's directory inside the test repository. */
export const DATA_SETS_DIR = path.join("src", "data", "sets");
/** The recipes' directory inside the test repository (P8-4). */
export const RECIPES_DIR = path.join("src", "data", "recipes");
/** The golden records' directory inside the test repository (slice 3). */
export const GOLDEN_RECORDS_DIR = path.join("src", "data", "golden");
const MAX_RECORDS_PER_KIND = 100;
const ENVIRONMENT = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const KEY_PART = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_KEYS = 2000;
const RECORD_NAME = /^rt-[a-z0-9][a-z0-9-]{0,39}-w\d{1,4}-\d{1,9}$/;

/** Flattens the parsed set into dotted keys; only scalars (text, number, true/false) are values. */
function flatten(value: YamlValue, prefix: string, out: Map<string, string | number | boolean>): void {
  if (value === null || Array.isArray(value)) throw new KitError("DATA_SET_INVALID", `${prefix || "the set"} must be a value or a map`);
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (!KEY_PART.test(k)) throw new KitError("DATA_SET_INVALID", "a key may hold letters, digits, - and _ only");
      flatten(v, prefix === "" ? k : `${prefix}.${k}`, out);
    }
    return;
  }
  if (prefix === "") throw new KitError("DATA_SET_INVALID", "the set must be a map");
  if (out.size >= MAX_KEYS) throw new KitError("DATA_SET_INVALID", `at most ${MAX_KEYS} keys`);
  out.set(prefix, value);
}

/**
 * Reads one per-environment YAML file of the test repository (`<dir>/<environment>.yml`), strictly.
 *
 * @param rootDir the repository's root. @param dir the file's directory inside it. @param environment its name.
 * @param label what a refusal calls the file before `<environment>.yml` ("" for the data set, "golden/" for golden records).
 * @returns the parsed file, or undefined when there is none.
 * @throws KitError DATA_SET_INVALID (environment name, a file outside the repository, size, YAML; a line number, never a line).
 */
function readEnvironmentYaml(rootDir: string, dir: string, environment: string, label: string): YamlValue | undefined {
  if (!ENVIRONMENT.test(environment)) throw new KitError("DATA_SET_INVALID", "the environment name cannot name a data set file");
  const relative = path.join(dir, `${environment}.yml`);
  const shown = `${label}${environment}.yml`;
  const file = path.join(rootDir, relative);
  if (!existsSync(file)) return undefined;
  const st = lstatSync(file);
  if (!st.isFile()) throw new KitError("DATA_SET_INVALID", `${shown} is not a regular file`);
  // The file, through any symlinked directory, must stay inside the repository.
  const root = realpathSync(rootDir);
  const real = realpathSync(file);
  if (real !== path.join(root, relative) && !real.startsWith(root + path.sep)) {
    throw new KitError("DATA_SET_INVALID", `${shown} is outside the repository`);
  }
  if (st.size > MAX_FILE_BYTES) throw new KitError("DATA_SET_INVALID", `${shown} is over ${MAX_FILE_BYTES} bytes`);
  try {
    return parseEnvYaml(readFileSync(file, "utf8"));
  } catch (err) {
    // The parser's message carries a line number and a reason, never the line's text.
    const detail = err instanceof KitError ? err.message.replace(/^ENV_FILE_INVALID:?\s*/, "") : "unreadable";
    throw new KitError("DATA_SET_INVALID", `${shown} ${detail}`);
  }
}

/** A scalar's value, a `secret:` one resolved through the provider. */
async function resolveScalar(v: string | number | boolean, secrets: SecretProvider): Promise<DataValue> {
  const secretName = typeof v === "string" ? parseSecretRef(v) : null;
  return secretName === null ? v : await secrets.get(secretName);
}

/**
 * Reads the environment's data set and resolves its `secret:` values.
 *
 * @returns the values by dotted key (an absent file is an empty set).
 * @throws KitError DATA_SET_INVALID (environment name, size, shape; a line number, never a line), SECRET_NAME_INVALID
 *   or SECRET_NOT_FOUND from the provider.
 */
export async function readDataSet(rootDir: string, environment: string, secrets: SecretProvider): Promise<Map<string, DataValue>> {
  const values = new Map<string, DataValue>();
  const parsed = readEnvironmentYaml(rootDir, DATA_SETS_DIR, environment, "");
  if (parsed === undefined) return values;
  const flat = new Map<string, string | number | boolean>();
  if (parsed !== null) flatten(parsed, "", flat);
  for (const [key, v] of flat) values.set(key, await resolveScalar(v, secrets));
  return values;
}

/**
 * Reads the environment's golden records (slice 3): `src/data/golden/<environment>.yml`, a map of kind to a list of
 * records, each a map of field to a plain value or a `secret:` reference.
 *
 * ```yaml
 * order:
 *   - { id: ORD-1001, total: 120 }
 *   - { id: ORD-1002, total: 80 }
 * ```
 *
 * @returns the records by kind, in the file's order (an absent file holds none).
 * @throws KitError DATA_SET_INVALID (shape, size; the kind and position, never a value), or the provider's errors.
 */
export async function readGoldenRecords(rootDir: string, environment: string, secrets: SecretProvider): Promise<Map<string, Map<string, DataValue>[]>> {
  const out = new Map<string, Map<string, DataValue>[]>();
  const parsed = readEnvironmentYaml(rootDir, GOLDEN_RECORDS_DIR, environment, "golden/");
  if (parsed === undefined || parsed === null) return out;
  const bad = (what: string): never => {
    throw new KitError("DATA_SET_INVALID", `golden/${environment}.yml: ${what}`);
  };
  if (typeof parsed !== "object" || Array.isArray(parsed)) bad("the file must be a map of kind to a list of records");
  let fields = 0;
  for (const [kind, list] of Object.entries(parsed as Record<string, YamlValue>)) {
    if (!KEY_PART.test(kind)) bad("a kind may hold letters, digits, - and _ only");
    if (!Array.isArray(list) || list.length === 0) bad(`${kind} must be a list of records`);
    if ((list as YamlValue[]).length > MAX_RECORDS_PER_KIND) bad(`${kind} has more than ${MAX_RECORDS_PER_KIND} records`);
    const records: Map<string, DataValue>[] = [];
    for (const [i, rec] of (list as YamlValue[]).entries()) {
      if (rec === null || typeof rec !== "object" || Array.isArray(rec)) bad(`${kind} record ${i} must be a map of fields`);
      const record = new Map<string, DataValue>();
      for (const [field, v] of Object.entries(rec as Record<string, YamlValue>)) {
        if (!KEY_PART.test(field)) bad(`${kind} record ${i}: a field may hold letters, digits, - and _ only`);
        if (v === null || typeof v === "object") bad(`${kind} record ${i}: ${field} must be a value`);
        if (++fields > MAX_KEYS) bad(`at most ${MAX_KEYS} fields`);
        record.set(field, await resolveScalar(v as string | number | boolean, secrets));
      }
      records.push(record);
    }
    out.set(kind, records);
  }
  return out;
}

/** One request of a recipe, as parsed. */
interface RecipeStep {
  method: string;
  /** The path with `{field}` placeholders; always starts with "/". */
  path: string;
  /** The body with `{field}` placeholders in its text values; undefined: no body. */
  body: Record<string, string | number | boolean> | undefined;
}

/** A parsed recipe: how to make and remove a record of one kind. */
export interface DataRecipe {
  create: RecipeStep & { idField: string[] };
  /** `missingIsRemoved`: a 404 from the remove counts as removed (the recipe says so; by default it is a failure the sweep reports). */
  remove: RecipeStep & { missingIsRemoved: boolean };
}

const RECIPE_PATH = /^\/[A-Za-z0-9._~\-/{}]{0,500}$/;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]{0,39})\}/g;
const RECORD_ID = /^[A-Za-z0-9_.:@=-]{1,128}$/;
const MAX_RECIPE_BODY_FIELDS = 40;

function recipeBad(kind: string, environment: string, what: string): never {
  throw new KitError("DATA_RECIPE_INVALID", `recipes/${environment}.yml: ${kind.slice(0, 64)} ${what}`);
}

function parseRecipeStep(kind: string, environment: string, which: "create" | "remove", raw: YamlValue | undefined, methods: readonly string[]): RecipeStep & { idField?: string[]; missingIsRemoved?: boolean } {
  const where = (what: string): never => recipeBad(kind, environment, `${which}: ${what}`);
  if (raw === undefined || raw === null || typeof raw !== "object" || Array.isArray(raw)) return where("must be a map");
  const allowed = which === "create" ? ["method", "path", "body", "id"] : ["method", "path", "missing_is_removed"];
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) where(`has an unknown key ${k.slice(0, 40)}`);
  const method = typeof raw.method === "string" ? raw.method.toUpperCase() : "";
  if (!methods.includes(method)) where(`method must be ${methods.join(" or ")}`);
  const p = raw.path;
  if (typeof p !== "string" || !RECIPE_PATH.test(p) || p.includes("//") || p.split("/").some((segment) => segment === "." || segment === "..")) where("path must be a path of this app starting with / (no host, query, '.' or '..' segment, or //)");
  // Placeholders in the path are the answer's `{id}` (remove) or `{name}`/`{field}` (create); anything else a "{" is refused.
  const pathText = p as string;
  if (pathText.replace(PLACEHOLDER, "").includes("{") || pathText.replace(PLACEHOLDER, "").includes("}")) where("path has a brace that is not a {field}");
  let body: RecipeStep["body"];
  if (raw.body !== undefined) {
    if (which === "remove") where("takes no body");
    if (raw.body === null || typeof raw.body !== "object" || Array.isArray(raw.body)) where("body must be a map of fields");
    body = {};
    let n = 0;
    for (const [field, v] of Object.entries(raw.body as Record<string, YamlValue>)) {
      if (!KEY_PART.test(field)) where("a body field may hold letters, digits, - and _ only");
      if (v === null || typeof v === "object") where(`body field ${field.slice(0, 40)} must be text, a number or true/false`);
      if (++n > MAX_RECIPE_BODY_FIELDS) where(`body has more than ${MAX_RECIPE_BODY_FIELDS} fields`);
      if (typeof v === "string" && v.startsWith("secret:")) where("body holds no secret: reference (a recipe is read from the repository)");
      body[field] = v as string | number | boolean;
    }
  }
  let idField: string[] | undefined;
  if (which === "create") {
    if (typeof raw.id !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,39}(\.[A-Za-z_][A-Za-z0-9_]{0,39}){0,3}$/.test(raw.id)) where("id must name the answer's field that holds the new record's id (dotted for a nested field)");
    idField = (raw.id as string).split(".");
  }
  // `missing_is_removed: true` (remove only): a 404 counts as removed. Default false: a wrong path or base URL must not read as success.
  const missing = raw.missing_is_removed;
  if (missing !== undefined && typeof missing !== "boolean") where("missing_is_removed must be true or false");
  return { method, path: pathText, body, ...(idField ? { idField } : {}), ...(which === "remove" ? { missingIsRemoved: missing === true } : {}) };
}

/**
 * Reads the environment's recipes: `src/data/recipes/<environment>.yml`, a map of kind to `{ create, remove }`.
 *
 * @returns the recipes by kind (an absent file holds none).
 * @throws KitError DATA_SET_INVALID (file, size, YAML) or DATA_RECIPE_INVALID (the kind and what is wrong, never a value).
 */
export function readRecipes(rootDir: string, environment: string): Map<string, DataRecipe> {
  const out = new Map<string, DataRecipe>();
  const parsed = readEnvironmentYaml(rootDir, RECIPES_DIR, environment, "recipes/");
  if (parsed === undefined || parsed === null) return out;
  if (typeof parsed !== "object" || Array.isArray(parsed)) throw new KitError("DATA_RECIPE_INVALID", `recipes/${environment}.yml: the file must be a map of kind to a recipe`);
  for (const [kind, recipe] of Object.entries(parsed)) {
    if (!KEY_PART.test(kind)) throw new KitError("DATA_RECIPE_INVALID", `recipes/${environment}.yml: a kind may hold letters, digits, - and _ only`);
    if (recipe === null || typeof recipe !== "object" || Array.isArray(recipe)) recipeBad(kind, environment, "must be a map with create and remove");
    const r = recipe as Record<string, YamlValue>;
    for (const k of Object.keys(r)) if (k !== "create" && k !== "remove") recipeBad(kind, environment, `has an unknown key ${k.slice(0, 40)}`);
    const create = parseRecipeStep(kind, environment, "create", r.create, ["POST", "PUT", "PATCH"]);
    const remove = parseRecipeStep(kind, environment, "remove", r.remove, ["DELETE", "POST"]);
    // Every record is removed: a recipe with no way to remove what it made is refused.
    out.set(kind, { create: create as DataRecipe["create"], remove: remove as DataRecipe["remove"] });
  }
  return out;
}

/**
 * Fills `{field}` placeholders in text from `fields`; a placeholder with no value is refused (never sent as the literal braces).
 * In a PATH a value is one path segment: percent-encoded, and `.` or `..` refused, so a value can never reach another endpoint.
 */
function fillPlaceholders(text: string, fields: ReadonlyMap<string, string | number | boolean>, kind: string, environment: string, inPath = false): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => {
    const v = fields.get(name);
    if (v === undefined) return recipeBad(kind, environment, `needs a value for {${name}}`);
    const t = String(v);
    if (!inPath) return t;
    if (t === "" || t === "." || t === "..") return recipeBad(kind, environment, `{${name}} cannot be a path segment`);
    return encodeURIComponent(t);
  });
}

/**
 * The worker's test data: the data set (read once) and the records its tests create.
 *
 * @returns the data; `endTest()`, which the kit calls when each test ends (it resets the golden records the test still
 *   holds); and `sweep()`, which the fixture calls when the worker ends (rt- records removed, leases reset).
 * @throws KitError from the data set or the golden file (read when the worker starts, `data: lease` only).
 */
export async function openTestData(options: TestDataOptions): Promise<{ data: TestData; endTest: () => Promise<void>; sweep: () => Promise<void> }> {
  const values = await readDataSet(options.rootDir, options.environment, options.secrets);
  const canLease = options.strategy === "lease" && options.productionSafe !== true;
  const golden = canLease ? await readGoldenRecords(options.rootDir, options.environment, options.secrets) : new Map<string, Map<string, DataValue>[]>();
  const slot = options.parallelIndex ?? options.worker;
  // Held leases by kind: the record and its reset. A reset that failed stays here.
  const held = new Map<string, { record: LeasedRecord; reset: ResetLeasedRecord }>();
  // A record whose reset failed is marked on disk for the rest of the run: the worker process that held it may be
  // replaced (Playwright restarts a worker after a failed test), and the new process must not lease it dirty.
  const marker = (kind: string): string | null =>
    options.stateDir === undefined ? null : path.join(options.stateDir, `dirty-${options.run}-${kind}-${slot}`);
  const resetOne = async (kind: string): Promise<void> => {
    const h = held.get(kind);
    if (!h) return;
    const m = marker(kind);
    // Let go only once it is back: a reset that fails keeps the record held, so no later test gets it dirty.
    try {
      await h.reset(h.record);
    } catch (err) {
      if (m !== null) {
        mkdirSync(path.dirname(m), { recursive: true });
        writeFileSync(m, "");
      }
      throw err;
    }
    held.delete(kind);
    if (m !== null) rmSync(m, { force: true });
  };
  let counter = 0;
  const nextName = options.nextName ?? ((worker: number) => runRecordName(options.run, worker, ++counter));
  const canCreate = options.strategy === "create" && options.productionSafe !== true;
  // The run id is checked when the worker starts, not at a test's first record.
  if (canCreate) runRecordName(options.run, options.worker, 1);
  // P8-4: the recipes are read when the worker starts, `data: create` only (a repository's other strategies never read them).
  const recipes = canCreate ? readRecipes(options.rootDir, options.environment) : new Map<string, DataRecipe>();
  const prefix = `rt-${options.run}-w${options.worker}-`;
  const open = new Map<string, () => Promise<void>>();
  const creating = () => {
    if (!canCreate) {
      const declared = options.productionSafe === true ? "production-safe" : `data: ${options.strategy ?? "none"}`;
      throw new KitError("DATA_STRATEGY_NOT_CREATE", `environment ${options.environment} declares ${declared}`);
    }
  };
  // The grammar's names are lower-cased: a data set key is found by its lower-cased spelling, and two keys that differ
  // only by case are not a number any formula may read.
  const byLower = new Map<string, string | null>();
  for (const k of values.keys()) byLower.set(k.toLowerCase(), byLower.has(k.toLowerCase()) ? null : k);
  const setNumber = (name: string): unknown => {
    const key = byLower.get(name);
    if (key === undefined) throw new KitError("DATA_KEY_MISSING", `${name.slice(0, 64)} in ${options.environment}.yml`);
    return key === null ? undefined : values.get(key);
  };
  const data: TestData = {
    get(key) {
      const v = values.get(key);
      if (v === undefined) throw new KitError("DATA_KEY_MISSING", `${key.slice(0, 200)} in ${options.environment}.yml`);
      return v;
    },
    has: (key) => values.has(key),
    keys: () => [...values.keys()].sort(),
    recordName() {
      creating();
      return nextName(options.worker);
    },
    created(name, remove) {
      creating();
      if (!RECORD_NAME.test(name) || !name.startsWith(prefix)) throw new KitError("DATA_RECORD_INVALID", "a record name comes from this worker's data.recordName()");
      if (open.has(name)) throw new KitError("DATA_RECORD_INVALID", `${name} is already registered`);
      open.set(name, remove);
      let removed = false;
      return {
        name,
        remove: async () => {
          if (removed) return;
          // Off the sweep list only once it is gone: a remove that fails here is tried again by the sweep.
          await remove();
          removed = true;
          open.delete(name);
        },
      };
    },
    async recipe(kind, request, values = {}, recipeOptions = {}) {
      creating();
      const recipe = recipes.get(kind);
      if (recipe === undefined) throw new KitError("DATA_RECIPE_INVALID", `recipes/${options.environment}.yml has no recipe for ${String(kind).slice(0, 64)}`);
      const given = new Map<string, string | number | boolean>();
      for (const [k, v] of Object.entries(values)) {
        // `name` and `id` are the kit's: the record's rt- name and the id the app answered with. A test's own value is never silently replaced.
        if (k === "name" || k === "id") throw new KitError("DATA_RECIPE_INVALID", `${String(kind).slice(0, 64)}: {${k}} is the kit's own placeholder; name your value another way`);
        if (!KEY_PART.test(k) || !(typeof v === "string" || typeof v === "number" || typeof v === "boolean")) throw new KitError("DATA_RECIPE_INVALID", `a value for ${String(kind).slice(0, 64)} must be text, a number or true/false`);
        given.set(k, v);
      }
      const name = nextName(options.worker);
      // `name` is the record's rt- name, always this worker's own.
      given.set("name", name);
      const send = async (step: RecipeStep, fields: ReadonlyMap<string, string | number | boolean>, via: RecipeRequest = request) => {
        const body = step.body === undefined ? undefined : Object.fromEntries(Object.entries(step.body).map(([k, v]) => [k, typeof v === "string" ? fillPlaceholders(v, fields, kind, options.environment) : v]));
        const url = fillPlaceholders(step.path, fields, kind, options.environment, true);
        return via.fetch(url, { method: step.method, ...(body === undefined ? {} : { data: body }) });
      };
      const made = await send(recipe.create, given);
      if (!made.ok()) throw new KitError("DATA_RECIPE_FAILED", `${String(kind).slice(0, 64)} create answered ${made.status()}`);
      // The create answered 2xx: the record EXISTS from here. Whatever goes wrong next, it is registered with the sweep (which then
      // reports its name) and the error names it, so a record the kit could not read an id for is never left behind unseen.
      const kitKind = String(kind).slice(0, 64);
      const orphan = (why: string): never => {
        data.created(name, async () => {
          throw new KitError("DATA_RECIPE_FAILED", `${kitKind} was made but its id could not be read`);
        });
        throw new KitError("DATA_RECIPE_FAILED", `${kitKind} create answered 2xx but ${why}; the record ${name} exists in the app and is reported when the worker ends`);
      };
      let answer: unknown;
      try {
        answer = await made.json();
      } catch {
        return orphan("no JSON");
      }
      let id: unknown = answer;
      for (const part of recipe.create.idField) id = id !== null && typeof id === "object" ? (id as Record<string, unknown>)[part] : undefined;
      // A number above 2^53 has already lost digits in JSON.parse: it cannot name the record. Ask the app for a text id.
      if (typeof id === "number" && !Number.isSafeInteger(id)) return orphan(`${recipe.create.idField.join(".")} is a number too large to read exactly (use a text id)`);
      const idText = typeof id === "number" ? String(id) : id;
      if (typeof idText !== "string" || !RECORD_ID.test(idText)) return orphan(`no usable ${recipe.create.idField.join(".")}`);
      const removeFields = new Map(given).set("id", idText);
      // The session of the request that made the record (cookies), read now: the sweep runs when that request is closed.
      let state: unknown;
      if (options.openRequest !== undefined && typeof request.storageState === "function") state = await request.storageState().catch(() => undefined);
      const record = data.created(name, async () => {
        // The test's own way to open a context for the remove (a token it set by hand), else the fixture's (cookies and project headers),
        // else the request given (which must still be open).
        const via = recipeOptions.removeVia !== undefined ? await recipeOptions.removeVia() : options.openRequest === undefined ? request : await options.openRequest(state);
        let gone;
        try {
          gone = await send(recipe.remove, removeFields, via);
        } finally {
          if (via !== request) await via.dispose?.().catch(() => undefined);
        }
        // Only a recipe that says `missing_is_removed: true` counts a 404 as removed: otherwise a wrong remove path or base URL would
        // read as success and the records would pile up unseen.
        if (!gone.ok() && !(recipe.remove.missingIsRemoved && gone.status() === 404)) throw new KitError("DATA_RECIPE_FAILED", `${kitKind} remove answered ${gone.status()}`);
      });
      return { name: record.name, id: idText, remove: record.remove };
    },
    derive(formula, inputs) {
      const parsed = parseDerivedExpectation(String(formula));
      if (typeof parsed === "string") throw new KitError("DATA_DERIVE_INVALID", parsed);
      const given = new Map<string, unknown>(Object.entries(inputs ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      // No prototype: a name can only ever be an own key (the grammar also refuses __proto__, constructor, prototype).
      const numbers: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const name of parsed.inputs) {
        const v = given.has(name) ? given.get(name) : setNumber(name);
        if (typeof v !== "number" || !Number.isFinite(v)) throw new KitError("DATA_DERIVE_INVALID", `${name} is not a number`);
        numbers[name] = v;
      }
      const text = derivedText(parsed, numbers);
      if (text === null) throw new KitError("DATA_DERIVE_INVALID", `${parsed.target} cannot be evaluated`);
      return text;
    },
    lease(kind, reset) {
      if (!canLease) {
        const declared = options.productionSafe === true ? "production-safe" : `data: ${options.strategy ?? "none"}`;
        throw new KitError("DATA_STRATEGY_NOT_LEASE", `environment ${options.environment} declares ${declared}`);
      }
      if (typeof reset !== "function") throw new KitError("DATA_RECORD_INVALID", "a lease names how to reset the record");
      const records = golden.get(kind);
      if (!records) throw new KitError("DATA_LEASE_EXHAUSTED", `golden/${options.environment}.yml has no ${kind.slice(0, 64)}`);
      const fields = records[slot];
      if (!fields) throw new KitError("DATA_LEASE_EXHAUSTED", `${kind} has ${records.length} record(s) for worker ${slot}`);
      if (held.has(kind)) throw new KitError("DATA_LEASE_IN_USE", `${kind} #${slot} is not reset yet`);
      const m = marker(kind);
      if (m !== null && existsSync(m)) throw new KitError("DATA_LEASE_IN_USE", `${kind} #${slot} could not be reset earlier in this run`);
      const record: LeasedRecord = {
        kind,
        index: slot,
        get(field) {
          const v = fields.get(field);
          if (v === undefined) throw new KitError("DATA_KEY_MISSING", `${field.slice(0, 64)} in ${kind} #${slot}`);
          return v;
        },
        has: (field) => fields.has(field),
        release: async () => {
          // Released once: a later call (or the test's end) finds it gone; a newer lease of the kind is not this one.
          if (held.get(kind)?.record === record) await resetOne(kind);
        },
      };
      held.set(kind, { record, reset });
      return record;
    },
  };
  /** Resets every lease still held; the ones that fail stay held. @returns the kinds that could not be reset. */
  const resetHeld = async (): Promise<string[]> => {
    const failed: string[] = [];
    for (const kind of [...held.keys()].reverse()) {
      try {
        await resetOne(kind);
      } catch {
        failed.push(`${kind} #${slot}`);
      }
    }
    return failed;
  };
  const resetFailed = (failed: string[]): KitError =>
    new KitError("DATA_RESET_FAILED", `${failed.length} golden record(s) could not be reset: ${failed.join(", ")}`);
  const endTest = async () => {
    const failed = await resetHeld();
    if (failed.length > 0) throw resetFailed(failed);
  };
  const sweep = async () => {
    // One strategy per environment: a worker holds leases or rt- records, never both; both are tried all the same.
    const unreset = await resetHeld();
    const failed: string[] = [];
    // Newest first: a record made from an earlier one goes before it.
    for (const [name, remove] of [...open.entries()].reverse()) {
      open.delete(name);
      try {
        await remove();
      } catch {
        failed.push(name);
      }
    }
    if (unreset.length > 0) throw resetFailed(unreset);
    // The names (not secret) so a person can remove them by hand; never the remove's own error text.
    if (failed.length > 0) {
      const shown = failed.slice(0, 10).join(", ") + (failed.length > 10 ? ` and ${failed.length - 10} more` : "");
      throw new KitError("DATA_SWEEP_FAILED", `${failed.length} rt- record(s) could not be removed: ${shown}`);
    }
  };
  return { data, endTest, sweep };
}
