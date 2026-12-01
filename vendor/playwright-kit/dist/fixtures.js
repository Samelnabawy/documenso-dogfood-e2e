import path from "node:path";
import { test as base } from "@playwright/test";
import { AccountPool, runRecordName } from "./accountPool.js";
import { authStatePath, saveAuthState } from "./authDir.js";
import { loadRunPolicy } from "./envFile.js";
import { KitError } from "./errors.js";
import { activatePolicy, beginTest, endTest, endWorker, isActivePolicy } from "./runtime.js";
import { parseSecretRef, resolveValue, secretProviderFor } from "./secrets.js";
import { robotestaVaultClientForRun } from "./vaultClient.js";
import { assertNoRecording, assertSetupProject, PROJECT_ROLE_KEY, RUNTIME_KEY } from "./signIn.js";
import { openTestData } from "./testData.js";
function runId() {
    return process.env.ROBOTESTA_RUN_ID ?? "local";
}
// One worker is one process: this counter names every rt- record the process creates, accounts and data records alike.
// The name carries the process's workerIndex, which Playwright never reuses within a run (a worker restarted after a
// failed test gets a new one, its parallelIndex stays), so no two records of a run ever share a name (review of
// U-T2-S1-26 slice 2). The `worker` argument (the parallel index an account is matched to) does not name it.
let recordCounter = 0;
let processWorker = 0;
function nextRecordName(_worker) {
    recordCounter += 1;
    return runRecordName(runId(), processWorker, recordCounter);
}
// U-T2-S1-26 slice 3: the worker's "reset the golden records this test still holds", set by the `data` fixture once a
// worker uses it. The test-scoped gate calls it when each test ends, so a worker that never asks for `data` never
// opens its data set (and never resolves its secrets) because of this.
let endDataTest = null;
function metadataValue(metadata, key) {
    return metadata?.[key];
}
function runtimeOptions(metadata) {
    const o = metadataValue(metadata, RUNTIME_KEY);
    if (!o || typeof o.envFile !== "string")
        throw new KitError("ENV_FILE_MISSING", "use defineRobotestaConfig");
    return o;
}
/**
 * The kit's `test`: Playwright's own, with the signed environment's policy loaded and verified in
 * every worker and handed to the kit's runtime (src/runtime.ts), which guards every browser and
 * request context the worker creates. The gate selects production-safe tests and checks the base
 * URL; sign-in is available only in the setup project, with recording off.
 */
export const test = base.extend({
    vaultClient: [undefined, { option: true, scope: "worker" }],
    robotesta: [
        async ({}, use, workerInfo) => {
            const o = runtimeOptions(workerInfo.project.metadata);
            // The key comes from the run environment only; verified again in each worker.
            // Tests get a deep-frozen copy; the guard keeps its own private copy (runtime.ts).
            await use(activatePolicy(loadRunPolicy({ path: o.envFile, environment: o.environment })));
            endWorker();
        },
        { scope: "worker", auto: true },
    ],
    secrets: [
        async ({ robotesta, vaultClient }, use, workerInfo) => {
            const o = runtimeOptions(workerInfo.project.metadata);
            // U-T2-S1-27 PR A: without a client of its own, a Robotesta run uses Robotesta's (when its environment names one).
            await use(secretProviderFor(robotesta.secretsProvider, { dotenvPath: o.dotenvPath, vaultClient: vaultClient ?? robotestaVaultClientForRun(), run: runId(), aws: robotesta.secretsAws }));
        },
        { scope: "worker" },
    ],
    accounts: [
        async ({ robotesta }, use, workerInfo) => {
            processWorker = workerInfo.workerIndex;
            await use(new AccountPool({ run: runId(), provided: robotesta.accounts, nextName: nextRecordName }));
        },
        { scope: "worker" },
    ],
    data: [
        async ({ robotesta, secrets, playwright }, use, workerInfo) => {
            const o = runtimeOptions(workerInfo.project.metadata);
            processWorker = workerInfo.workerIndex;
            const { data, endTest, sweep } = await openTestData({
                rootDir: o.rootDir,
                environment: robotesta.environment,
                strategy: robotesta.data,
                productionSafe: robotesta.productionSafe,
                secrets,
                run: runId(),
                worker: workerInfo.workerIndex,
                parallelIndex: workerInfo.parallelIndex,
                // Empty at each run's start: which golden records this run could not reset (survives a worker restart).
                stateDir: path.join(workerInfo.project.outputDir, ".robotesta-data"),
                nextName: nextRecordName,
                // P8-4: a recipe's remove runs when the worker ends, after the test's own request is closed: it opens a context of its
                // own (guarded like every context the kit's runtime sees) from the session of the request that made the record.
                openRequest: (storageState) => playwright.request.newContext({
                    baseURL: workerInfo.project.use.baseURL,
                    extraHTTPHeaders: workerInfo.project.use.extraHTTPHeaders,
                    ...(storageState === undefined ? {} : { storageState: storageState }),
                }),
            });
            endDataTest = endTest;
            try {
                await use(data);
            }
            finally {
                endDataTest = null;
                await sweep();
            }
        },
        { scope: "worker" },
    ],
    robotestaGate: [
        async ({ robotesta, baseURL }, use, testInfo) => {
            if (!isActivePolicy(robotesta))
                throw new KitError("FIXTURE_OVERRIDDEN", "robotesta");
            // The setup project signs in (the declared sign-in call); every other test is selected here.
            if (robotesta.productionSafe && metadataValue(testInfo.project.metadata, PROJECT_ROLE_KEY) !== "setup") {
                const tags = testInfo.tags;
                if (!tags.includes("@prod-safe") || tags.some((t) => t.startsWith("@risk:"))) {
                    throw new KitError("TEST_NOT_PROD_SAFE", `environment ${robotesta.environment} runs @prod-safe tests without @risk: only`);
                }
            }
            const isSetup = metadataValue(testInfo.project.metadata, PROJECT_ROLE_KEY) === "setup";
            beginTest(testInfo.testId, baseURL, isSetup, testInfo._currentHookType);
            try {
                await use();
            }
            finally {
                try {
                    endTest();
                }
                finally {
                    // A golden record this test leased and did not release is reset now (a failed reset fails this test), even
                    // when the host guard's check above refuses the test.
                    await endDataTest?.();
                }
            }
        },
        { auto: true },
    ],
    storageState: async ({ storageState }, use, testInfo) => {
        const role = metadataValue(testInfo.project.metadata, PROJECT_ROLE_KEY);
        const o = metadataValue(testInfo.project.metadata, RUNTIME_KEY);
        const first = o?.roles[0];
        if (role === "setup")
            await use(undefined);
        else if ((role === "ui" || role === "api") && o && first)
            await use(authStatePath(o.rootDir, first, testInfo.parallelIndex));
        else
            await use(storageState);
    },
    signIn: async ({ browser, baseURL, accounts, secrets, trace, video, screenshot }, use, testInfo) => {
        await use(async (role, perform) => {
            assertSetupProject(testInfo);
            // The effective settings of this test, test.use included: a recording would hold the password.
            assertNoRecording({ trace, video, screenshot });
            const o = runtimeOptions(testInfo.project.metadata);
            // One signed-in session per worker of the run, each with its own leased account.
            for (let worker = 0; worker < testInfo.config.workers; worker += 1) {
                const lease = await accounts.lease(role, worker);
                // Guarded by the runtime; any tracing start in the setup project is refused at the protocol call.
                const context = await browser.newContext({ baseURL });
                try {
                    const page = await context.newPage();
                    const passwordName = parseSecretRef(lease.account.password);
                    if (passwordName === null)
                        throw new KitError("SECRET_NAME_INVALID", "an account password must be a secret: reference");
                    await perform({ page, username: await resolveValue(lease.account.username, secrets), password: await secrets.get(passwordName) });
                    await saveAuthState(context, o.rootDir, role, worker);
                }
                finally {
                    await context.close();
                    await lease.release();
                }
            }
        });
    },
});
export { expect } from "@playwright/test";
