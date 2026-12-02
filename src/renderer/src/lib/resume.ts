// Où elle en est (écran, projet, étape du projet) : noté avant un redémarrage pour une mise à jour, pour que
// Mdeko se rouvre au même endroit.

export interface Place {
  view: string
  projectId: number | null
  step: string | null
}

export interface Resume extends Place {
  fromVersion: string // version avant la mise à jour
  note: boolean // dire au retour que Mdeko a été mise à jour pendant son absence
}

const KEY = 'mdeko:reprise'
const VALID_MS = 30 * 60 * 1000 // au-delà, c'est un ancien redémarrage : on n'en tient pas compte

// Mis à jour par les écrans au fil de la navigation.
export const place: Place = { view: 'shopping', projectId: null, step: null }

export function saveResume(fromVersion: string, note: boolean): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...place, fromVersion, note, at: Date.now() }))
  } catch {
    // l'appli se rouvrira simplement sur la shopping list
  }
}

let taken: Resume | null | undefined

// Lu une seule fois, au lancement.
export function takeResume(): Resume | null {
  if (taken !== undefined) return taken
  taken = null
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Resume & { at?: number }) | null
    localStorage.removeItem(KEY)
    if (saved && typeof saved.at === 'number' && Date.now() - saved.at < VALID_MS) taken = saved
  } catch {
    // illisible : rien à reprendre
  }
  return taken
}

// Étape du projet à rouvrir (une seule fois, pour ce projet).
export function takeResumeStep(projectId: number): string | null {
  const r = takeResume()
  if (!r || r.projectId !== projectId || !r.step) return null
  const step = r.step
  r.step = null
  return step
}
