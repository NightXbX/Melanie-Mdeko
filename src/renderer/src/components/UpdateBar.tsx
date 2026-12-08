import { useEffect, useState } from 'react'
import type { UpdateInfo } from '@shared/api'
import { useApp } from '../app-context'
import { takeResume } from '../lib/resume'
import { WHATS_NEW_EVENT } from './WhatsNew'

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

// Bas de la barre latérale : numéro de version (à joindre à chaque retour) et nouvelle version à installer.
export function UpdateBar() {
  const { notify } = useApp()
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateInfo | null>(null)
  const [progress, setProgress] = useState<number | null>(null)

  useEffect(() => {
    void window.mdeko.getAppInfo().then((i) => {
      setVersion(i.version)
      // Rouverte après une mise à jour faite pendant son absence : un petit mot.
      const resumed = takeResume()
      if (resumed?.note && resumed.fromVersion !== i.version) notify(`Mdeko a été mise à jour pendant votre absence (version ${i.version}).`)
    })
    // Une nouvelle version déjà trouvée avant l'ouverture de cette fenêtre.
    void window.mdeko.pendingUpdate().then((found) => found && setUpdate(found))
    const offAvailable = window.mdeko.onUpdateAvailable(setUpdate)
    const offProgress = window.mdeko.onUpdateProgress((done, total) => setProgress(Math.round((done / Math.max(total, 1)) * 100)))
    // Menu « Rechercher une mise à jour… ».
    const offMenu = window.mdeko.onMenu(async (command) => {
      if (command !== 'check-update') return
      try {
        const found = await window.mdeko.checkUpdate()
        if (found) setUpdate(found)
        else notify('Mdeko est à jour.')
      } catch (e) {
        notify(cleanError(e))
      }
    })
    return () => {
      offAvailable()
      offProgress()
      offMenu()
    }
  }, [notify])

  const install = async () => {
    if (!update) return
    const ok = await window.mdeko.confirm(
      `Installer la version ${update.version} ?`,
      'Mdeko va tout enregistrer, se fermer quelques secondes puis se rouvrir au même endroit. Vos données sont sauvegardées avant.',
      'Installer'
    )
    if (!ok) return
    setProgress(0)
    try {
      await window.mdeko.installUpdate()
    } catch (e) {
      setProgress(null)
      notify(cleanError(e))
    }
  }

  return (
    <div className="update-bar">
      {update && (
        <div className="update-card">
          <strong>Nouvelle version {update.version}</strong>
          {progress === null ? (
            <>
              <button type="button" className="button button-primary" onClick={() => void install()}>
                Installer
              </button>
              <span>sinon en quittant Mdeko</span>
            </>
          ) : (
            <>
              <progress value={progress} max={100} />
              <span>{progress < 100 ? `Téléchargement… ${progress} %` : 'Installation…'}</span>
            </>
          )}
        </div>
      )}
      {version && (
        <button type="button" className="update-version" onClick={() => window.dispatchEvent(new Event(WHATS_NEW_EVENT))}>
          Version {version} · Nouveautés
        </button>
      )}
    </div>
  )
}
