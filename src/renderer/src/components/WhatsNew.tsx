import { useEffect } from 'react'
import { hello, RELEASES, unseenReleases, type NoveltyTag, type NoveltyTarget, type Release } from '@shared/whats-new'
import { Icon } from './Icon'

// Page « Quoi de neuf » : à la première ouverture après une mise à jour, ce qui change et comment s'en servir.
// Se rouvre par Aide › Nouveautés de Mdeko, ou d'un clic sur le numéro de version.

const SEEN_KEY = 'mdeko.nouveautes.vues'
// Clic sur le numéro de version (barre latérale) : rouvrir la page.
export const WHATS_NEW_EVENT = 'mdeko:nouveautes'

const TAGS: Record<NoveltyTag, string> = { nouveau: 'Nouveau', amélioré: 'Amélioré', corrigé: 'Corrigé' }

// Nouveautés à montrer à l'ouverture (rien si tout a déjà été vu).
export function pendingReleases(): Release[] {
  try {
    return unseenReleases(localStorage.getItem(SEEN_KEY))
  } catch {
    return []
  }
}

export function markReleasesSeen(): void {
  try {
    if (RELEASES[0]) localStorage.setItem(SEEN_KEY, RELEASES[0].id)
  } catch {
    // elle reverra simplement la page à la prochaine ouverture
  }
}

export function WhatsNew({ releases, onClose, onGo }: { releases: Release[]; onClose(): void; onGo(target: NoveltyTarget): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const latest = releases[0]
  if (!latest) return null
  const count = releases.reduce((n, r) => n + r.items.length, 0)

  return (
    <div className="whats-new" role="dialog" aria-label="Nouveautés de Mdeko">
      <div className="whats-new-page">
        <header className="whats-new-hero">
          <div className="whats-new-logo" aria-hidden="true">
            <span>m</span>·deko
          </div>
          <p className="whats-new-date">Mise à jour du {latest.date}</p>
          <h1>{hello(new Date())} Mélanie,</h1>
          <p className="whats-new-intro">
            Mdeko vient d’être mis à jour. Voici {count > 1 ? `les ${count} nouveautés` : 'la nouveauté'}, et comment vous en servir.
          </p>
        </header>

        {releases.map((release) => (
          <section key={release.id} className="whats-new-release">
            {release !== latest && <h2 className="whats-new-older">Mise à jour du {release.date}</h2>}
            {release.items.map((item, i) => (
              <article key={i} className="whats-new-card">
                <div className="whats-new-icon">
                  <Icon name={item.icon} size={22} />
                </div>
                <div className="whats-new-body">
                  <span className={`whats-new-tag is-${item.tag === 'amélioré' ? 'better' : item.tag === 'nouveau' ? 'new' : 'fixed'}`}>{TAGS[item.tag]}</span>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                  {item.look && (
                    <div className="whats-new-look">
                      <span>À repérer :</span>
                      {item.look.map((l) => (
                        <span key={l.label} className={`whats-new-chip is-${l.tone ?? 'button'}`}>
                          {l.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {item.steps && (
                    <div className="whats-new-steps">
                      <h4>Comment faire</h4>
                      <ol>
                        {item.steps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {item.goTo && (
                    <button type="button" className="button whats-new-go" onClick={() => onGo(item.goTo!.target)}>
                      {item.goTo.label}
                      <Icon name="chevronRight" size={12} />
                    </button>
                  )}
                </div>
              </article>
            ))}
          </section>
        ))}

        <footer className="whats-new-footer">
          <p>Vous retrouverez cette page dans le menu Aide › Nouveautés de Mdeko.</p>
          <button type="button" className="button button-primary button-large" onClick={onClose}>
            C’est parti !
          </button>
        </footer>
      </div>
    </div>
  )
}
