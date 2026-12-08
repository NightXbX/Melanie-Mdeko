import { Assistant } from './components/Assistant'
import { useEffect, useState } from 'react'
import { SAVE_EVENT } from './components/SaveButton'
import { AppProvider } from './app-context'
import { ImportSheet } from './components/ImportSheet'
import { KindWord } from './components/KindWord'
import { SettingsSheet } from './components/SettingsSheet'
import { Sidebar, type View } from './components/Sidebar'
import { ArtisansView } from './views/ArtisansView'
import { CalendarView } from './views/CalendarView'
import { CheckView } from './views/CheckView'
import { ProjectsView } from './views/ProjectsView'
import { ShoppingListView } from './views/ShoppingListView'
import { TrashView } from './views/TrashView'
import { markReleasesSeen, pendingReleases, WhatsNew, WHATS_NEW_EVENT } from './components/WhatsNew'
import { RELEASES, type Release } from '@shared/whats-new'
import { flushEdits } from './lib/autosave'
import { KeepAlive } from './lib/keep-alive'
import { canRestartNow } from './lib/restart-guard'
import { place, saveResume, takeResume } from './lib/resume'

const VIEWS: View[] = ['shopping', 'projects', 'calendar', 'assistant', 'artisans', 'check', 'trash']

export function App() {
  // Après un redémarrage pour une mise à jour : le même écran et le même projet qu'avant.
  const [view, setView] = useState<View>(() => VIEWS.find((v) => v === takeResume()?.view) ?? 'shopping')
  const [newArticleSignal, setNewArticleSignal] = useState(0)
  const [newProjectSignal, setNewProjectSignal] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [importing, setImporting] = useState<{ path?: string } | null>(null)
  const [openProject, setOpenProject] = useState<{ id: number } | null>(() => {
    const id = takeResume()?.projectId
    return id ? { id } : null
  })
  const [openDay, setOpenDay] = useState<{ day: string; n: number } | null>(null)
  // Nouveautés : à la première ouverture après une mise à jour, puis sur demande (menu Aide, numéro de version).
  const [whatsNew, setWhatsNew] = useState<Release[] | null>(() => {
    const pending = pendingReleases()
    return pending.length ? pending : null
  })
  const showWhatsNew = () => setWhatsNew(RELEASES.slice(0, 3))
  const closeWhatsNew = () => {
    markReleasesSeen()
    setWhatsNew(null)
  }

  useEffect(() => {
    window.addEventListener(WHATS_NEW_EVENT, showWhatsNew)
    return () => window.removeEventListener(WHATS_NEW_EVENT, showWhatsNew)
  }, [])

  useEffect(() => {
    place.view = view
  }, [view])

  // Avant de fermer l'appli : tout enregistrer (et noter où elle en est si Mdeko doit se rouvrir) ;
  // avant un redémarrage automatique : rien en cours ?
  useEffect(
    () =>
      window.mdeko.onAppRequest(async (request) => {
        if (request.kind === 'can-restart') return canRestartNow()
        window.dispatchEvent(new Event(SAVE_EVENT))
        await flushEdits()
        if (request.resume) saveResume((await window.mdeko.getAppInfo()).version, request.note)
        return true
      }),
    []
  )

  // Clic sur la notification d'un rappel : le Calendrier, au jour du rendez-vous.
  useEffect(
    () =>
      window.mdeko.onCalendarOpen((day) => {
        setView('calendar')
        setOpenDay((o) => ({ day, n: (o?.n ?? 0) + 1 }))
      }),
    []
  )

  // Commandes des menus : Nouvel article (⌘N), Nouveau projet (⇧⌘N), Réglages (⌘,).
  useEffect(
    () =>
      window.mdeko.onMenu((command) => {
        if (command === 'new-article') {
          setView('shopping')
          setNewArticleSignal((n) => n + 1)
        } else if (command === 'new-project') {
          setView('projects')
          setNewProjectSignal((n) => n + 1)
        } else if (command === 'settings') {
          setSettingsOpen(true)
        } else if (command === 'import') {
          setImporting({})
        } else if (command === 'whats-new') {
          showWhatsNew()
        }
      }),
    []
  )

  return (
    <AppProvider>
      <div className="app">
        <Sidebar current={view} onSelect={setView} onSettings={() => setSettingsOpen(true)} />
        {/* La shopping list et les projets restent ouverts : on y revient exactement où on en était. */}
        <main className="content">
          <KeepAlive active={view === 'shopping'}>
            <ShoppingListView newArticleSignal={newArticleSignal} />
          </KeepAlive>
          <KeepAlive active={view === 'projects'}>
            <ProjectsView newProjectSignal={newProjectSignal} openRequest={openProject} onImport={(path) => setImporting({ path })} />
          </KeepAlive>
          {view === 'calendar' && <CalendarView openDay={openDay} />}
          <KeepAlive active={view === 'assistant'}>
            <div className="assistant-view">
              <header className="toolbar">
                <h1 className="toolbar-title">Assistant</h1>
              </header>
              <Assistant projectId={null} />
            </div>
          </KeepAlive>
          {view === 'artisans' && <ArtisansView />}
          {view === 'check' && <CheckView />}
          {view === 'trash' && <TrashView />}
        </main>
      </div>
      {whatsNew ? (
        <WhatsNew
          releases={whatsNew}
          onClose={closeWhatsNew}
          onGo={(target) => {
            closeWhatsNew()
            if (target === 'settings') setSettingsOpen(true)
            else setView(target)
          }}
        />
      ) : (
        <KindWord />
      )}
      {settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} />}
      {importing && (
        <ImportSheet
          path={importing.path}
          onClose={() => setImporting(null)}
          onOpenProject={(id) => {
            setImporting(null)
            setView('projects')
            setOpenProject({ id })
          }}
        />
      )}
    </AppProvider>
  )
}
