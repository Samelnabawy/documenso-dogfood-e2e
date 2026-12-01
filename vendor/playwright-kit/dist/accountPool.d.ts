import type { DeclaredAccount } from "./envFile.js";
export interface PoolAccount {
    /** The lease's id: the declared index for provided accounts, the record name for created ones. */
    id: string;
    role: string;
    /** A literal user name or a `secret:` reference. */
    username: string;
    /** A `secret:` reference, resolved through the secret provider at sign-in. */
    password: string;
    created: boolean;
}
export interface AccountLease {
    readonly account: PoolAccount;
    release(): Promise<void>;
}
export interface CreatedAccountSource {
    create(name: string, role: string): Promise<{
        username: string;
        password: string;
    }>;
    remove(account: PoolAccount): Promise<void>;
}
export interface AccountPoolOptions {
    /** The run id (ROBOTESTA_RUN_ID; `local` on a laptop). */
    run: string;
    provided?: Record<string, DeclaredAccount[]>;
    create?: CreatedAccountSource;
    /**
     * The name of the next record a worker creates (U-T2-S1-26 slice 2: the `data` fixture's run records share it, so
     * a created account and a created data record of one worker never get the same `rt-` name). Default: the pool's own
     * counter.
     */
    nextName?: (worker: number) => string;
}
/** `rt-<run>-w<worker>-<n>`: the name of the n-th record a worker creates in a run. */
export declare function runRecordName(run: string, worker: number, n: number): string;
export declare class AccountPool {
    private readonly options;
    private readonly inUse;
    private readonly counters;
    constructor(options: AccountPoolOptions);
    /** Leases one account of `role` for `worker` (Playwright's `parallelIndex`). */
    lease(role: string, worker: number): Promise<AccountLease>;
    private makeLease;
}
