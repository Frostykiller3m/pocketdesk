/**
 * Offline snapshot in IndexedDB: the workspace list and recap summaries, so the offline page has
 * something useful to show. Never secrets, never tokens. Not written in Lab mode; logout clears it.
 */
const DB = "pocketdesk";
const STORE = "snapshot";

export interface OfflineWorkspace {
  id: string;
  name: string;
  template: string;
  status: string;
  lastUsedAt: string | null;
}
export interface OfflineRecap {
  workspaceName: string;
  createdAt: string;
  summary: string;
  nextSteps: string[];
}
export interface Snapshot {
  workspaces?: OfflineWorkspace[];
  recaps?: OfflineRecap[];
  savedAt?: string;
}

export const isLab = () =>
  typeof document !== "undefined" && document.documentElement.dataset.lab === "1";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadSnapshot(): Promise<Snapshot> {
  if (typeof indexedDB === "undefined") return {};
  return ((await tx("readonly", (s) => s.get("v1")).catch(() => undefined)) as Snapshot) ?? {};
}

/** Merge a partial update into the snapshot (best effort, never throws). */
export async function saveSnapshot(part: Snapshot): Promise<void> {
  if (typeof indexedDB === "undefined" || isLab()) return;
  try {
    const next = { ...(await loadSnapshot()), ...part, savedAt: new Date().toISOString() };
    await tx("readwrite", (s) => s.put(next, "v1"));
  } catch {
    /* storage may be unavailable (private mode); offline view just stays empty */
  }
}

/** Delete the whole database (logout). */
export function clearSnapshot(): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
