/** The renderer runs inside Electron. Missing preload must never enable a second runtime. */
export type DesktopBridge = Required<NonNullable<Window['imDesktop']>>

export function getDesktop(): DesktopBridge {
  if (typeof window === 'undefined' || !window.imDesktop) {
    throw new Error('请使用 ArtTalk 桌面客户端打开')
  }
  return window.imDesktop as DesktopBridge
}

const requiredMethods = [
  'getVersion', 'readAvatar', 'writeAvatar', 'localFileState', 'saveDownloadedFile', 'downloadedFileAction',
  'copyText', 'copyImage', 'saveImageAs', 'editCommand', 'openExternal',
  'upsertMessage', 'listMessages', 'searchMessages', 'getMessageStats', 'clearMessages', 'clearConversationMessages',
  'listDrafts', 'saveDraft', 'messageLibrary', 'updateMessageLibrary',
  'getStorageLocation', 'chooseStorageLocation', 'openStorageLocation',
  'pickP2pSources', 'importP2pSources', 'prepareP2pSource', 'readP2pSourceChunk', 'setP2pAccount',
  'initUpdate', 'getUpdateState', 'checkUpdateNow', 'stopUpdate',
] as const satisfies readonly (keyof DesktopBridge)[]

export function assertDesktopReady() {
  const desktop = getDesktop()
  const missing = requiredMethods.filter(key => typeof desktop[key] !== 'function')
  const controls = ['setMode', 'minimize', 'toggleMaximize', 'close', 'isMaximized'] as const
  if (missing.length || controls.some(key => typeof desktop.window?.[key] !== 'function')) {
    console.error('Incomplete desktop preload', missing)
    throw new Error('桌面客户端未能启动，请关闭后重新打开；若仍无法启动，请重新安装客户端。')
  }
}
