// Immutable file IDs identify avatar versions. Each login and server owns a separate local copy.
const STORE = 'avatars'
let opening: Promise<IDBDatabase> | undefined

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('arttalk-local-avatars', 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => { db.close(); opening = undefined }
        resolve(db)
      }
    }).catch(error => { opening = undefined; throw error })
  }
  return opening
}

export async function readAvatar(key: string): Promise<Blob | undefined> {
  if (window.imDesktop?.readAvatar) {
    const image = await window.imDesktop.readAvatar(key)
    return image ? new Blob([new Uint8Array(image.bytes)], { type: image.type }) : undefined
  }
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function writeAvatar(key: string, image: Blob): Promise<void> {
  if (window.imDesktop?.writeAvatar) {
    return window.imDesktop.writeAvatar(key, new Uint8Array(await image.arrayBuffer()))
  }
  const db = await database()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error || new Error('本地头像保存失败'))
    transaction.objectStore(STORE).put(image, key)
  })
}
