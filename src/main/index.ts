import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { app, BrowserWindow, dialog, nativeTheme, powerMonitor, session, shell } from 'electron'
import { IPC } from '@shared/api'
import { ensureSearchIndex } from './articles'
import { AutoBackup, createBackup, ensureDailyBackup } from './backup'
import { migrate, openDatabase, pendingMigrations, schemaVersion } from './db/database'
import { registerIpc } from './ipc'
import { registerAiIpc } from './ai'
import { registerHomeByMeIpc } from './homebyme'
import { registerAssistantIpc } from './assistant'
import { registerCalendarIpc } from './calendar'
import { registerProjectsIpc } from './projects-ipc'
import { handleMedia, registerMediaScheme } from './media'
import { askRenderer, trackIpcCalls } from './closing'
import { attachContextMenu } from './context-menu'
import { buildMenu } from './menu'
import { resolveDataPaths, type DataPaths } from './paths'
import { registerUpdates, type Updates } from './update'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

let db: DatabaseSync
let paths: DataPaths
let mainWindow: BrowserWindow | null = null
let autoBackup: AutoBackup | null = null
let updates: Updates | null = null
let quitStep: 'open' | 'saving' | 'done' = 'open'
let shuttingDown = false

app.commandLine.appendSwitch('lang', 'fr')
// Mélanie travaille en mode clair, quel que soit le réglage du Mac.
nativeTheme.themeSource = 'light'
registerMediaScheme()

// Une seule instance : deux fenêtres qui écrivent dans la même base, c'est le risque de conflit.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.whenReady().then(start)
}

function start(): void {
  try {
    openData()
  } catch (error) {
    dialog.showErrorBox(
      "Impossible d'ouvrir vos données",
      `${(error as Error).message}\n\nVos données n'ont pas été modifiées.`
    )
    app.exit(1)
    return
  }

  app.setAboutPanelOptions({
    applicationName: app.name,
    applicationVersion: app.getVersion(),
    copyright: 'm·deko'
  })
  handleMedia(paths.root, (sha) => {
    const row = db.prepare('SELECT rel_path FROM images WHERE sha256 = ?').get(sha) as { rel_path: string } | undefined
    return row?.rel_path ?? null
  })
  trackIpcCalls() // avant les autres : l'appli sait quand une demande est en cours
  registerIpc(db, paths, backupNow)
  registerProjectsIpc(db, paths)
  registerAiIpc(db, paths)
  registerHomeByMeIpc(db)
  registerAssistantIpc(db, paths)
  registerCalendarIpc(db)
  updates = registerUpdates(db, () => mainWindow)
  powerMonitor.on('shutdown', () => {
    shuttingDown = true
  })
  buildMenu({
    backupNow: () => backupNow(),
    openDataFolder: () => void shell.openPath(paths.home)
  })
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}

function openData(): void {
  paths = resolveDataPaths()
  db = openDatabase(paths.database)
  // Sauvegarde systématique avant de faire évoluer la structure d'une base existante.
  if (schemaVersion(db) > 0 && pendingMigrations(db).length > 0) {
    createBackup(db, paths.backups, 'avant-mise-a-jour')
  }
  migrate(db)
  ensureSearchIndex(db)
  ensureDailyBackup(db, paths.backups)
  setInterval(() => ensureDailyBackup(db, paths.backups), HOUR)
  // Chaque minute, une copie de la base si quelque chose a changé (l'interface affiche l'heure de la dernière).
  const auto = new AutoBackup(db, paths.backups)
  autoBackup = auto
  auto.start()
  setInterval(() => {
    try {
      if (auto.run()) announceBackup()
    } catch {
      // Disque plein ou dossier indisponible : on réessaiera à la minute suivante.
    }
  }, MINUTE)
}

function announceBackup(): void {
  const at = new Date().toISOString()
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.backupDone, at)
}

function backupNow(): string {
  const file = createBackup(db, paths.backups, 'manuelle')
  announceBackup()
  return file
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: app.name,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 18, y: 18 },
          vibrancy: 'sidebar',
          visualEffectState: 'followWindow',
          backgroundColor: '#00000000'
        }
      : { backgroundColor: '#ffffff' }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true
    }
  })
  // Correcteur d'orthographe : celui du Mac (langue détectée par macOS), le français ailleurs.
  if (!isMac) {
    try {
      session.defaultSession.setSpellCheckerLanguages(['fr'])
    } catch {
      // Dictionnaire indisponible : les fautes ne sont simplement pas soulignées.
    }
  }
  attachContextMenu(mainWindow)

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  // Bouton rouge : l'interface termine d'abord la saisie en cours (sur Mac, l'appli reste ouverte).
  const win = mainWindow
  let saved = false
  win.on('close', (e) => {
    if (saved || quitStep !== 'open') return
    e.preventDefault()
    void askRenderer(win, { kind: 'save', resume: false, note: false }).then(() => {
      saved = true
      if (!win.isDestroyed()) win.close()
    })
  })
  win.on('session-end', () => {
    shuttingDown = true
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Les liens web s'ouvrent dans le navigateur, jamais dans l'appli.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) event.preventDefault()
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Avant de quitter (⌘Q, mise à jour, fin de session) : l'interface termine la saisie en cours (et note l'écran
// ouvert si l'appli doit se rouvrir), puis une copie de la base, puis la mise à jour prête s'il y en a une.
app.on('before-quit', (e) => {
  if (quitStep === 'done' || !db) return
  e.preventDefault()
  if (quitStep === 'saving') return
  quitStep = 'saving'
  void (async () => {
    try {
      const install = updates?.installOnQuit(shuttingDown) ?? null
      await askRenderer(mainWindow, { kind: 'save', resume: install === 'now' || install === 'away', note: install === 'away' })
      try {
        if (install) createBackup(db, paths.backups, 'avant-mise-a-jour')
        else autoBackup?.run()
      } catch {
        // disque plein : les données restent dans la base, simplement sans copie de plus
      }
      if (install) updates?.launch(install)
    } finally {
      // Quoi qu'il arrive, l'appli se ferme (jamais bloquée ouverte).
      quitStep = 'done'
      app.quit()
    }
  })()
})

app.on('will-quit', () => {
  db?.close()
})
