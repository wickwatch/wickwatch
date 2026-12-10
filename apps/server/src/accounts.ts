import { AdapterError, type AccountStats, type Credentials, type Deal } from "@wickwatch/core";
import type { Db } from "./db";
import type { Cipher } from "./security/cipher";

/** A broker account known to wickwatch, with a way to get its (decrypted) credentials. */
export interface AccountEntry {
  /** Database id. */
  id: number;
  number: string;
  displayName: string;
  broker: string;
  currency: string;
  /** Stored login used for the broker; missing if there is none. */
  credentialId?: number;
  credentialLabel?: string;
  /**
   * Set while the user paused the account, with its stats from then and the deals of the days that may still run then
   * (see services/account-pause.ts).
   */
  paused?: { since: string; stats: AccountStats; deals: Deal[] };
  credentials(): Promise<Credentials>;
}

export interface AccountDirectory {
  list(): Promise<AccountEntry[]>;
}

export async function findAccount(directory: AccountDirectory, number: string): Promise<AccountEntry | undefined> {
  return (await directory.list()).find((a) => a.number === number);
}

export async function findAccountById(directory: AccountDirectory, id: number): Promise<AccountEntry | undefined> {
  return (await directory.list()).find((a) => a.id === id);
}

/** Database id of the account with this number. */
export async function findAccountId(directory: AccountDirectory, number: string): Promise<number | undefined> {
  return (await findAccount(directory, number))?.id;
}

/** A stored login with its secret decrypted, for a call to the broker. */
export function decryptCredential(cipher: Cipher, row: { login: string; secret: string }): Credentials {
  return { login: row.login, secret: cipher.decrypt(row.secret, "credential-secret") };
}

/** Accounts of the active broker adapter, stored in the database. Secrets are decrypted only on use. */
export function dbAccountDirectory(db: Db, cipher: Cipher | undefined, brokerId: string): AccountDirectory {
  return {
    async list() {
      const rows = await db
        .selectFrom("accounts")
        .leftJoin("credentials", "credentials.id", "accounts.credential_id")
        .select([
          "accounts.id",
          "accounts.number",
          "accounts.display_name",
          "accounts.broker",
          "accounts.currency",
          "accounts.credential_id",
          "accounts.paused_since",
          "accounts.paused_stats",
          "credentials.label as credential_label",
          "credentials.login",
          "credentials.secret",
        ])
        .where("accounts.adapter", "=", brokerId)
        .orderBy("accounts.id")
        .execute();

      return rows.map((row) => {
        const paused = readPaused(row.paused_since, row.paused_stats);
        return {
          id: row.id,
          number: row.number,
          displayName: row.display_name,
          broker: row.broker,
          currency: row.currency,
          ...(row.credential_id !== null ? { credentialId: row.credential_id } : {}),
          ...(row.credential_label ? { credentialLabel: row.credential_label } : {}),
          ...(paused ? { paused } : {}),
          credentials: () => {
            const { login, secret } = row;
            if (!cipher) return Promise.reject(new AdapterError("unavailable", "MASTER_KEY is not set"));
            if (login === null || secret === null) {
              return Promise.reject(new AdapterError("auth_failed", `No credentials for account ${row.number}`));
            }
            return Promise.resolve(decryptCredential(cipher, { login, secret }));
          },
        };
      });
    },
  };
}

/** The stored pause of an account; without readable stats it is left out, and the account shows as paused without figures. */
function readPaused(since: string | null, stats: string | null): AccountEntry["paused"] {
  if (since === null || stats === null) return undefined;
  try {
    // `{ stats, deals }`; 0.13.0 kept the stats alone.
    const stored = JSON.parse(stats) as { stats?: unknown; deals?: unknown } | null;
    const value = (stored && "stats" in stored ? stored.stats : stored) as Partial<AccountStats> | null;
    if (typeof value?.balance !== "number" || typeof value.equity !== "number" || typeof value.time !== "string") {
      return undefined;
    }
    const deals = stored && Array.isArray(stored.deals) ? (stored.deals as Deal[]) : [];
    return { since, stats: value as AccountStats, deals };
  } catch {
    return undefined;
  }
}
