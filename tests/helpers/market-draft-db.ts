import { vi } from "vitest";
import type { PurchaseBook } from "../../src/renderer/src/components/market/marketDraftStore.js";

/** MiniDom has no IndexedDB. Run the app's store with serialized transactions and
 * a separate commit step so a put that looked successful can still abort. */
export function installDraftDB() {
  const books = new Map<string, PurchaseBook>();
  const disk = { books, failCommit: false, beforeCommit: undefined as (() => void) | undefined };
  let writes = Promise.resolve();
  const db = {
    createObjectStore() {},
    transaction(name: string, mode: string, options: IDBTransactionOptions) {
      if (name !== "wallets" || mode !== "readwrite" || options.durability !== "strict") throw Error("Unsafe write");
      let aborted = false;
      let write: (() => void) | undefined;
      const tx = {
        onabort() {}, oncomplete() {},
        abort() { aborted = true; },
        objectStore: () => ({
          get(scope: string) {
            const read = { result: undefined as PurchaseBook | undefined, onsuccess() {} };
            writes = writes.then(async () => {
              read.result = structuredClone(books.get(scope));
              read.onsuccess();
              await Promise.resolve();
              if (aborted || disk.failCommit) return tx.onabort();
              disk.beforeCommit?.();
              write?.();
              tx.oncomplete();
            });
            return read;
          },
          put(book: PurchaseBook, scope: string) {
            const next = structuredClone(book);
            write = () => books.set(scope, next);
          },
        }),
      };
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", {
    open() {
      const request = { result: db, onupgradeneeded() {}, onsuccess() {} };
      queueMicrotask(() => { request.onupgradeneeded(); request.onsuccess(); });
      return request;
    },
  });
  return disk;
}
