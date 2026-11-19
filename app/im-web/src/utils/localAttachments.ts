import { getServerOrigin } from '../config/runtime'

// IDB also works on intranet HTTP deployments and in the packaged Electron renderer.
function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('arttalk-chat-attachments', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('blobs')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function attachmentKey(userId: string, kind: 'image' | 'file', fileId: string, digest = '') {
  return [getServerOrigin(), userId, kind, fileId, digest.toLowerCase()]
}

async function useStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openStore()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('blobs', mode)
      const request = operation(tx.objectStore('blobs'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error || request.error)
    })
  } finally { db.close() }
}

export function readLocalAttachment(key: string[]): Promise<Blob | undefined> {
  return useStore('readonly', store => store.get(key))
}

export async function hasLocalAttachment(key: string[]) {
  return (await useStore('readonly', store => store.count(key))) > 0
}

export async function writeLocalAttachment(key: string[], blob: Blob) {
  await useStore('readwrite', store => store.put(blob, key))
}
