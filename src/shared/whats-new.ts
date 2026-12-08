// Nouveautés montrées à Mélanie à la première ouverture après une mise à jour (page « Quoi de neuf »).
//
// À chaque livraison qui change quelque chose pour elle : ajouter une entrée EN TÊTE de la liste, avec un
// nouvel `id` (jamais celui d'une entrée déjà livrée : elle l'a peut-être déjà vue). Langage simple, sans
// jargon ; « Comment faire » reprend les mots exacts des boutons de l'appli.

export type NoveltyTag = 'nouveau' | 'amélioré' | 'corrigé'
export type NoveltyIcon = 'sparkle' | 'gear' | 'copy' | 'shield' | 'bag' | 'calendar' | 'chat' | 'photo' | 'folder' | 'mic' | 'refresh'
// Écran à ouvrir depuis la nouveauté (« settings » : les Réglages).
export type NoveltyTarget = 'shopping' | 'projects' | 'calendar' | 'assistant' | 'artisans' | 'check' | 'settings'

export interface Novelty {
  tag: NoveltyTag
  icon: NoveltyIcon
  title: string
  text: string
  steps?: string[] // « Comment faire », dans l'ordre
  // Éléments de l'interface à repérer, dessinés comme dans l'appli.
  look?: { label: string; tone?: 'button' | 'selected' | 'sure' | 'check' }[]
  goTo?: { target: NoveltyTarget; label: string }
}

export interface Release {
  id: string // AAAA-MM-JJ, suivi d'une lettre s'il y a plusieurs livraisons le même jour
  date: string // date affichée
  items: Novelty[]
}

export const RELEASES: Release[] = [
  {
    id: '2026-12-08',
    date: '8 décembre 2026',
    items: [
      {
        tag: 'amélioré',
        icon: 'sparkle',
        title: 'Retouche des images : deux fois moins chère',
        text:
          'Chaque demande crée maintenant une seule image, avec ChatGPT Image. Avant, deux images étaient créées (et payées) à chaque fois. ' +
          'Si le résultat ne vous plaît pas, vous pouvez essayer l’autre moteur, Nano Banana.',
        steps: [
          'Ouvrez « Retoucher le rendu » sous un plan 3D, ou « Retoucher » sur une image de l’assistant.',
          'Choisissez le moteur : « ChatGPT Image » (l’habituel) ou « Nano Banana ».',
          'Après un résultat, « Essayer avec Nano Banana » refait la même demande avec l’autre moteur.'
        ],
        look: [
          { label: 'ChatGPT Image', tone: 'selected' },
          { label: 'Nano Banana', tone: 'button' }
        ]
      },
      {
        tag: 'nouveau',
        icon: 'copy',
        title: 'Dupliquer un article dans une autre pièce',
        text:
          'Le même article dans plusieurs pièces (deux suspensions identiques dans la cuisine et la salle à manger…) : plus besoin de le rajouter. ' +
          'La copie garde « Mon choix », les autres propositions, les photos et la quantité.',
        steps: [
          'Dans un projet, étape « Shopping list ».',
          'Cliquez sur « Dupliquer », à côté de « Remplacer », ou faites un clic droit sur l’article.',
          'Choisissez la pièce : la copie y apparaît. Si vous vous êtes trompée, cliquez sur « Annuler » en bas de l’écran.'
        ],
        look: [
          { label: 'Remplacer', tone: 'button' },
          { label: 'Dupliquer', tone: 'selected' }
        ],
        goTo: { target: 'projects', label: 'Ouvrir mes projets' }
      },
      {
        tag: 'amélioré',
        icon: 'shield',
        title: 'Vérification des prix plus fiable',
        text:
          'L’assistant lit maintenant chaque page de deux façons : le prix que le site annonce, et le prix affiché. ' +
          'Quand les deux ne s’accordent pas, il regarde la page comme vous la voyez. Vous savez ainsi quels prix sont sûrs.',
        steps: [
          'Écran « Vérification », puis « Articles des projets » ou « Prix de plus d’un an ».',
          '« Nouveau prix » : le prix a été lu deux fois. « Appliquer les … prix sûrs » les met tous à jour d’un coup.',
          '« Prix à confirmer sur la page », en orange : cliquez sur « Voir la page » avant d’appliquer. Sous chaque ligne, vous voyez ce que chaque lecture a trouvé.'
        ],
        look: [
          { label: 'Nouveau prix', tone: 'sure' },
          { label: 'Prix à confirmer sur la page', tone: 'check' }
        ],
        goTo: { target: 'check', label: 'Ouvrir la Vérification' }
      },
      {
        tag: 'amélioré',
        icon: 'gear',
        title: 'Budget de l’IA : 100 $ par mois',
        text:
          'Le plafond de dépense de l’IA (images, assistant, vocaux, vérification des prix) passe de 10 $ à 100 $ par mois, soit environ 92 €. ' +
          'Vous pouvez le changer à tout moment.',
        steps: ['Ouvrez les Réglages (⌘ virgule).', 'Section « Assistant et retouche des rendus (IA) » : changez « Budget par mois, en dollars ».'],
        goTo: { target: 'settings', label: 'Ouvrir les Réglages' }
      }
    ]
  }
]

// Nouveautés pas encore vues, de la plus récente à la plus ancienne. Jamais rien vu (premier lancement
// de cette page) : seulement la dernière livraison.
export function unseenReleases(lastSeen: string | null, releases: Release[] = RELEASES): Release[] {
  if (!releases.length) return []
  if (lastSeen === null) return releases.slice(0, 1)
  const i = releases.findIndex((r) => r.id === lastSeen)
  return i < 0 ? releases.filter((r) => r.id > lastSeen) : releases.slice(0, i)
}

// « Bonjour » le jour, « Bonsoir » à partir de 18 h (et la nuit).
export function hello(date: Date): 'Bonjour' | 'Bonsoir' {
  const h = date.getHours()
  return h >= 5 && h < 18 ? 'Bonjour' : 'Bonsoir'
}
