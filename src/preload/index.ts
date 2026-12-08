import { ASSISTANT_METHODS, type AssistantApi } from '@shared/assistant'
import { CALENDAR_METHODS, type CalendarApi } from '@shared/calendar'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { AI_METHODS, HOMEBYME_METHODS, IPC, PROJECT_METHODS, type AiApi, type AppRequest, type HomeByMeApi, type LinkCheckProgress, type MdekoApi, type MenuCommand, type ProjectsApi, type UpdateInfo } from '@shared/api'

const projects = Object.fromEntries(
  PROJECT_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(IPC.projects, method, ...args)])
) as unknown as ProjectsApi

const ai = Object.fromEntries(AI_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(IPC.ai, method, ...args)])) as unknown as AiApi

const homebyme = Object.fromEntries(
  HOMEBYME_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(IPC.homebyme, method, ...args)])
) as unknown as HomeByMeApi

const assistant = Object.fromEntries(
  ASSISTANT_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(IPC.assistant, method, ...args)])
) as unknown as AssistantApi

const calendar = Object.fromEntries(
  CALENDAR_METHODS.map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(IPC.calendar, method, ...args)])
) as unknown as CalendarApi

const api: MdekoApi = {
  projects,
  ai,
  assistant,
  homebyme,
  calendar,
  onCalendarChanged: (listener) => {
    const handler = () => listener()
    ipcRenderer.on(IPC.calendarChanged, handler)
    return () => ipcRenderer.removeListener(IPC.calendarChanged, handler)
  },
  onCalendarOpen: (listener) => {
    const handler = (_e: IpcRendererEvent, day: string) => listener(day)
    ipcRenderer.on(IPC.calendarOpen, handler)
    return () => ipcRenderer.removeListener(IPC.calendarOpen, handler)
  },
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo),
  openDataFolder: () => ipcRenderer.invoke(IPC.openDataFolder),
  backupNow: () => ipcRenderer.invoke(IPC.backupNow),
  onBackupDone: (listener) => {
    const handler = (_e: IpcRendererEvent, at: string) => listener(at)
    ipcRenderer.on(IPC.backupDone, handler)
    return () => ipcRenderer.removeListener(IPC.backupDone, handler)
  },
  searchArticles: (query) => ipcRenderer.invoke(IPC.searchArticles, query),
  articleFacets: (text, filters) => ipcRenderer.invoke(IPC.articleFacets, text, filters),
  getArticle: (id) => ipcRenderer.invoke(IPC.getArticle, id),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  editorChoices: () => ipcRenderer.invoke(IPC.editorChoices),
  getArticleInput: (id) => ipcRenderer.invoke(IPC.getArticleInput, id),
  saveArticle: (input) => ipcRenderer.invoke(IPC.saveArticle, input),
  uploadImage: (image) => ipcRenderer.invoke(IPC.uploadImage, image),
  downloadImage: (url) => ipcRenderer.invoke(IPC.downloadImage, url),
  readProductPage: (url) => ipcRenderer.invoke(IPC.readProductPage, url),
  cropSource: (imageId) => ipcRenderer.invoke(IPC.cropSource, imageId),
  readImage: (imageId) => ipcRenderer.invoke(IPC.readImage, imageId),
  saveCrop: (sourceId, rect, upload) => ipcRenderer.invoke(IPC.saveCrop, sourceId, rect, upload),
  trashArticle: (id) => ipcRenderer.invoke(IPC.trashArticle, id),
  trashArticles: (ids) => ipcRenderer.invoke(IPC.trashArticles, ids),
  countInProjects: (ids) => ipcRenderer.invoke(IPC.countInProjects, ids),
  removeFromProjects: (ids) => ipcRenderer.invoke(IPC.removeFromProjects, ids),
  markVerified: (ids, what) => ipcRenderer.invoke(IPC.markVerified, ids, what),
  restoreArticle: (id) => ipcRenderer.invoke(IPC.restoreArticle, id),
  listTrash: () => ipcRenderer.invoke(IPC.listTrash),
  emptyTrash: () => ipcRenderer.invoke(IPC.emptyTrash),
  undo: () => ipcRenderer.invoke(IPC.undo),
  confirm: (message, detail, action) => ipcRenderer.invoke(IPC.confirm, message, detail, action),
  popupMenu: (items) => ipcRenderer.invoke(IPC.popupMenu, items),
  onMenu: (listener) => {
    const handler = (_e: IpcRendererEvent, command: MenuCommand) => listener(command)
    ipcRenderer.on(IPC.menu, handler)
    return () => ipcRenderer.removeListener(IPC.menu, handler)
  },
  importPdf: (path) => ipcRenderer.invoke(IPC.importPdf, path),
  onImportProgress: (listener) => {
    const handler = (_e: IpcRendererEvent, page: number, total: number) => listener(page, total)
    ipcRenderer.on(IPC.importProgress, handler)
    return () => ipcRenderer.removeListener(IPC.importProgress, handler)
  },
  // Chemin d'un fichier glissé depuis le Finder (le PDF à importer).
  pathForFile: (file) => webUtils.getPathForFile(file),
  checkDatabase: () => ipcRenderer.invoke(IPC.checkDatabase),
  checkGroupIds: (groupId) => ipcRenderer.invoke(IPC.checkGroupIds, groupId),
  checkLinks: () => ipcRenderer.invoke(IPC.checkLinks),
  stopLinkCheck: () => ipcRenderer.invoke(IPC.stopLinkCheck),
  onPriceProgress: (listener) => {
    const handler = (_e: IpcRendererEvent, p: Parameters<typeof listener>[0]) => listener(p)
    ipcRenderer.on(IPC.priceProgress, handler)
    return () => ipcRenderer.removeListener(IPC.priceProgress, handler)
  },
  onLinkProgress: (listener) => {
    const handler = (_e: IpcRendererEvent, progress: LinkCheckProgress) => listener(progress)
    ipcRenderer.on(IPC.linkProgress, handler)
    return () => ipcRenderer.removeListener(IPC.linkProgress, handler)
  },
  showDatabase: () => ipcRenderer.invoke(IPC.showDatabase),
  checkUpdate: () => ipcRenderer.invoke(IPC.checkUpdate),
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
  pendingUpdate: () => ipcRenderer.invoke(IPC.pendingUpdate),
  onAppRequest: (handler) => {
    const listener = async (_e: IpcRendererEvent, id: number, request: AppRequest) => {
      let value: unknown = null
      try {
        value = await handler(request)
      } catch {
        // une réponse quand même : le processus principal n'attend pas pour rien
      }
      ipcRenderer.send(IPC.appReply, id, value)
    }
    ipcRenderer.on(IPC.appRequest, listener)
    return () => ipcRenderer.removeListener(IPC.appRequest, listener)
  },
  onUpdateAvailable: (listener) => {
    const handler = (_e: IpcRendererEvent, update: UpdateInfo) => listener(update)
    ipcRenderer.on(IPC.updateAvailable, handler)
    return () => ipcRenderer.removeListener(IPC.updateAvailable, handler)
  },
  onUpdateProgress: (listener) => {
    const handler = (_e: IpcRendererEvent, done: number, total: number) => listener(done, total)
    ipcRenderer.on(IPC.updateProgress, handler)
    return () => ipcRenderer.removeListener(IPC.updateProgress, handler)
  }
}

contextBridge.exposeInMainWorld('mdeko', api)
contextBridge.exposeInMainWorld('platform', process.platform)
