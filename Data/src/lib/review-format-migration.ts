import {
  nativeVaultCore as V,
  nativeVaultBackup as B,
  nativeVaultBackupSet as C,
} from "./native-vault.generated.mjs";
import type { ReviewVaultRecordStore } from "./review-vault-record-store.ts";
import type { ReviewVaultCredential, ReviewVaultHeader } from "./review-vault.ts";

/** Format v2 website persistence (docs/FORMAT_V2.md, "Website migration").
 * The v1 database is read, copied record by record under v2 names, verified
 * and committed atomically behind a marker. It is never written here. */
export const REVIEW_LIBRARY = "minutes-review-state-v3";
export const LEGACY_REVIEW_LIBRARY = "byline-review-state-v2";
export const REVIEW_MIGRATION_MARKER = "minutes-review-migration";
export const REVIEW_MIGRATED_FROM = "minutes-review-migrated-from";
const SOURCE = ":before-local-vault-v1";
const HISTORY = ":before-version-history-v2";
const ENCRYPTED = ":encrypted-vault-v1";
const LEGACY_NATIVE = "sureminutes-review-native:v1:";
const LEGACY_DRAFTS = "sureminutes-review-drafts:v1:";
const LEGACY_LIBRARY_EVIDENCE = "byline:v2:library-evidence:";
// Bounded IndexedDB transactions while staging; the final one re-checks all.
const BATCH_RECORDS = 64;
const BATCH_BYTES = 16 * 1024 * 1024;

export class ReviewFormatMigrationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ReviewFormatMigrationError";
    this.code = code;
  }
}
const unrecognised = () =>
  new ReviewFormatMigrationError(
    "review-upgrade-unrecognised",
    "This browser holds review data the upgrade does not recognise. Nothing was changed. Keep this browser profile and your backups.",
  );
const unverified = () =>
  new ReviewFormatMigrationError(
    "review-upgrade-unverified",
    "The upgraded copy of your reviews could not be verified. Your reviews are unchanged in the previous format. Keep this browser profile and try again.",
  );

type Wrapper = "state" | "native" | "draft";
type Plan = {
  from: string;
  to: string;
  // Encrypted records carry their own name inside the authenticated wrapper.
  wrapper?: { kind: Wrapper; from: string; to: string };
};
const WRAPPERS: Record<Wrapper, readonly [string, string]> = {
  state: ["minutes-review-state", "sureminutes-review-state"],
  native: ["minutes-review-native-source-record", "sureminutes-review-native-source-record"],
  draft: ["minutes-review-draft-state", "sureminutes-review-draft-state"],
};

/** The v2 key (and wrapper name) for every v1 record, or a refusal. A null
 * vault ID means a pre-vault plaintext library. */
function planRecord(name: string, vaultId: string | null): Plan {
  const encrypted = vaultId !== null;
  if (name === LEGACY_REVIEW_LIBRARY)
    return encrypted
      ? {
          from: name,
          to: REVIEW_LIBRARY,
          wrapper: { kind: "state", from: LEGACY_REVIEW_LIBRARY, to: REVIEW_LIBRARY },
        }
      : { from: name, to: REVIEW_LIBRARY };
  for (const suffix of [SOURCE, HISTORY]) {
    // Retained plaintext copies are copied exactly in either mode.
    if (name === `${LEGACY_REVIEW_LIBRARY}${suffix}`)
      return { from: name, to: `${REVIEW_LIBRARY}${suffix}` };
    if (encrypted && name === `${LEGACY_REVIEW_LIBRARY}${suffix}${ENCRYPTED}`)
      return {
        from: name,
        to: `${REVIEW_LIBRARY}${suffix}${ENCRYPTED}`,
        wrapper: {
          kind: "state",
          from: `${LEGACY_REVIEW_LIBRARY}${suffix}`,
          to: `${REVIEW_LIBRARY}${suffix}`,
        },
      };
  }
  if (vaultId === null) throw unrecognised();
  const native = `${LEGACY_NATIVE}${vaultId}:`;
  if (name.startsWith(native)) {
    const inner = name.slice(native.length);
    const renamed =
      inner === "revision"
        ? inner
        : inner.startsWith(LEGACY_LIBRARY_EVIDENCE)
          ? `minutes:v3:library-evidence:${inner.slice(LEGACY_LIBRARY_EVIDENCE.length)}`
          : null;
    if (renamed === null) throw unrecognised();
    return {
      from: name,
      to: `minutes-review-native:v2:${vaultId}:${renamed}`,
      wrapper: { kind: "native", from: inner, to: renamed },
    };
  }
  const drafts = `${LEGACY_DRAFTS}${vaultId}:`;
  if (name.startsWith(drafts)) {
    const rest = name.slice(drafts.length);
    if (!/^[0-9a-f-]{36}:(anchor|snapshot|closed)$/.test(rest)) throw unrecognised();
    return {
      from: name,
      to: `minutes-review-drafts:v2:${vaultId}:${rest}`,
      wrapper: {
        kind: "draft",
        from: `sureminutes-review-draft:v1:${rest}`,
        to: `minutes-review-draft:v2:${rest}`,
      },
    };
  }
  throw unrecognised();
}

const isSet = (raw: string) => {
  try {
    return [C.FORMAT, C.LEGACY_FORMAT].includes(
      JSON.parse(raw.trim().replace(/^\uFEFF/, "")).format,
    );
  } catch {
    throw unverified();
  }
};
async function openWrapper(raw: string, header: ReviewVaultHeader, key: CryptoKey) {
  const text = isSet(raw)
    ? await C.openFileWithKey(raw, header, key)
    : await B.openTextWithKey(raw, header, key);
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unverified();
  return value as Record<string, unknown>;
}
async function sealWrapper(
  wrapper: Record<string, unknown>,
  kind: Wrapper,
  header: ReviewVaultHeader,
  key: CryptoKey,
) {
  const text = JSON.stringify(wrapper);
  // Library records may need the multi-part codec; drafts and sources never do.
  return kind === "state" && new TextEncoder().encode(text).byteLength > B.MAX_PLAINTEXT_BYTES
    ? C.sealFile(header, key, text)
    : B.sealText(header, key, text);
}

/** SHA-256 over every key and exact value, so cleanup can prove the v1
 * database is unchanged since the upgrade read it. */
export async function digestRecords(records: ReadonlyMap<string, string>) {
  const ordered = [...records].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const bytes = new TextEncoder().encode(JSON.stringify(ordered));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
export function migratedFromRecord(digest: string) {
  return JSON.stringify({
    format: REVIEW_MIGRATED_FROM,
    version: 1,
    database: "byline-review-v2",
    digest,
  });
}
export function parseMigratedFrom(raw: string | undefined) {
  if (raw === undefined) return null;
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    (value as { format?: unknown }).format !== REVIEW_MIGRATED_FROM ||
    !/^[0-9a-f]{64}$/.test(String((value as { digest?: unknown }).digest))
  )
    throw unrecognised();
  return value as { digest: string };
}
/** Replaces the v1 library after cleanup so an older website build fails
 * closed (its storage-record validation rejects it) instead of offering setup. */
export const LEGACY_TOMBSTONE = JSON.stringify({
  format: "minutes-review-moved",
  version: 2,
  movedTo: "minutes-review-v3",
});

async function readAll(store: ReviewVaultRecordStore) {
  if (!store.readAll) throw unrecognised();
  return store.readAll();
}

/** Clear an interrupted upgrade's staged copies. Only a marker without a
 * library proves they are uncommitted; anything else is kept as evidence. */
async function clearInterrupted(store: ReviewVaultRecordStore) {
  const current = await readAll(store);
  if (!current.size) return;
  if (current.has(REVIEW_LIBRARY) || !current.has(REVIEW_MIGRATION_MARKER))
    throw new ReviewFormatMigrationError(
      "review-upgrade-conflict",
      "Saved review data already exists in the current format without its library. Nothing was changed. Keep this browser profile for recovery.",
    );
  await store.commit(current, new Map([...current.keys()].map((name) => [name, undefined])));
}

async function commitStaged(store: ReviewVaultRecordStore, staged: Map<string, string>) {
  const marker = JSON.stringify({ format: REVIEW_MIGRATION_MARKER, version: 1 });
  await store.commit(
    new Map([[REVIEW_MIGRATION_MARKER, undefined]]),
    new Map([[REVIEW_MIGRATION_MARKER, marker]]),
  );
  const library = staged.get(REVIEW_LIBRARY);
  if (library === undefined) throw unverified();
  let batch = new Map<string, string>();
  let bytes = 0;
  const flush = async () => {
    if (!batch.size) return;
    await store.commit(new Map([...batch.keys()].map((name) => [name, undefined])), batch);
    batch = new Map();
    bytes = 0;
  };
  for (const [name, value] of staged) {
    if (name === REVIEW_LIBRARY || name === REVIEW_MIGRATED_FROM) continue;
    batch.set(name, value);
    bytes += value.length;
    if (batch.size >= BATCH_RECORDS || bytes >= BATCH_BYTES) await flush();
  }
  await flush();
  // One transaction re-checks every staged value, then publishes the library.
  const expected = new Map<string, string | undefined>(
    [...staged].filter(([name]) => name !== REVIEW_LIBRARY && name !== REVIEW_MIGRATED_FROM),
  );
  expected.set(REVIEW_MIGRATION_MARKER, marker);
  expected.set(REVIEW_LIBRARY, undefined);
  expected.set(REVIEW_MIGRATED_FROM, undefined);
  await store.commit(
    expected,
    new Map<string, string | undefined>([
      [REVIEW_LIBRARY, library],
      [REVIEW_MIGRATED_FROM, staged.get(REVIEW_MIGRATED_FROM)],
      [REVIEW_MIGRATION_MARKER, undefined],
    ]),
  );
  const actual = await readAll(store);
  if (
    actual.size !== staged.size ||
    [...staged].some(([name, value]) => actual.get(name) !== value)
  )
    throw unverified();
}

/** Copy a v1 plaintext (pre-vault) library exactly. No credential exists yet. */
export async function migratePlaintextReviews(
  legacy: ReviewVaultRecordStore,
  store: ReviewVaultRecordStore,
) {
  const records = await readAll(legacy);
  const staged = new Map<string, string>();
  for (const [name, value] of records) {
    const plan = planRecord(name, null);
    if (plan.wrapper) throw unrecognised();
    staged.set(plan.to, value);
  }
  if (!staged.has(REVIEW_LIBRARY)) throw unrecognised();
  staged.set(REVIEW_MIGRATED_FROM, migratedFromRecord(await digestRecords(records)));
  await clearInterrupted(store);
  await commitStaged(store, staged);
}

/** Upgrade an encrypted v1 review vault on its first unlock with the given
 * credential. A passphrase rebuilds the password wrap under v2; a recovery
 * key keeps both v1-bound wraps, so the previous passphrase still works. */
export async function migrateEncryptedReviews(
  legacy: ReviewVaultRecordStore,
  store: ReviewVaultRecordStore,
  credential: string,
  method: ReviewVaultCredential,
) {
  const records = await readAll(legacy);
  const raw = records.get(LEGACY_REVIEW_LIBRARY);
  if (raw === undefined) throw unrecognised();
  const parsed = JSON.parse(raw.trim().replace(/^\uFEFF/, ""));
  const legacyHeader: ReviewVaultHeader = isSet(raw) ? C.inspectHeader(raw) : parsed.header;
  V.validateHeader(legacyHeader);
  if (V.generation(legacyHeader) !== 1) throw unrecognised();
  const secret =
    method === "recovery"
      ? await V.recover(legacyHeader, credential)
      : await V.unlock(legacyHeader, credential);
  try {
    const header = await V.upgradeHeader(
      legacyHeader,
      secret,
      method === "passphrase" ? credential : undefined,
    );
    const key = await V.importDataKey(secret);
    const staged = new Map<string, string>();
    for (const [name, value] of records) {
      const plan = planRecord(name, legacyHeader.vaultId);
      if (!plan.wrapper) {
        staged.set(plan.to, value);
        continue;
      }
      const { kind, from, to } = plan.wrapper;
      const wrapper = await openWrapper(value, legacyHeader, key);
      if (!WRAPPERS[kind].includes(String(wrapper.format)) || wrapper.name !== from)
        throw unverified();
      // Same field order and exact value; only the label and name change.
      const next = { ...wrapper, format: WRAPPERS[kind][0], name: to };
      const sealed = await sealWrapper(next, kind, header, key);
      const check = await openWrapper(sealed, header, key);
      if (JSON.stringify(check) !== JSON.stringify(next) || check.value !== wrapper.value)
        throw unverified();
      staged.set(plan.to, sealed);
    }
    staged.set(REVIEW_MIGRATED_FROM, migratedFromRecord(await digestRecords(records)));
    await clearInterrupted(store);
    await commitStaged(store, staged);
    return header;
  } finally {
    secret.fill(0);
  }
}
