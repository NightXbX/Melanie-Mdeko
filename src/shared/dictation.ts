// Dictée : consigne du modèle d'écoute et nettoyage de sa réponse.
//
// Le modèle d'écoute est un modèle de langage : sur un extrait court ou flou, il lui arrive de répondre à la
// demande, de commenter (« Voici le texte : ») ou de recopier sa consigne. On lui demande donc le texte entre
// <texte> et </texte>, et tout le reste est jeté.

export const DICTATION_SYSTEM =
  'Tu es un logiciel de dictée. Tu reçois un enregistrement d’une décoratrice d’intérieur qui dicte un message ' +
  '(pour son assistant ou son agenda) et tu le transcris en français.\n' +
  '- Transcris TOUT ce qu’elle dit, du début à la fin, dans l’ordre : ne résume pas, ne raccourcis pas, ne saute aucune phrase.\n' +
  '- Écris-le comme elle l’aurait tapé : ponctuation, majuscules, chiffres pour les dates, heures, prix et cotes.\n' +
  '- Retire seulement les hésitations (« euh », « bah », « hum ») ; si elle se reprend clairement (« non, plutôt jeudi »), garde sa version finale.\n' +
  '- Corrige un mot visiblement mal prononcé d’après le contexte (décoration, mobilier, matériaux, couleurs, marques).\n' +
  '- Ne réponds jamais à ce qu’elle demande, n’ajoute aucun commentaire, n’invente rien.\n' +
  'Réponds uniquement par le texte entre <texte> et </texte>. Si on n’entend aucune parole : <texte></texte>.'

export const DICTATION_ASK = 'Transcris cet enregistrement.'

// Morceaux de la consigne : s'ils reviennent dans la réponse, c'est que le modèle l'a recopiée.
const ECHOES = [
  'logiciel de dictée',
  'transcris tout',
  'aurait tapé',
  'ne résume pas',
  'hésitations',
  'version finale',
  'mal prononcé',
  'aucune parole',
  'ne réponds jamais',
  'transcris cet enregistrement',
  'décoratrice d’intérieur qui dicte',
  'ce qui précède est déjà écrit'
]
const SILENCE = /^[([]?\s*(silence|inaudible|aucune parole|rien|musique|bruit)\s*[)\].]?$/i
const CHATTER = /^(voici|voilà|bien sûr|d[’']accord|très bien|transcription|texte transcrit)\b[^.!?\n]*:\s*/i

// Texte dicté d'après la réponse du modèle : entre les balises, sans commentaire ni consigne recopiée.
export function cleanDictation(raw: string): string {
  let text = raw.replace(/\r/g, '')
  const open = text.search(/<texte>/i)
  if (open >= 0) {
    text = text.slice(open + '<texte>'.length)
    const close = text.search(/<\/texte>/i)
    if (close >= 0) text = text.slice(0, close)
  }
  text = text.replace(/<\/?texte>/gi, '').trim()
  text = text.replace(CHATTER, '').trim()
  // Guillemets autour de tout le texte.
  const quoted = /^[«"“]\s*([\s\S]*?)\s*[»"”]$/.exec(text)
  if (quoted) text = quoted[1]
  // Phrase qui recopie la consigne : retirée.
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/)
  text = sentences.filter((s) => !ECHOES.some((e) => s.toLowerCase().includes(e))).join(' ')
  text = text.replace(/\s+/g, ' ').trim()
  return SILENCE.test(text) ? '' : text
}

// Durée (s) d'un extrait WAV PCM, d'après son en-tête.
export function wavSeconds(wav: Uint8Array): number {
  if (wav.length < 44) return 0
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const bytesPerSecond = view.getUint32(28, true)
  return bytesPerSecond ? (wav.length - 44) / bytesPerSecond : 0
}

// Un bout de dictée en direct qui donne bien plus de mots qu'on ne peut en dire dans ce temps est inventé.
export function plausibleSpeech(text: string, seconds: number): boolean {
  const words = text.split(/\s+/).filter(Boolean).length
  return words <= 5 * seconds + 4
}

const words = (t: string) => t.split(/\s+/).filter(Boolean).length

// Texte final : la relecture de tout l'enregistrement, sauf si elle a visiblement perdu une bonne partie de ce
// que le direct avait écrit (le direct est alors gardé).
export function finalDictation(reread: string, live: string, liveComplete: boolean): string {
  if (!reread) return live
  if (liveComplete && words(live) >= 8 && words(reread) < 0.6 * words(live)) return live
  return reread
}
