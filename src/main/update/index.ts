import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { app, BrowserWindow, ipcMain, net, powerMonitor } from 'electron'
import { IPC, type UpdateInfo } from '@shared/api'
import { askRenderer, ipcBusy } from '../closing'
import { availableUpdate, downloadErrorText, LATEST_RELEASE, macSwapScript, mayInstallWhileAway, type Release } from './release'

const MINUTE = 60 * 1000
const CHECK_EVERY = 30 * MINUTE
const RECHECK_ON_FOCUS = 10 * MINUTE // la fenêtre revient au premier plan : on regarde, sans insister
const AWAY_SECONDS = 20 * 60 // personne au clavier ni à la souris depuis 20 min
const ATTEMPT_SETTING = 'update_auto_attempt' // dernière version installée pendant une absence

const run = promisify(execFile)
const info = (r: Release): UpdateInfo => ({ version: r.version, notes: r.notes, sizeBytes: r.asset.size })

// Nouvelle version téléchargée, vérifiée et prête à remplacer l'appli.
interface Prepared {
  release: Release
  file: string // installateur (Windows) ou zip (Mac)
  bundle: string | null // appli dézippée (Mac)
}

// Comment l'appli se ferme pour s'installer : tout de suite (bouton « Installer »), pendant une absence
// (elle se rouvre au même endroit), ou au moment où Mélanie quitte Mdeko (elle ne se rouvre pas).
export type InstallMode = 'now' | 'away' | 'quit'

export interface Updates {
  // À la fermeture : installation prévue (demandée, ou version prête quand on quitte), null sinon.
  // Pas d'installation en quittant si le Mac s'éteint (pas le temps de finir).
  installOnQuit(shuttingDown: boolean): InstallMode | null
  // Après l'enregistrement et la sauvegarde : lance le remplacement de l'appli.
  launch(how: InstallMode): void
}

// Mise à jour intégrée : l'appli regarde la dernière Release GitHub, la télécharge elle-même en arrière-plan
// (elle n'est donc pas mise en quarantaine sur Mac), puis s'installe quand Mélanie le demande, quand elle
// quitte Mdeko, ou pendant une absence si rien n'est en cours. La sauvegarde « avant-mise-a-jour » est faite
// à la fermeture (index.ts), après que l'interface a tout enregistré.
export function registerUpdates(db: DatabaseSync, getWindow: () => BrowserWindow | null): Updates {
  let latest: Release | null = null
  let ready: Prepared | null = null
  let preparing: Promise<Prepared> | null = null
  let showProgress = false
  let mode: InstallMode | null = null
  let lastCheck = 0

  const setting = (key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string | null } | undefined)?.value ?? null
  const setSetting = (key: string, value: string) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)

  const check = async (): Promise<UpdateInfo | null> => {
    if (!app.isPackaged) return null // en développement, on lance le code directement
    lastCheck = Date.now()
    const res = await net.fetch(LATEST_RELEASE, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Mdeko' } })
    if (res.status === 404) return null // aucune version publiée pour l'instant
    if (!res.ok) throw new Error('Impossible de vérifier les mises à jour pour l’instant (pas de connexion ?).')
    latest = availableUpdate(await res.json(), app.getVersion(), process.platform)
    return latest && info(latest)
  }

  // Sur Mac, l'appli doit être dans Applications pour pouvoir se remplacer (null = c'est bon).
  const appPath = resolve(process.execPath, '../../..')
  const cannotReplace = (): string | null => {
    if (process.platform !== 'darwin') return null
    if (!appPath.endsWith('.app') || appPath.includes('/AppTranslocation/') || appPath.startsWith('/Volumes/')) {
      return 'Glissez d’abord Mdeko dans le dossier Applications, puis relancez-la.'
    }
    try {
      accessSync(dirname(appPath), constants.W_OK)
      return null
    } catch {
      return 'Mdeko n’a pas le droit de se remplacer dans Applications.'
    }
  }

  // Téléchargement (une seule fois par version), contrôle, et sur Mac l'appli dézippée.
  const prepare = (release: Release): Promise<Prepared> => {
    if (ready?.release.version === release.version) return Promise.resolve(ready)
    preparing ??= (async () => {
      const dir = join(app.getPath('temp'), `mdeko-mise-a-jour-${release.version}`)
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      const file = join(dir, release.asset.name)
      await download(release, file, (done) => {
        if (!showProgress) return
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.updateProgress, done, release.asset.size)
      })
      let bundle: string | null = null
      if (process.platform === 'darwin') {
        await run('/usr/bin/ditto', ['-x', '-k', file, dir])
        const name = readdirSync(dir).find((n) => n.endsWith('.app'))
        if (!name) throw new Error('La mise à jour téléchargée est incomplète.')
        bundle = join(dir, name)
      }
      ready = { release, file, bundle }
      return ready
    })().finally(() => {
      preparing = null
    })
    return preparing
  }

  // Vérification discrète, puis téléchargement en arrière-plan ; l'interface affiche un bandeau.
  const notify = async () => {
    try {
      const found = await check()
      if (!found || !latest) return
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.updateAvailable, found)
      if (!cannotReplace()) await prepare(latest)
    } catch {
      // pas de connexion : on réessaiera plus tard
    }
  }
  setTimeout(() => void notify(), 15_000)
  setInterval(() => void notify(), CHECK_EVERY)
  // Le Mac sort de veille (le temps que le réseau revienne) ou la fenêtre revient au premier plan.
  powerMonitor.on('resume', () => setTimeout(() => void notify(), 20_000))
  app.on('browser-window-focus', () => {
    if (Date.now() - lastCheck > RECHECK_ON_FOCUS) void notify()
  })

  // Lance le remplacement de l'appli ; il se fait une fois Mdeko fermée.
  const launchInstaller = (prepared: Prepared, relaunch: boolean) => {
    if (prepared.bundle) {
      const script = join(dirname(prepared.file), 'remplacer.sh')
      writeFileSync(script, macSwapScript(process.pid, appPath, prepared.bundle, relaunch))
      spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref()
    } else {
      // Installateur Windows en silence ; --force-run le relance à la fin.
      spawn(prepared.file, relaunch ? ['/S', '--force-run'] : ['/S'], { detached: true, stdio: 'ignore' }).unref()
    }
  }

  const installAndQuit = async (how: InstallMode) => {
    const release = latest ?? (await check(), latest)
    if (!release) throw new Error('Mdeko est déjà à jour.')
    const problem = cannotReplace()
    if (problem) throw new Error(problem)
    await prepare(release)
    mode = how
    app.quit() // index.ts enregistre tout, fait la sauvegarde, puis appelle installOnQuit
  }

  ipcMain.handle(IPC.checkUpdate, () => check())
  ipcMain.handle(IPC.pendingUpdate, () => latest && info(latest))
  ipcMain.handle(IPC.installUpdate, async () => {
    if (mode) return
    showProgress = true
    try {
      await installAndQuit('now')
    } finally {
      showProgress = false
    }
  })

  // Pendant une absence : version prête, personne au clavier depuis 20 min, rien en cours, interface d'accord.
  // Une version n'est tentée qu'une fois ainsi (si elle échouait, elle ne relancerait pas l'appli en boucle).
  setInterval(async () => {
    const ok = mayInstallWhileAway({
      readyVersion: ready?.release.version ?? null,
      alreadyTried: setting(ATTEMPT_SETTING),
      idleSeconds: powerMonitor.getSystemIdleTime(),
      awaySeconds: AWAY_SECONDS,
      busy: mode !== null || preparing !== null || ipcBusy() || cannotReplace() !== null
    })
    if (!ok || !ready) return
    if ((await askRenderer(getWindow(), { kind: 'can-restart' })) === false) return
    if (ipcBusy() || powerMonitor.getSystemIdleTime() < AWAY_SECONDS) return
    setSetting(ATTEMPT_SETTING, ready.release.version)
    await installAndQuit('away').catch(() => {
      mode = null
    })
  }, MINUTE)

  return {
    installOnQuit: (shuttingDown) => (ready ? (mode ?? (!shuttingDown && !cannotReplace() ? 'quit' : null)) : null),
    launch(how) {
      if (!ready) return
      try {
        launchInstaller(ready, how !== 'quit')
      } catch {
        // l'installation se refera plus tard
      }
    }
  }
}

// Le fichier est servi par un autre domaine de GitHub (release-assets.githubusercontent.com).
// Si la pile réseau de Chromium échoue (ERR_SSL_PROTOCOL_ERROR derrière un antivirus, un proxy ou un
// filtre de la box), on réessaie avec celle de Node, qui ne passe pas par les mêmes réglages.
// L'empreinte SHA-256 est vérifiée dans tous les cas.
async function download(release: Release, file: string, onProgress: (done: number) => void): Promise<void> {
  const headers = { 'User-Agent': 'Mdeko' }
  const fetchers = [() => net.fetch(release.asset.url, { headers }), () => fetch(release.asset.url, { headers }), () => net.fetch(release.asset.url, { headers })]
  let lastError: unknown = null
  for (const get of fetchers) {
    try {
      return await downloadOnce(release, file, get, onProgress)
    } catch (error) {
      lastError = error
      onProgress(0)
    }
  }
  throw new Error(downloadErrorText(lastError))
}

async function downloadOnce(release: Release, file: string, get: () => Promise<Response>, onProgress: (done: number) => void): Promise<void> {
  const res = await get()
  if (!res.ok || !res.body) throw new Error(`Réponse ${res.status} de GitHub`)
  const hash = createHash('sha256')
  const out = createWriteStream(file)
  const reader = res.body.getReader()
  let done = 0
  let last = 0
  try {
    for (;;) {
      const { value, done: finished } = await reader.read()
      if (finished) break
      hash.update(value)
      done += value.byteLength
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      if (done - last > 1_000_000) {
        last = done
        onProgress(done)
      }
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()))
  }
  onProgress(done)
  if (done !== release.asset.size || (release.asset.sha256 && hash.digest('hex') !== release.asset.sha256)) {
    throw new Error('La mise à jour téléchargée est abîmée : réessayez.')
  }
}
