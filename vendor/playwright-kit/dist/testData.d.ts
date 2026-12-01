import type { DataStrategy } from "./envFile.js";
import { type SecretProvider, type SecretValue } from "./secrets.js";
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
    fetch(url: string, options: {
        method: string;
        data?: unknown;
    }): Promise<{
        ok(): boolean;
        status(): number;
        json(): Promise<unknown>;
    }>;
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
export declare const DATA_SETS_DIR: string;
/** The recipes' directory inside the test repository (P8-4). */
export declare const RECIPES_DIR: string;
/** The golden records' directory inside the test repository (slice 3). */
export declare const GOLDEN_RECORDS_DIR: string;
/**
 * Reads the environment's data set and resolves its `secret:` values.
 *
 * @returns the values by dotted key (an absent file is an empty set).
 * @throws KitError DATA_SET_INVALID (environment name, size, shape; a line number, never a line), SECRET_NAME_INVALID
 *   or SECRET_NOT_FOUND from the provider.
 */
export declare function readDataSet(rootDir: string, environment: string, secrets: SecretProvider): Promise<Map<string, DataValue>>;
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
export declare function readGoldenRecords(rootDir: string, environment: string, secrets: SecretProvider): Promise<Map<string, Map<string, DataValue>[]>>;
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
    create: RecipeStep & {
        idField: string[];
    };
    /** `missingIsRemoved`: a 404 from the remove counts as removed (the recipe says so; by default it is a failure the sweep reports). */
    remove: RecipeStep & {
        missingIsRemoved: boolean;
    };
}
/**
 * Reads the environment's recipes: `src/data/recipes/<environment>.yml`, a map of kind to `{ create, remove }`.
 *
 * @returns the recipes by kind (an absent file holds none).
 * @throws KitError DATA_SET_INVALID (file, size, YAML) or DATA_RECIPE_INVALID (the kind and what is wrong, never a value).
 */
export declare function readRecipes(rootDir: string, environment: string): Map<string, DataRecipe>;
/**
 * The worker's test data: the data set (read once) and the records its tests create.
 *
 * @returns the data; `endTest()`, which the kit calls when each test ends (it resets the golden records the test still
 *   holds); and `sweep()`, which the fixture calls when the worker ends (rt- records removed, leases reset).
 * @throws KitError from the data set or the golden file (read when the worker starts, `data: lease` only).
 */
export declare function openTestData(options: TestDataOptions): Promise<{
    data: TestData;
    endTest: () => Promise<void>;
    sweep: () => Promise<void>;
}>;
export {};
