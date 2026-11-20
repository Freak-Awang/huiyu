import { getDesktop } from './desktop'

// Immutable file IDs identify avatar versions. Each login and server owns a separate local copy.
export async function readAvatar(key: string): Promise<Blob | undefined> {
  const image = await getDesktop().readAvatar(key)
  return image ? new Blob([new Uint8Array(image.bytes)], { type: image.type }) : undefined
}

export async function writeAvatar(key: string, image: Blob): Promise<void> {
  return getDesktop().writeAvatar(key, new Uint8Array(await image.arrayBuffer()))
}
