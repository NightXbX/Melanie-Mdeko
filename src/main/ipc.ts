import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { app, BrowserWindow, dialog, ipcMain, Menu, net, shell, type MenuItemConstructorOptions } from 'electron'
import {
  IPC,
  type AppInfo,
  type ArticleFilters,
  type ArticleInput,
  type ArticleQuery,
  type CropSource,
  type DownloadedImage,
  type ImportSummary,
  type ImageUpload,
  type MenuChoice,
  type ProductPrefill,
  type UndoResult
} from '@shared/api'
import {
  editorChoices,
  emptyTrash,
  getArticleInput,
  listTrash,
  restoreArticle,
  countInProjects,
  markVerified,
  removeFromProjects,
  saveArticle,
  trashArticle,
  trashArticles,
  UndoStack,
  uploadImage
} from './article-edit'
import { articleFacets, getArticle, searchArticles } from './articles'
import { listBackups } from './backup'
import type { CropRect } from '@shared/crop'
import { checkDatabase, checkGroupIds, checkLinks, type LinkResponse } from './check'
import { cropSource, readImage, saveCrop } from './crop'
import { importPdf } from './import'
import { parseProductPage, type ProductInfo } from './product-page'
import { schemaVersion } from './db/database'
import type { DataPaths } from './paths'

const MAX_PAGE = 200
const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024

export function registerIpc(db: DatabaseSync, paths: DataPaths, backupNow: () => string): void {
  const undo = new UndoStack()

  ipcMain.handle(IPC.getAppInfo, (): AppInfo => {
    const last = listBackups(paths.backups)[0]
    return {
      version: app.getVersion(),
      platform: process.platform,
      dataDir: paths.root,
      schemaVersion: schemaVersion(db),
      lastBackupAt: last ? last.date.toISOString() : null
    }
  })
  ipcMain.handle(IPC.openDataFolder, async () => {
    await shell.openPath(paths.home)
  })
  ipcMain.handle(IPC.backupNow, () => backupNow())

  ipcMain.handle(IPC.searchArticles, (_e, q: ArticleQuery) =>
    searchArticles(db, { ...q, limit: Math.min(Math.max(q.limit, 1), MAX_PAGE), offset: Math.max(q.offset, 0) })
  )
  ipcMain.handle(IPC.articleFacets, (_e, text: string, filters: ArticleFilters) => articleFacets(db, text, filters))
  ipcMain.handle(IPC.getArticle, (_e, id: number) => getArticle(db, id))

  ipcMain.handle(IPC.editorChoices, () => editorChoices(db))
  ipcMain.handle(IPC.getArticleInput, (_e, id: number) => getArticleInput(db, id))
  ipcMain.handle(IPC.saveArticle, (_e, input: ArticleInput) => saveArticle(db, input, undo))
  ipcMain.handle(IPC.uploadImage, (_e, image: ImageUpload) => uploadImage(db, paths.root, image))
  ipcMain.handle(IPC.downloadImage, (_e, url: string) => downloadImage(url))
  ipcMain.handle(IPC.readProductPage, async (_e, url: string): Promise<ProductPrefill | null> => {
    const info = await readProductPage(url)
    if (!info) return null
    return { name: info.name, priceCents: info.priceCents, supplier: supplierFor(db, url) ?? info.siteName, description: info.description, imageUrls: info.imageUrls }
  })
  ipcMain.handle(IPC.trashArticle, (_e, id: number) => trashArticle(db, id, undo))
  ipcMain.handle(IPC.trashArticles, (_e, ids: number[]) => trashArticles(db, ids, undo))
  ipcMain.handle(IPC.countInProjects, (_e, ids: number[]) => countInProjects(db, ids))
  ipcMain.handle(IPC.removeFromProjects, (_e, ids: number[]) => removeFromProjects(db, ids, undo))
  ipcMain.handle(IPC.markVerified, (_e, ids: number[], what: 'link' | 'price') => markVerified(db, ids, what === 'price' ? 'price' : 'link', undo))
  ipcMain.handle(IPC.cropSource, (_e, imageId: number): CropSource => cropSource(db, imageId))
  ipcMain.handle(IPC.readImage, (_e, imageId: number) => readImage(db, paths.root, imageId))
  ipcMain.handle(IPC.saveCrop, (_e, sourceId: number, rect: CropRect, upload: ImageUpload | null) => saveCrop(db, paths.root, sourceId, rect, upload))
  ipcMain.handle(IPC.restoreArticle, (_e, id: number) => restoreArticle(db, id, undo))
  ipcMain.handle(IPC.listTrash, () => listTrash(db))
  ipcMain.handle(IPC.emptyTrash, () => emptyTrash(db, paths.root, undo))
  ipcMain.handle(IPC.undo, (): UndoResult | null => {
    const entry = undo.pop()
    if (!entry) return null
    entry.undo()
    return { label: entry.label, articleId: entry.articleId }
  })

  // Import d'un design book ou d'une shopping list PDF (un seul à la fois).
  let importing = false
  ipcMain.handle(IPC.importPdf, async (e, path?: string): Promise<ImportSummary | null> => {
    if (importing) throw new Error('Un import est déjà en cours.')
    let file = path
    if (!file) {
      const win = BrowserWindow.fromWebContents(e.sender)
      const options = { title: 'Importer un design book ou une shopping list', properties: ['openFile' as const], filters: [{ name: 'PDF', extensions: ['pdf'] }] }
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (result.canceled || !result.filePaths[0]) return null
      file = result.filePaths[0]
    }
    if (!/\.pdf$/i.test(file)) throw new Error('Choisissez un fichier PDF.')
    importing = true
    try {
      return await importPdf(db, paths.root, new Uint8Array(readFileSync(file)), (page, total) => e.sender.send(IPC.importProgress, page, total))
    } finally {
      importing = false
    }
  })

  // Vérification de la base, et des liens en ligne (un passage à la fois, interruptible).
  ipcMain.handle(IPC.checkDatabase, () => checkDatabase(db, paths))
  ipcMain.handle(IPC.checkGroupIds, (_e, groupId: string) => checkGroupIds(db, paths, groupId))
  ipcMain.handle(IPC.showDatabase, () => shell.showItemInFolder(paths.database))
  let linkCheck: { stop: boolean } | null = null
  ipcMain.handle(IPC.checkLinks, async (e) => {
    if (linkCheck) throw new Error('La vérification des liens est déjà en cours.')
    const run = { stop: false }
    linkCheck = run
    try {
      return await checkLinks(db, fetchLink, (p) => !e.sender.isDestroyed() && e.sender.send(IPC.linkProgress, p), () => run.stop)
    } finally {
      linkCheck = null
    }
  })
  ipcMain.handle(IPC.stopLinkCheck, () => {
    if (linkCheck) linkCheck.stop = true
  })

  // Boîte de confirmation native (feuille attachée à la fenêtre sur Mac).
  ipcMain.handle(IPC.confirm, async (e, message: string, detail: string, action: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const options = { type: 'warning' as const, message, detail, buttons: [action, 'Annuler'], defaultId: 0, cancelId: 1 }
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    return response === 0
  })

  // Menu du Mac sous le pointeur : renvoie l'id choisi, ou null si le menu se ferme sans choix.
  ipcMain.handle(IPC.popupMenu, (e, items: MenuChoice[]) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    return new Promise<string | null>((resolve) => {
      const build = (list: MenuChoice[]): MenuItemConstructorOptions[] =>
        (Array.isArray(list) ? list : []).slice(0, 60).map((item) =>
          item.separator
            ? { type: 'separator' }
            : {
                label: String(item.label ?? ''),
                enabled: item.enabled !== false,
                ...(item.submenu ? { submenu: build(item.submenu) } : { click: () => resolve(typeof item.id === 'string' ? item.id : null) })
              }
        )
      const menu = Menu.buildFromTemplate(build(items))
      // Le clic peut arriver juste après la fermeture du menu : on lui laisse un instant.
      menu.popup({ ...(win ? { window: win } : {}), callback: () => setTimeout(() => resolve(null), 200) })
    })
  })

  // Seuls les liens web s'ouvrent, dans le navigateur par défaut.
  ipcMain.handle(IPC.openExternal, async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
  })
}

// Photo glissée depuis un site web : on récupère l'image à son adresse.
async function downloadImage(url: string): Promise<DownloadedImage> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Cette adresse n'est pas une image du web.")
  const response = await net.fetch(url)
  const mimeType = response.headers.get('content-type')?.split(';')[0] ?? ''
  if (!response.ok || !mimeType.startsWith('image/')) throw new Error("Impossible de récupérer cette image.")
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('Cette image est trop lourde.')
  return { bytes, mimeType }
}

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'fr-FR,fr;q=0.9'
}

// Fournisseur déjà connu pour ce site (kavehome.com → « Kave Home »).
function supplierFor(db: DatabaseSync, url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase()
    const row = db
      .prepare("SELECT name FROM suppliers WHERE domain IS NOT NULL AND (? = domain OR ? LIKE '%.' || domain) ORDER BY length(domain) DESC LIMIT 1")
      .get(host, host) as { name: string } | undefined
    return row?.name ?? null
  } catch {
    return null
  }
}

// Page produit : d'abord une simple lecture (rapide), puis, si le site ne répond pas ou construit sa page
// par script, une fenêtre invisible qui l'ouvre comme un navigateur. null : rien de lisible.
// HTML d'une page produit, pour la vérification des prix (même méthode : lecture simple, sinon fenêtre invisible).
export async function readPageHtml(url: string): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await net.fetch(url, { redirect: 'follow', signal: controller.signal, headers: BROWSER_HEADERS })
    if (response.status === 404 || response.status === 410) return '<title>Page introuvable (erreur 404)</title>'
    if (response.ok && (response.headers.get('content-type') ?? '').includes('html')) {
      const html = await response.text()
      // Une page construite par script n'a presque pas de texte : on l'ouvre comme un navigateur.
      if (html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, '').trim().length > 1500) return html
    }
  } catch {
    // on essaie avec la fenêtre invisible
  } finally {
    clearTimeout(timer)
  }
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'lecture-produit', images: false } })
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.session.on('will-download', (e) => e.preventDefault())
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: BROWSER_HEADERS['User-Agent'] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), 25000))
    ])
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return (await win.webContents.executeJavaScript('document.documentElement.outerHTML')) as string
  } catch {
    return null
  } finally {
    win.destroy()
  }
}

// Capture du haut d'une page produit (JPEG en data URL), comme sur un écran d'ordinateur : pour la vérification
// des prix quand les lectures ne s'accordent pas. Session à part, en mémoire ; null si la page ne s'ouvre pas.
export async function capturePage(url: string): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null
  const win = new BrowserWindow({
    show: false,
    width: 1366,
    height: 1100,
    webPreferences: { sandbox: true, offscreen: true, partition: 'lecture-produit' }
  })
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.session.on('will-download', (e) => e.preventDefault())
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: BROWSER_HEADERS['User-Agent'] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), 25000))
    ])
    // Laisse la page afficher son prix (scripts, photos), puis revient en haut.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    await win.webContents.executeJavaScript('window.scrollTo(0, 0)')
    await new Promise((resolve) => setTimeout(resolve, 300))
    const image = await win.webContents.capturePage()
    if (image.isEmpty()) return null
    const sized = image.getSize().width > 1366 ? image.resize({ width: 1366, quality: 'best' }) : image
    return `data:image/jpeg;base64,${sized.toJPEG(80).toString('base64')}`
  } catch {
    return null
  } finally {
    win.destroy()
  }
}

async function readProductPage(url: string): Promise<ProductInfo | null> {
  if (!/^https?:\/\//i.test(url)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await net.fetch(url, { redirect: 'follow', signal: controller.signal, headers: BROWSER_HEADERS })
    if (response.ok && (response.headers.get('content-type') ?? '').includes('html')) {
      const info = parseProductPage(await response.text(), response.url || url)
      if (info?.name && info.imageUrls.length) return info
    }
  } catch {
    // Site injoignable par cette voie : on essaie avec la fenêtre invisible.
  } finally {
    clearTimeout(timer)
  }
  return readWithBrowser(url)
}

async function readWithBrowser(url: string): Promise<ProductInfo | null> {
  // Session à part, en mémoire : rien n'est gardé (cookies, cache) après la lecture.
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, partition: 'lecture-produit', images: false } })
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.session.on('will-download', (e) => e.preventDefault())
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: BROWSER_HEADERS['User-Agent'] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('délai dépassé')), 25000))
    ])
    // Laisse aux scripts de la page le temps d'ajouter les informations du produit.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const html = (await win.webContents.executeJavaScript('document.documentElement.outerHTML')) as string
    return parseProductPage(html, win.webContents.getURL() || url)
  } catch {
    return null
  } finally {
    win.destroy()
  }
}

// Ouvre la page du produit comme un navigateur (beaucoup de sites refusent les requêtes sans en-têtes).
async function fetchLink(url: string): Promise<LinkResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await net.fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: BROWSER_HEADERS
    })
    void response.body?.cancel().catch(() => undefined)
    return { status: response.status, finalUrl: response.url || null }
  } catch {
    return { status: null, finalUrl: null }
  } finally {
    clearTimeout(timer)
  }
}
