import { BrowserWindow, ipcMain } from 'electron'
import { IPC, type AppRequest } from '@shared/api'

// Fermeture sûre : le processus principal demande à l'interface de terminer la saisie en cours, ou si
// quelque chose est en route, avant de fermer l'appli (⌘Q, bouton rouge, mise à jour).

let nextId = 1

// Question à l'interface ; réponse null si elle ne répond pas à temps (fenêtre fermée, page figée).
export function askRenderer(win: BrowserWindow | null | undefined, request: AppRequest, timeoutMs = 3000): Promise<unknown> {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve(null)
  const id = nextId++
  return new Promise((resolve) => {
    const done = (value: unknown) => {
      clearTimeout(timer)
      ipcMain.removeListener(IPC.appReply, listener)
      resolve(value)
    }
    const listener = (e: Electron.IpcMainEvent, replyId: number, value: unknown) => {
      if (replyId === id && e.sender === win.webContents) done(value)
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    ipcMain.on(IPC.appReply, listener)
    win.webContents.send(IPC.appRequest, id, request)
  })
}

// Demandes de l'interface en cours de traitement (assistant, retouche IA, export, import, vérification…) :
// tant qu'il y en a une, l'appli ne se relance pas toute seule pour une mise à jour.
let inFlight = 0
const UNTRACKED = new Set<string>([IPC.installUpdate, IPC.checkUpdate, IPC.pendingUpdate])

export function trackIpcCalls(): void {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) =>
    handle(channel, UNTRACKED.has(channel) ? listener : async (...args) => {
      inFlight++
      try {
        return await listener(...args)
      } finally {
        inFlight--
      }
    })
}

export const ipcBusy = () => inFlight > 0
