import { useEffect } from 'react'

// Garde-fous avant un redémarrage automatique (mise à jour pendant une absence) : une dictée, un texte tapé
// mais pas encore envoyé, une demande à l'assistant… retiennent l'appli ouverte.

const holds = new Set<symbol>()

export function useRestartGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const hold = Symbol()
    holds.add(hold)
    return () => void holds.delete(hold)
  }, [active])
}

// Fenêtres par-dessus l'écran : fiches, rognage, retouche, visionneuses, diaporama (présentation au client).
const OPEN_OVERLAYS = '.sheet-backdrop, .slideshow, .image-viewer, .retouch-editor'

export function canRestartNow(): boolean {
  return holds.size === 0 && !document.querySelector(OPEN_OVERLAYS) && !document.fullscreenElement
}
