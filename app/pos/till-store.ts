/**
 * What the till keeps on this device (IndexedDB): the last products, prices, stock and session it was
 * given, and every sale made without internet until the server has it. public/sw.js clears the same
 * database when someone signs out, so its name, version and store names are repeated there.
 */
import { mayForget, type StoredSale } from "@/lib/pos-offline";
import type { PosWorkspaceData } from "./types";

const NAME = "healthfield-till";
const VERSION = 1;

export type Snapshot = { data: PosWorkspaceData };

let opening: Promise<IDBDatabase> | null = null;

function open() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("kept");
      request.result.createObjectStore("sales", { keyPath: "id" }).createIndex("seq", "seq");
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); opening = null; };
      database.onclose = () => { opening = null; };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("The till's storage is in use by another window."));
  }).catch((error) => { opening = null; throw error; });
  return opening;
}

/** Runs one transaction and answers only once the browser says it is written, not merely asked for. */
async function run<T>(store: "kept" | "sales", mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const database = await open();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, mode, { durability: mode === "readwrite" ? "strict" : "default" });
    const request = work(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("The till's storage refused to save."));
  });
}

/** Only what selling needs: no held sales (they carry customers), suppliers, other cashiers or takings. */
export async function saveSnapshot(data: PosWorkspaceData) {
  const kept: PosWorkspaceData = { ...data, heldSales: [], expenses: [], suppliers: [], cashiers: [], totals: null, delivery: { mapsApiKey: null } };
  await run("kept", "readwrite", (store) => store.put({ data: kept } satisfies Snapshot, "snapshot"));
}
export const removeSnapshot = () => run("kept", "readwrite", (store) => { store.delete("snapshot"); });
export const readSnapshot = () => run<Snapshot | undefined>("kept", "readonly", (store) => store.get("snapshot"));

export async function readSales(): Promise<StoredSale[]> {
  const sales = (await run<StoredSale[]>("sales", "readonly", (store) => store.getAll())) ?? [];
  const old = sales.filter((entry) => mayForget(entry, Date.now()));
  if (old.length) await run("sales", "readwrite", (store) => { for (const entry of old) store.delete(entry.id); });
  return sales.filter((entry) => !old.includes(entry)).sort((a, b) => a.seq - b.seq);
}

/** Saves a new sale behind the ones already there, whatever the computer's clock says. */
export async function addSale(entry: Omit<StoredSale, "seq">) {
  // Asks the browser once not to clear this site's storage when the disk fills up.
  void navigator.storage?.persist?.().catch(() => undefined);
  await run("sales", "readwrite", (store) => {
    const last = store.index("seq").openKeyCursor(null, "prev");
    last.onsuccess = () => { store.add({ ...entry, seq: Math.max(Date.now(), Number(last.result?.key ?? 0) + 1) } satisfies StoredSale); };
  });
}
export async function updateSale(id: string, change: Partial<StoredSale>) {
  await run("sales", "readwrite", (store) => {
    const found = store.get(id) as IDBRequest<StoredSale | undefined>;
    found.onsuccess = () => { if (found.result) store.put({ ...found.result, ...change }); };
  });
}
export const removeSale = (id: string) => run("sales", "readwrite", (store) => { store.delete(id); });
