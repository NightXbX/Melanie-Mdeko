import { describe, expect, it } from 'vitest'
import { cleanDictation, finalDictation, plausibleSpeech, wavSeconds } from './dictation'

describe('cleanDictation', () => {
  it('garde seulement le texte entre les balises', () => {
    expect(cleanDictation('Voici la transcription :\n<texte>Rendez-vous jeudi à 14 h chez Mme Durand.</texte>\nBonne journée !')).toBe(
      'Rendez-vous jeudi à 14 h chez Mme Durand.'
    )
    expect(cleanDictation('<texte></texte>')).toBe('')
    expect(cleanDictation('<texte>Commander le canapé')).toBe('Commander le canapé')
  })

  it('retire les commentaires, guillemets, silences et la consigne recopiée', () => {
    expect(cleanDictation('Bien sûr, voici le texte : « Ajoute deux lampes. »')).toBe('Ajoute deux lampes.')
    expect(cleanDictation('(silence)')).toBe('')
    expect(cleanDictation('Tu es un logiciel de dictée. Ajoute un tapis berbère au salon.')).toBe('Ajoute un tapis berbère au salon.')
    expect(cleanDictation('Retire seulement les hésitations. Écris-le comme elle l’aurait tapé.')).toBe('')
  })
})

describe('dictée en direct', () => {
  it('lit la durée d’un WAV et repère un texte inventé', () => {
    const wav = new Uint8Array(44 + 32_000 * 2)
    new DataView(wav.buffer).setUint32(28, 32_000, true)
    expect(wavSeconds(wav)).toBe(2)
    expect(plausibleSpeech('Ajoute deux lampes au salon', 2)).toBe(true)
    expect(plausibleSpeech('mot '.repeat(40), 2)).toBe(false)
  })

  it('garde le direct si la relecture finale en a perdu une bonne partie', () => {
    const live = 'Il faut commander le canapé en velours vert, puis appeler le menuisier pour la bibliothèque du salon.'
    expect(finalDictation('Il faut commander le canapé.', live, true)).toBe(live)
    expect(finalDictation('Il faut commander le canapé.', live, false)).toBe('Il faut commander le canapé.')
    expect(finalDictation('', live, true)).toBe(live)
    const reread = 'Il faut commander le canapé en velours vert, puis appeler le menuisier pour la bibliothèque.'
    expect(finalDictation(reread, live, true)).toBe(reread)
  })
})
