import type { DeclaredAccount } from "./envFile.js";
import { KitError } from "./errors.js";

/**
 * The account pool (VISION §10 "Data and accounts"). Each Playwright worker leases its own
 * account per role, so parallel tests never share a session:
 * - **provided** accounts (the admin's, declared in robotesta.env.yml) go to workers by their
 *   parallel index: worker i holds account i, so no two worker processes ever pick the same one
 *   without having to talk to each other; more workers than accounts is refused (POOL_EXHAUSTED);
 * - **created** accounts are named `rt-<run>-w<worker>-<n>`, made through the given callback and
 *   removed on release (Robotesta creating them is switch 9, not the kit).
 */

const RUN_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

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
  create(name: string, role: string): Promise<{ username: string; password: string }>;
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
export function runRecordName(run: string, worker: number, n: number): string {
  if (!RUN_ID.test(run)) throw new KitError("RUN_ID_INVALID");
  if (!Number.isInteger(worker) || worker < 0 || !Number.isInteger(n) || n < 1) throw new KitError("RUN_ID_INVALID", "worker or n");
  return `rt-${run}-w${worker}-${n}`;
}

export class AccountPool {
  private readonly inUse = new Set<string>();
  private readonly counters = new Map<number, number>();

  constructor(private readonly options: AccountPoolOptions) {
    if (!RUN_ID.test(options.run)) throw new KitError("RUN_ID_INVALID");
  }

  /** Leases one account of `role` for `worker` (Playwright's `parallelIndex`). */
  async lease(role: string, worker: number): Promise<AccountLease> {
    if (!ROLE.test(role)) throw new KitError("ROLE_INVALID");
    if (!Number.isInteger(worker) || worker < 0) throw new KitError("POOL_EXHAUSTED", "worker index");
    const provided = this.options.provided?.[role];
    if (provided) {
      const declared = provided[worker];
      if (!declared) throw new KitError("POOL_EXHAUSTED", `role ${role} has ${provided.length} account(s) for worker ${worker}`);
      const key = `${role}#${worker}`;
      if (this.inUse.has(key)) throw new KitError("POOL_ACCOUNT_IN_USE", `role ${role} worker ${worker}`);
      this.inUse.add(key);
      const account: PoolAccount = { id: `${role}-${worker}`, role, username: declared.username, password: declared.password, created: false };
      return this.makeLease(key, account, async () => undefined);
    }
    const source = this.options.create;
    if (!source) throw new KitError("POOL_ROLE_UNKNOWN", role);
    let name: string;
    if (this.options.nextName) {
      name = this.options.nextName(worker);
    } else {
      const n = (this.counters.get(worker) ?? 0) + 1;
      this.counters.set(worker, n);
      name = runRecordName(this.options.run, worker, n);
    }
    const made = await source.create(name, role);
    const account: PoolAccount = { id: name, role, username: made.username, password: made.password, created: true };
    this.inUse.add(name);
    return this.makeLease(name, account, () => source.remove(account));
  }

  private makeLease(key: string, account: PoolAccount, onRelease: () => Promise<void>): AccountLease {
    let released = false;
    return {
      account,
      release: async () => {
        if (released) throw new KitError("LEASE_ALREADY_RELEASED", account.id);
        released = true;
        this.inUse.delete(key);
        await onRelease();
      },
    };
  }
}
