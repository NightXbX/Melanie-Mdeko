import { Assistant } from '../Assistant'
import { useCallback, useEffect, useState } from 'react'
import type { BookFormat, DesignerSettings, Project } from '@shared/projects'
import { useApp } from '../../app-context'
import { useViewActive } from '../../lib/keep-alive'
import { place, takeResumeStep } from '../../lib/resume'
import { Icon } from '../Icon'
import { BookPreview } from './BookPreview'
import { NeedsSection } from './NeedsSection'
import { RendersSection } from './RendersSection'
import { SendSection } from './SendSection'
import { Slideshow } from './Slideshow'
import { TrendSection } from './TrendSection'
import { ArtisansSection, ClientSection, PaintsSection, ReportSection, TextsSection, WishesSection } from './sections'

const STEPS = ['assistant', 'client', 'trend', 'wishes', 'report', 'renders', 'needs', 'paints', 'artisans', 'texts', 'send'] as const
type Step = (typeof STEPS)[number]

export interface SectionProps {
  project: Project
  settings: DesignerSettings
  reload(): Promise<void>
}

export function ProjectEditor({ projectId, onClose, onOpenProject }: { projectId: number; onClose(): void; onOpenProject(id: number): void }) {
  const { notify, dataVersion } = useApp()
  const [project, setProject] = useState<Project | null>(null)
  const [settings, setSettings] = useState<DesignerSettings | null>(null)
  // Après un redémarrage pour une mise à jour : la même étape qu'avant.
  const [step, setStep] = useState<Step>(() => {
    const resumed = takeResumeStep(projectId)
    return STEPS.find((s) => s === resumed) ?? 'client'
  })
  useEffect(() => {
    place.step = step
  }, [step])
  const [preview, setPreview] = useState(false)
  const [previewOnly, setPreviewOnly] = useState(false)
  const [busy, setBusy] = useState(false)
  const [slideshow, setSlideshow] = useState(false)
  const closeSlideshow = useCallback(() => setSlideshow(false), [])
  const active = useViewActive()

  // F5 lance le diaporama, comme dans PowerPoint.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (active && e.key === 'F5') {
        e.preventDefault()
        setSlideshow(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const reload = useCallback(async () => {
    const p = await window.mdeko.projects.get(projectId)
    if (p) setProject(p)
    else onClose()
  }, [projectId, onClose])

  useEffect(() => {
    void reload()
    void window.mdeko.projects.getSettings().then(setSettings)
  }, [reload, dataVersion])

  const exportBook = async (format: BookFormat) => {
    setBusy(true)
    try {
      // Mélanie choisit où l'enregistrer (le dernier dossier utilisé est reproposé).
      const file = await window.mdeko.projects.export(projectId, format)
      if (!file) return
      const where = file.split(/[\\/]/).slice(-3, -1).join(' › ')
      notify(`${project?.kind === 'quote' ? 'Devis enregistré' : 'Design book enregistré'} dans ${where}`)
    } catch (e) {
      notify(`${project?.kind === 'quote' ? 'Le devis' : 'Le design book'} n’a pas pu être créé : ${(e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
    } finally {
      setBusy(false)
    }
  }

  if (!project || !settings) return null
  const title = [project.clientTitle, project.clientName].filter(Boolean).join(' ')
  const steps: { id: Step; label: string; count?: number }[] = [
    { id: 'client', label: 'Client' },
    { id: 'trend', label: 'Planche tendance', count: project.trendImages.length },
    { id: 'wishes', label: 'Vos envies' },
    { id: 'report', label: 'Compte-rendu' },
    { id: 'renders', label: 'Plans 3D', count: project.renders.length },
    { id: 'needs', label: 'Shopping list', count: project.needs.length },
    { id: 'paints', label: 'Teintes et couleurs', count: project.paintIds.length },
    { id: 'artisans', label: 'Artisans', count: project.artisanIds.length },
    { id: 'texts', label: 'Textes' },
    { id: 'send', label: 'Envoyer au client' },
    { id: 'assistant', label: 'Assistant' }
  ]
  const props: SectionProps = { project, settings, reload }

  return (
    <>
      <header className="toolbar">
        <button type="button" className="button button-plain" onClick={onClose}>
          <Icon name="chevronLeft" size={14} />
          Projets
        </button>
        <h1 className="toolbar-title">{title}</h1>
        <div className="toolbar-items">
          <button
            type="button"
            className={`button${preview ? ' is-active' : ''}`}
            onClick={() => {
              setPreview(!preview)
              setPreviewOnly(false)
            }}
          >
            {preview ? 'Fermer l’aperçu' : 'Aperçu'}
          </button>
          {preview && (
            <button type="button" className="button" onClick={() => setPreviewOnly(!previewOnly)}>
              {previewOnly ? 'Réduire l’aperçu' : 'Agrandir l’aperçu'}
            </button>
          )}
          {preview && (
            <button type="button" className="button" onClick={() => setSlideshow(true)}>
              <Icon name="play" size={12} />
              Diaporama
            </button>
          )}
          <button type="button" className="button" title="Ouvrir le dossier du projet" onClick={() => void window.mdeko.projects.openFolder(projectId)}>
            <Icon name="folder" size={14} />
            Dossier
          </button>
          <div className="segmented">
            <span>{busy ? 'Création…' : 'Enregistrer sous'}</span>
            <button type="button" className="button" disabled={busy} onClick={() => void exportBook('pdf')}>
              PDF
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => void exportBook('pptx')}>
              PowerPoint
            </button>
          </div>
        </div>
      </header>

      <div className={`project${previewOnly ? ' is-preview-only' : ''}`}>
        <nav className="project-steps">
          {steps.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`project-step${step === s.id ? ' is-selected' : ''}`}
              onClick={() => setStep(s.id)}
            >
              <span>{s.label}</span>
              {s.count !== undefined && <span className="filter-count">{s.count}</span>}
            </button>
          ))}
        </nav>
        <div className="project-body">
          {step === 'client' && <ClientSection {...props} onDeleted={onClose} onDuplicated={onOpenProject} />}
          {step === 'trend' && <TrendSection {...props} />}
          {step === 'wishes' && <WishesSection {...props} />}
          {step === 'report' && <ReportSection {...props} />}
          {step === 'renders' && <RendersSection {...props} />}
          {step === 'needs' && <NeedsSection {...props} />}
          {step === 'paints' && <PaintsSection {...props} />}
          {step === 'artisans' && <ArtisansSection {...props} />}
          {step === 'texts' && <TextsSection {...props} />}
          {step === 'send' && <SendSection {...props} />}
          {step === 'assistant' && <Assistant projectId={projectId} onReportChanged={() => void reload()} />}
        </div>
        {preview && <BookPreview projectId={projectId} version={project} onChanged={() => void reload()} />}
      </div>
      {slideshow && <Slideshow projectId={projectId} onClose={closeSlideshow} />}
    </>
  )
}
