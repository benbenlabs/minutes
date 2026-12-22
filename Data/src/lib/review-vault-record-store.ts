import { ReviewWriteConflict } from "./review-write-conflict.ts";
import { nativeVaultLibraryFile } from "./native-vault.generated.mjs";

export type ReviewVaultRecords = ReadonlyMap<string, string | undefined>;
export type ReviewVaultRecordStore = {
  read: (keys: readonly string[]) => Promise<Map<string, string | undefined>>;
  commit: (expected: ReviewVaultRecords, changes: ReviewVaultRecords) => Promise<void>;
  // Optional for legacy test/adaptor implementations. Journal discovery must
  // fail explicitly when unavailable, never report an empty recovery library.
  listKeys?: (prefix: string, options?: { firstOnly?: boolean }) => Promise<string[]>;
  /** Read every record in a scope plus exact guard keys in ONE readonly
   * transaction. Never implement this as listKeys followed by separate reads. */
  readScope?: (
    prefix: string,
    keys: readonly string[],
    limits?: { maxRecords?: number; maxBytes?: number; maxGuardBytes?: number },
  ) => Promise<Map<string, string | undefined>>;
  /** Every record in ONE readonly transaction, for the format upgrade. */
  readAll?: () => Promise<Map<string, string>>;
};

// Format v2 database (docs/FORMAT_V2.md). The v1 database is only read, for
// the upgrade, until the owner's verified cleanup leaves a tombstone in it.
export const REVIEW_DATABASE = "minutes-review-v3";
export const LEGACY_REVIEW_DATABASE = "byline-review-v2";

const SNAPSHOT_MAX_RECORDS = 100_000;
const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;

/** Match TextEncoder exactly without allocating a second copy of a multi-MiB
 * record just to count it. encodeInto stops before a split scalar. Supply an
 * extra code unit so a pair on the input boundary is also seen as a pair. */
export function recordByteLength(value: string) {
  const encoder = new TextEncoder();
  const size = 64 * 1024;
  if (value.length <= size) return encoder.encode(value).byteLength;
  const buffer = new Uint8Array(size);
  let total = 0;
  for (let offset = 0; offset < value.length;) {
    const { read, written } = encoder.encodeInto(value.slice(offset, offset + size + 1), buffer);
    total += written;
    offset += read;
  }
  return total;
}

/** Same database/store as the existing review library: publishing an encrypted
 * value changes the exact baseline and stops an older plaintext tab's CAS writer.
 * Crypto MUST finish before entering this synchronous IDB transaction. */
export function createReviewVaultRecordStore(
  databaseName: string = REVIEW_DATABASE,
): ReviewVaultRecordStore {
  // Cache only the connection, never records, transactions, keys or plaintext.
  // A transaction still reads current values and owns its own CAS/durability.
  let connection: {
    promise: Promise<IDBDatabase> | null;
    database: IDBDatabase | null;
  } | null = null;
  function retire(database: IDBDatabase) {
    if (connection?.database === database) connection = null;
    database.close();
  }
  function open() {
    if (connection?.promise) return connection.promise;
    const pending: NonNullable<typeof connection> = { promise: null, database: null };
    connection = pending;
    pending.promise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      let settled = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("state"))
          request.result.createObjectStore("state");
      };
      request.onerror = request.onblocked = () => {
        settled = true;
        reject(
          new Error("Local review storage is unavailable or blocked. Keep this browser profile."),
        );
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        const database = request.result;
        pending.database = database;
        database.onversionchange = () => retire(database);
        database.onclose = () => {
          if (connection === pending) connection = null;
        };
        resolve(database);
      };
    }).catch((error: unknown) => {
      if (connection === pending) connection = null;
      throw error;
    });
    return pending.promise;
  }

  async function run(
    expected: ReviewVaultRecords | null,
    keys: readonly string[],
    changes: ReviewVaultRecords,
  ) {
    if (
      !keys.length ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => typeof key !== "string" || !key || key.length > 1024)
    )
      throw new Error("Invalid local review storage operation.");
    if ([...changes.keys()].some((key) => !expected?.has(key)))
      throw new Error("Every changed review record requires an exact baseline.");
    if (
      [...(expected?.values() ?? []), ...changes.values()].some(
        (value) => value !== undefined && typeof value !== "string",
      )
    )
      throw new Error("Only exact serialized review records can be committed.");
    const database = await open();
    return new Promise<Map<string, string | undefined>>((resolve, reject) => {
      let tx: IDBTransaction;
      let failure: Error | null = null;
      const values = new Map<string, string | undefined>();
      try {
        tx = expected
          ? database.transaction("state", "readwrite", { durability: "strict" })
          : database.transaction("state", "readonly");
        const store = tx.objectStore("state");
        const abort = (error: Error) => {
          failure ||= error;
          try {
            tx.abort();
          } catch {
            // A failed write/request can have already aborted this transaction.
            // Keep the original failure; onabort owns the rejected save outcome.
          }
        };
        for (const key of keys) {
          const request = store.get(key);
          request.onsuccess = () => {
            try {
              const value: unknown = request.result;
              if (value !== undefined && typeof value !== "string") {
                abort(
                  new Error("A saved review record has an unsupported type. Nothing was replaced."),
                );
                return;
              }
              if (expected && value !== expected.get(key)) {
                abort(new ReviewWriteConflict());
                return;
              }
              values.set(key, value);
              if (values.size !== keys.length || !expected) return;
              for (const [target, next] of changes) {
                if (next === undefined) store.delete(target);
                else store.put(next, target);
                const verify = store.get(target);
                verify.onsuccess = () => {
                  if (verify.result !== next)
                    abort(
                      new Error("Encrypted review verification failed. Nothing was committed."),
                    );
                };
              }
            } catch {
              abort(new Error("Local review storage could not finish. Keep your original data."));
            }
          };
        }
      } catch {
        retire(database);
        reject(new Error("Local review storage could not start. Keep your original data."));
        return;
      }
      tx.oncomplete = () => {
        if (failure) reject(failure);
        else resolve(values);
      };
      tx.onerror = () => {
        failure ||= new Error("Local review storage failed. No save was confirmed.");
      };
      tx.onabort = () => {
        reject(failure || new Error("Local review storage was interrupted."));
      };
    });
  }
  return {
    async readScope(prefix, keys, limits = {}) {
      const guards = [...keys];
      const maxRecords = limits.maxRecords ?? SNAPSHOT_MAX_RECORDS;
      const maxBytes = limits.maxBytes ?? SNAPSHOT_MAX_BYTES;
      // Optional, separate aggregate budget for exact guard values (the complete
      // library). Drafts/key names default to 64 MiB. Native collection may ask
      // for more, with both budgets together still capped at native file size.
      const maxGuardBytes = limits.maxGuardBytes ?? 0;
      const guardKeys = new Set(guards);
      if (
        typeof prefix !== "string" ||
        !/^[a-zA-Z0-9:_-]{1,256}$/.test(prefix) ||
        !guards.length ||
        new Set(guards).size !== guards.length ||
        guards.some(
          (key) => typeof key !== "string" || !key || key.length > 1024 || key.startsWith(prefix),
        ) ||
        !Number.isSafeInteger(maxRecords) ||
        maxRecords < guards.length ||
        maxRecords > SNAPSHOT_MAX_RECORDS ||
        !Number.isSafeInteger(maxBytes) ||
        maxBytes < 1 ||
        maxBytes > nativeVaultLibraryFile.MAX_FILE_BYTES ||
        !Number.isSafeInteger(maxGuardBytes) ||
        maxGuardBytes < 0 ||
        maxGuardBytes > nativeVaultLibraryFile.MAX_FILE_BYTES
      )
        throw new Error("Invalid local recovery snapshot scope or limit.");
      const database = await open();
      return new Promise<Map<string, string | undefined>>((resolve, reject) => {
        let tx: IDBTransaction | undefined;
        let failure: Error | null = null;
        const values = new Map<string, string | undefined>();
        let bytes = 0;
        let guardBytes = 0;
        const fail = () => {
          failure ||= new Error(
            "The saved recovery snapshot could not be read completely. Keep this browser profile and retry; no partial backup was produced.",
          );
          try {
            tx?.abort();
          } catch {
            // An earlier request may already have aborted the transaction.
            // Its onabort remains responsible for rejecting this snapshot.
          }
        };
        const accept = (key: string, value: unknown) => {
          if (
            key.length > 1024 ||
            values.has(key) ||
            (value !== undefined && typeof value !== "string")
          )
            throw Error();
          const separateGuard = maxGuardBytes > 0 && guardKeys.has(key);
          if (
            values.size >= maxRecords ||
            key.length > maxBytes - bytes ||
            (value?.length ?? 0) >
              (separateGuard ? maxGuardBytes - guardBytes : maxBytes - bytes - key.length)
          )
            throw Error();
          bytes += new TextEncoder().encode(key).byteLength;
          if (value !== undefined) {
            const valueBytes = recordByteLength(value);
            if (separateGuard) guardBytes += valueBytes;
            else bytes += valueBytes;
          }
          if (
            bytes > maxBytes ||
            guardBytes > maxGuardBytes ||
            bytes + guardBytes > nativeVaultLibraryFile.MAX_FILE_BYTES
          )
            throw Error();
          values.set(key, value);
        };
        try {
          tx = database.transaction("state", "readonly");
          tx.oncomplete = () => {
            resolve(values);
          };
          tx.onerror = () => {
            // Native request errors abort the transaction; do not preventDefault.
          };
          tx.onabort = () => {
            reject(
              failure ||
                new Error(
                  "The saved recovery snapshot was interrupted. Retry without clearing browser data.",
                ),
            );
          };
          const source = tx.objectStore("state");
          // Enqueue all requests synchronously. No crypto or awaited work inside
          // the transaction; completion, not a cursor/request success, publishes.
          for (const key of guards) {
            const request = source.get(key);
            request.onsuccess = () => {
              try {
                accept(key, request.result);
              } catch {
                fail();
              }
            };
          }
          // The prefix is restricted to ASCII. Its lexicographic successor
          // includes even malformed Unicode-suffixed keys so they cannot hide
          // outside a prefix + U+FFFF range and create a false complete backup.
          const afterScope =
            prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
          const request = source.openCursor(IDBKeyRange.bound(prefix, afterScope, false, true));
          request.onsuccess = () => {
            try {
              const cursor = request.result;
              if (!cursor) return;
              if (typeof cursor.key !== "string" || !cursor.key.startsWith(prefix)) throw Error();
              accept(cursor.key, cursor.value);
              cursor.continue();
            } catch {
              fail();
            }
          };
        } catch {
          if (tx) fail();
          else {
            retire(database);
            reject(
              new Error(
                "The saved recovery snapshot could not start. Keep this browser profile and retry.",
              ),
            );
          }
        }
      });
    },
    async listKeys(prefix: string, options?: { firstOnly?: boolean }) {
      if (typeof prefix !== "string" || !/^[a-zA-Z0-9:_-]{1,256}$/.test(prefix))
        throw new Error("Invalid local recovery key scope.");
      const database = await open();
      return new Promise<string[]>((resolve, reject) => {
        let tx: IDBTransaction;
        const keys: string[] = [];
        try {
          tx = database.transaction("state", "readonly");
          const afterScope =
            prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
          const request = tx
            .objectStore("state")
            .openKeyCursor(IDBKeyRange.bound(prefix, afterScope, false, true));
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            if (typeof cursor.key !== "string" || !cursor.key.startsWith(prefix)) {
              tx.abort();
              return;
            }
            keys.push(cursor.key);
            // Orphan checks need one matching key. Full inventories still enumerate the range.
            if (!options?.firstOnly) cursor.continue();
          };
        } catch {
          retire(database);
          reject(
            new Error(
              "Unfinished-work copies could not be listed. Keep this browser profile and retry.",
            ),
          );
          return;
        }
        tx.oncomplete = () => {
          resolve(keys);
        };
        tx.onerror = () => {
          /* The transaction abort reports the failure. */
        };
        tx.onabort = () => {
          reject(
            new Error("Unfinished-work discovery was interrupted. No empty result was confirmed."),
          );
        };
      });
    },
    async readAll() {
      const database = await open();
      return new Promise<Map<string, string>>((resolve, reject) => {
        const values = new Map<string, string>();
        let bytes = 0;
        let tx: IDBTransaction;
        try {
          tx = database.transaction("state", "readonly");
          const request = tx.objectStore("state").openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const value: unknown = cursor.value;
            bytes += typeof value === "string" ? value.length : 0;
            if (
              typeof cursor.key !== "string" ||
              typeof value !== "string" ||
              bytes > nativeVaultLibraryFile.MAX_FILE_BYTES
            ) {
              tx.abort();
              return;
            }
            values.set(cursor.key, value);
            cursor.continue();
          };
        } catch {
          retire(database);
          reject(
            new Error("Saved reviews could not be read. Keep this browser profile and retry."),
          );
          return;
        }
        tx.oncomplete = () => resolve(values);
        tx.onerror = () => {
          /* The transaction abort reports the failure. */
        };
        tx.onabort = () =>
          reject(
            new Error(
              "Saved reviews could not be read completely. Nothing was changed. Keep this browser profile.",
            ),
          );
      });
    },
    read: (keys) => run(null, [...keys], new Map()),
    async commit(expected, changes) {
      await run(new Map(expected), [...expected.keys()], new Map(changes));
    },
  };
}
