import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase } from './db/database'
import {
  addMarker,
  addNeed,
  adjustElement,
  deletePaint,
  duplicateNeed,
  duplicateProject,
  setNeedQuantity,
  normalizeHex,
  removeMarker,
  replaceRenderImage,
  updatePaint,
  updatePaintBrand,
  listAdjustments,
  resetPageAdjustments,
  setNeedImages,
  addNote,
  addObject,
  styleNote,
  editBookText,
  listNotes,
  moveNote,
  copyNote,
  createPaint,
  createProject,
  getProject,
  getSettings,
  listHiddenPages,
  listPaints,
  listProjects,
  saveArtisan,
  saveSettings,
  setNeedChoice,
  setNeedRoom,
  setPageHidden,
  setProjectLinks,
  setRooms,
  suggestAlternatives,
  updateProject,
  wishesText
} from './projects'

let db: DatabaseSync

beforeEach(() => {
  db = openDatabase(':memory:')
  migrate(db)
  const assises = (db.prepare("SELECT id FROM families WHERE name = 'Assises'").get() as { id: number }).id
  db.prepare("INSERT INTO categories (id, family_id, name) VALUES (1, ?, 'Fauteuils'), (2, ?, 'Chaises')").run(assises, assises)
  const add = db.prepare('INSERT INTO articles (id, name, category_id, price_cents, url_clean) VALUES (?, ?, ?, ?, ?)')
  add.run(1, 'Fauteuil choisi', 1, 30000, 'https://a/1')
  add.run(2, 'Fauteuil proche', 1, 32000, 'https://a/2')
  add.run(3, 'Fauteuil même lien', 1, 30500, 'https://a/1')
  add.run(4, 'Fauteuil cher', 1, 120000, 'https://a/4')
  add.run(5, 'Fauteuil moyen', 1, 45000, 'https://a/5')
  add.run(6, 'Chaise', 2, 30000, 'https://a/6')
})

describe('projets', () => {
  it('crée, liste et modifie un projet', () => {
    const id = createProject(db, 'Mme', 'Durand')
    updateProject(db, id, { phone: '01 02', texts: { intro: null, wishes: 'Texte perso', closing: null } })
    expect(listProjects(db).map((p) => p.title)).toEqual(['Mme Durand'])
    const p = getProject(db, id)!
    expect(p.phone).toBe('01 02')
    expect(p.texts.wishes).toBe('Texte perso')
    expect(p.bookDate).toMatch(/^\d{4}-\d{2}$/)
  })

  it('crée un devis sans les pages de présentation, et repasse en design book', () => {
    const id = createProject(db, 'Mme', 'Durand', 'quote')
    const p = getProject(db, id)!
    expect(p.kind).toBe('quote')
    expect(p.coverAddress).toBe(true)
    expect(listProjects(db)[0].kind).toBe('quote')
    expect(listHiddenPages(db, id).sort()).toEqual(['artisans', 'closing', 'intro', 'toc', 'wishes'])
    setPageHidden(db, id, 'render:1', true)
    setPageHidden(db, id, 'render:1', true)
    updateProject(db, id, { kind: 'book' })
    expect(listHiddenPages(db, id)).toEqual(['render:1'])
    setPageHidden(db, id, 'render:1', false)
    expect(listHiddenPages(db, id)).toEqual([])
    expect(getProject(db, createProject(db, 'M.', 'Martin'))!.coverAddress).toBe(false)
  })

    it('remplit le texte « Vos envies » avec les pièces du projet', () => {
    const id = createProject(db, 'Mme', 'Durand')
    setRooms(db, id, ['Entrée', 'Salon', ' ', 'Chambre'])
    saveSettings(db, { wishesText: 'Le relooking concerne votre {pieces}.' })
    expect(wishesText(getProject(db, id)!, getSettings(db))).toBe('Le relooking concerne votre entrée, salon et chambre.')
  })
})

describe('besoins', () => {
  it('propose des alternatives de la même catégorie au prix le plus proche, sans doublon de lien', () => {
    expect(suggestAlternatives(db, 1)).toEqual([2, 5, 4])
  })

  it('ajoute un besoin avec « Mon choix » et ses alternatives', () => {
    const id = createProject(db, '', 'Durand')
    addNeed(db, id, 1)
    const need = getProject(db, id)!.needs[0]
    expect(need.category).toBe('Fauteuils')
    expect(need.choice?.name).toBe('Fauteuil choisi')
    expect(need.alternatives.map((a) => a.id)).toEqual([2, 5, 4])
  })

  it('range un besoin dans une pièce, qui le garde quand on ajoute ou retire d’autres pièces', () => {
    const id = createProject(db, '', 'Durand')
    setRooms(db, id, ['Entrée', 'Salon'])
    const salon = getProject(db, id)!.rooms[1].id
    const need = addNeed(db, id, 1, salon)
    setNeedRoom(db, addNeed(db, id, 6), salon)
    setRooms(db, id, ['Salon', 'Chambre'])
    const project = getProject(db, id)!
    expect(project.rooms.map((r) => r.name)).toEqual(['Salon', 'Chambre'])
    expect(project.rooms[0].id).toBe(salon)
    expect(project.needs.map((n) => n.roomId)).toEqual([salon, salon])
    setRooms(db, id, ['Chambre'])
    expect(getProject(db, id)!.needs.find((n) => n.id === need)?.roomId).toBeNull()
  })

  it('duplique un besoin dans une autre pièce, ou juste à côté dans la même pièce', () => {
    const id = createProject(db, '', 'Durand')
    setRooms(db, id, ['Salon', 'Chambre'])
    const [salon, chambre] = getProject(db, id)!.rooms.map((r) => r.id)
    const need = addNeed(db, id, 1, salon)
    const after = addNeed(db, id, 6, salon)
    setNeedQuantity(db, need, 2)
    db.exec("INSERT INTO images (id, rel_path) VALUES (1, 'a.jpg')")
    setNeedImages(db, need, [1])
    const original = getProject(db, id)!.needs.find((n) => n.id === need)!

    const copy = duplicateNeed(db, need, chambre)
    const copied = getProject(db, id)!.needs.find((n) => n.id === copy)!
    expect(copied.roomId).toBe(chambre)
    expect(copied.choice?.id).toBe(original.choice?.id)
    expect(copied.alternatives.map((a) => a.id)).toEqual(original.alternatives.map((a) => a.id))
    expect(copied.quantity).toBe(2)
    expect(db.prepare('SELECT image_id FROM need_images WHERE need_id = ?').all(copy)).toEqual([{ image_id: 1 }])

    const twin = duplicateNeed(db, need, salon)
    expect(getProject(db, id)!.needs.map((n) => n.id)).toEqual([need, twin, after, copy])
  })

  it('échange « Mon choix » avec une alternative', () => {
    const id = createProject(db, '', 'Durand')
    const needId = addNeed(db, id, 1)
    setNeedChoice(db, needId, 5)
    const need = getProject(db, id)!.needs[0]
    expect(need.choice?.id).toBe(5)
    expect(need.alternatives.map((a) => a.id)).toEqual([2, 1, 4])
  })
})

describe('teintes et artisans', () => {
  it('crée une teinte et la rattache au projet', () => {
    const id = createProject(db, '', 'Durand')
    const paint = createPaint(db, { brand: 'Bilboquet Deco', name: 'Marelle', reference: null, hex: '#F4F2ED' })
    const artisan = saveArtisan(db, { id: null, trade: 'Peintre', name: 'Atelier', city: 'Lille', phone: null, email: null })
    setProjectLinks(db, id, 'project_paints', [paint])
    setProjectLinks(db, id, 'project_artisans', [artisan])
    expect(listPaints(db).map((p) => p.name)).toEqual(['Marelle'])
    expect(getProject(db, id)!.paintIds).toEqual([paint])
    expect(getProject(db, id)!.artisanIds).toEqual([artisan])
  })

  it('modifie et supprime une teinte', () => {
    const id = createProject(db, '', 'Durand')
    const paint = createPaint(db, { brand: 'Farrow & Ball', name: 'Marelle', reference: null, hex: 'f4f2ed' })
    setProjectLinks(db, id, 'project_paints', [paint])
    expect(listPaints(db)[0].hex).toBe('#F4F2ED')
    updatePaint(db, paint, { brand: 'Tollens', name: ' Lin ', reference: 'T-12', hex: 'pas une couleur' })
    expect(listPaints(db)).toEqual([expect.objectContaining({ brand: 'Tollens', name: 'Lin', reference: 'T-12', hex: null })])
    deletePaint(db, paint)
    expect(listPaints(db)).toEqual([])
    expect(getProject(db, id)!.paintIds).toEqual([])
  })

  it('lit un code couleur écrit à la main', () => {
    expect(normalizeHex('#e8e2d6')).toBe('#E8E2D6')
    expect(normalizeHex(' abc ')).toBe('#AABBCC')
    expect(normalizeHex('#12345')).toBeNull()
    expect(normalizeHex('')).toBeNull()
  })

  it('renomme une marque, ou la réunit à une marque existante', () => {
    const a = createPaint(db, { brand: 'Bilbo', name: 'Marelle', reference: null, hex: null })
    const b = createPaint(db, { brand: 'Unikalo', name: 'Craie', reference: null, hex: null })
    updatePaintBrand(db, 'Bilbo', { name: 'Bilboquet Deco', promoCode: 'PRO' })
    expect(listPaints(db).find((p) => p.id === a)).toMatchObject({ brand: 'Bilboquet Deco', promoCode: 'PRO' })
    updatePaintBrand(db, 'Unikalo', { name: 'bilboquet deco', promoCode: null })
    expect(listPaints(db).find((p) => p.id === b)).toMatchObject({ brand: 'Bilboquet Deco', promoCode: 'PRO' })
    expect((db.prepare('SELECT count(*) AS n FROM paint_brands').get() as { n: number }).n).toBe(1)
  })
})

describe('rendus 3D', () => {
  it('repère un objet et l’ajoute au projet s’il n’y est pas encore', () => {
    const id = createProject(db, '', 'Durand')
    db.exec("INSERT INTO images (id, rel_path) VALUES (1, 'a.jpg'), (2, 'b.jpg')")
    db.prepare('INSERT INTO renders (id, project_id, image_id) VALUES (1, ?, 1)').run(id)
    addNeed(db, id, 1)
    addMarker(db, 1, 1, 0.2, 0.3)
    const marker = addMarker(db, 1, 6, 1.4, -1)
    const p = getProject(db, id)!
    expect(p.needs.map((n) => n.choice?.id)).toEqual([1, 6])
    expect(p.renders[0].markers.map((m) => [m.article.id, m.x, m.y])).toEqual([
      [1, 0.2, 0.3],
      [6, 1, 0]
    ])
    removeMarker(db, marker)
    expect(getProject(db, id)!.renders[0].markers).toHaveLength(1)
    expect(getProject(db, id)!.needs).toHaveLength(2)
  })

  it('remplace l’image d’un rendu en gardant sa place et ses repères', () => {
    const id = createProject(db, '', 'Durand')
    db.exec("INSERT INTO images (id, rel_path) VALUES (1, 'a.jpg'), (2, 'b.jpg'), (3, 'ia.jpg')")
    db.prepare('INSERT INTO renders (id, project_id, image_id) VALUES (1, ?, 1)').run(id)
    db.exec("INSERT INTO render_versions (id, render_id, image_id) VALUES (1, 1, 3); UPDATE renders SET active_version_id = 1")
    addMarker(db, 1, 1, 0.5, 0.5)
    replaceRenderImage(db, 1, 2)
    const r = getProject(db, id)!.renders[0]
    expect(r.imageId).toBe(2)
    expect(r.edited).toBe(false)
    expect(r.markers).toHaveLength(1)
  })
})

describe('modifications dans l’aperçu', () => {
  it('modifie un morceau du compte-rendu sans toucher au reste', () => {
    const id = createProject(db, 'Mme', 'Durand')
    updateProject(db, id, { report: 'Salon : canapé validé.\r\n\r\nChambre : papier peint à revoir.' })
    expect(getProject(db, id)!.report).toBe('Salon : canapé validé.\n\nChambre : papier peint à revoir.')
    // Seconde colonne du book : « Chambre… » (caractères 24 à 56).
    editBookText(db, id, 'report:24:56', 'Chambre : papier peint choisi.')
    expect(getProject(db, id)!.report).toBe('Salon : canapé validé.\n\nChambre : papier peint choisi.')
  })

  it('met à jour textes, légendes, titres de besoin et annotations', () => {
    const id = createProject(db, 'Mme', 'Durand')
    db.exec("INSERT INTO images (id, rel_path) VALUES (1, 'a.jpg')")
    db.prepare("INSERT INTO renders (id, project_id, image_id) VALUES (1, ?, 1)").run(id)
    const needId = addNeed(db, id, 1)

    editBookText(db, id, 'intro', 'Nouvel avant-propos  ')
    editBookText(db, id, 'caption:1', 'Vue depuis l’entrée')
    editBookText(db, id, `needLabel:${needId}`, 'Fauteuils du salon')
    const p = getProject(db, id)!
    expect(p.texts.intro).toBe('Nouvel avant-propos')
    expect(p.renders[0].caption).toBe('Vue depuis l’entrée')
    expect(p.needs[0].label).toBe('Fauteuils du salon')

    const noteId = addNote(db, id, 'render:1', 40, 180)
    editBookText(db, id, `note:${noteId}`, 'Banquette sur mesure')
    moveNote(db, noteId, 60, 185)
    expect(listNotes(db, id)).toEqual([
      { id: noteId, pageKey: 'render:1', kind: 'text', x: 60, y: 185, w: 90, h: null, imageId: null, style: {}, text: 'Banquette sur mesure' }
    ])
    // Une annotation vidée disparaît.
    editBookText(db, id, `note:${noteId}`, '  ')
    expect(listNotes(db, id)).toEqual([])
  })

  it('insère des formes et garde leur mise en forme (valeurs sûres seulement)', () => {
    const id = createProject(db, '', 'Durand')
    const arrow = addObject(db, id, 'cover', 'arrow')
    styleNote(db, arrow, { rotate: 405, line: '#5E4553' })
    styleNote(db, arrow, { lineWidth: 3, color: 'red;background:url(x)' } as never)
    moveNote(db, arrow, 20, 30, 70, 8)
    expect(listNotes(db, id)[0]).toMatchObject({ kind: 'arrow', x: 20, y: 30, w: 70, h: 8, style: { rotate: 45, line: '#5E4553', lineWidth: 3 } })
    expect(listNotes(db, id)[0].style).not.toHaveProperty('color')
    // Une forme sans texte n'est pas supprimée quand on vide son texte.
    editBookText(db, id, `note:${arrow}`, '')
    expect(listNotes(db, id)).toHaveLength(1)
    expect(() => addObject(db, id, 'cover', 'image')).toThrow()
  })

  it('insère les autres formes et les flèches courbes, copie et change de page', () => {
    const id = createProject(db, '', 'Durand')
    const star = addObject(db, id, 'cover', 'star', { x: 10, y: 20, style: { fill: '#BFB6A3' } })
    const wave = addObject(db, id, 'cover', 'arrow', { style: { path: 'wave', bend: 3, startArrow: true, dash: 'dot' } })
    const [s1, s2] = listNotes(db, id)
    expect(s1).toMatchObject({ kind: 'star', x: 10, y: 20, w: 40, style: { fill: '#BFB6A3' } })
    // Courbure bornée, valeurs inconnues ignorées.
    expect(s2.style).toEqual({ path: 'wave', bend: 1, startArrow: true, dash: 'dot' })
    styleNote(db, wave, { path: 'spiral', dash: 'long' } as never)
    expect(listNotes(db, id)[1].style).toEqual({ path: 'wave', bend: 1, startArrow: true, dash: 'dot' })

    // Copier-coller : même objet, autre page et autre place ; l'original ne bouge pas.
    const copy = copyNote(db, id, star, 'intro', 50, 60)!
    expect(listNotes(db, id).find((n) => n.id === copy)).toMatchObject({ pageKey: 'intro', kind: 'star', x: 50, y: 60, w: 40, style: { fill: '#BFB6A3' } })
    expect(listNotes(db, id).find((n) => n.id === star)).toMatchObject({ pageKey: 'cover', x: 10 })
    expect(copyNote(db, id, 9999, 'intro', 0, 0)).toBeNull()

    // Glissé sur une autre page.
    moveNote(db, star, 30, 40, 40, 38, 'wishes')
    expect(listNotes(db, id).find((n) => n.id === star)).toMatchObject({ pageKey: 'wishes', x: 30, y: 40 })
    moveNote(db, star, 31, 40)
    expect(listNotes(db, id).find((n) => n.id === star)).toMatchObject({ pageKey: 'wishes', x: 31 })
  })

  it('garde la mise en forme des textes du book, effacée par « Remettre à sa place »', () => {
    const id = createProject(db, '', 'Durand')
    adjustElement(db, id, 'cover', 'client', { style: { bold: true } })
    adjustElement(db, id, 'cover', 'client', { style: { color: '#2B3840' } })
    expect(listAdjustments(db, id)).toEqual({ 'cover|client': { style: { bold: true, color: '#2B3840' } } })
    adjustElement(db, id, 'cover', 'client', null)
    expect(listAdjustments(db, id)).toEqual({})
  })

  it('garde les ajustements de l’aperçu et les textes propres au book', () => {
    const id = createProject(db, '', 'Durand')
    adjustElement(db, id, 'cover', 'logo', { x: 30, y: 70 })
    adjustElement(db, id, 'cover', 'logo', { size: 90 })
    editBookText(db, id, 'text:need:4|choice:1:name', 'Fauteuil velours')
    expect(listAdjustments(db, id)).toEqual({
      'cover|logo': { x: 30, y: 70, size: 90 },
      'need:4|choice:1:name': { text: 'Fauteuil velours' }
    })
    adjustElement(db, id, 'cover', 'logo', null)
    expect(Object.keys(listAdjustments(db, id))).toEqual(['need:4|choice:1:name'])
    // Remettre la page en place garde le texte écrit.
    adjustElement(db, id, 'need:4', 'choice:1:name', { w: 80 })
    resetPageAdjustments(db, id, 'need:4')
    expect(listAdjustments(db, id)).toEqual({ 'need:4|choice:1:name': { text: 'Fauteuil velours' } })
  })

  it('montre les photos choisies pour « Mon choix », oubliées quand le choix change', () => {
    const img = db.prepare("INSERT INTO images (rel_path) VALUES ('images/a.jpg'), ('images/b.jpg')")
    img.run()
    db.prepare('INSERT INTO article_images (article_id, image_id, sort) VALUES (1, 1, 0), (1, 2, 1)').run()
    const id = createProject(db, '', 'Durand')
    const needId = addNeed(db, id, 1)
    setNeedImages(db, needId, [2, 1])
    expect(getProject(db, id)!.needs[0].bookImageIds).toEqual([2, 1])
    expect(getProject(db, id)!.needs[0].choiceImages.map((i) => i.id)).toEqual([1, 2])
    setNeedChoice(db, needId, 5)
    expect(getProject(db, id)!.needs[0].bookImageIds).toEqual([])
  })

  it('range les teintes sans marque dans « Teintes et couleurs »', () => {
    createPaint(db, { brand: ' ', name: 'Lin', reference: null, hex: '#eeeeee' })
    expect(listPaints(db)[0].brand).toBe('Teintes et couleurs')
  })
})

describe('duplication', () => {
  it('copie tout le projet pour un autre client, sans toucher à l’original', () => {
    const id = createProject(db, 'Mme', 'Durand')
    setRooms(db, id, ['Salon', 'Chambre'])
    const salon = getProject(db, id)!.rooms[0].id
    const need = addNeed(db, id, 1, salon)
    updateProject(db, id, { report: '# Réunion' })
    adjustElement(db, id, `need:${need}`, 'title', { x: 10 })
    setPageHidden(db, id, 'toc', true)

    const copy = duplicateProject(db, id, { clientTitle: 'M.', clientName: 'Martin', kind: 'quote' })
    const p = getProject(db, copy)!
    expect(p).toMatchObject({ clientTitle: 'M.', clientName: 'Martin', kind: 'quote', report: '# Réunion' })
    expect(p.rooms.map((r) => r.name)).toEqual(['Salon', 'Chambre'])
    // Le besoin est copié, rangé dans la pièce copiée ; les réglages de l'aperçu suivent le nouveau besoin.
    expect(p.needs).toHaveLength(1)
    expect(p.needs[0].roomId).toBe(p.rooms[0].id)
    expect(p.needs[0].choice?.id).toBe(1)
    expect(Object.keys(listAdjustments(db, copy))).toEqual([`need:${p.needs[0].id}|title`])
    // Devis : ses pages de présentation sont retirées.
    expect(listHiddenPages(db, copy)).toContain('toc')
    expect(getProject(db, id)!.kind).toBe('book')
    expect(getProject(db, id)!.needs[0].id).toBe(need)
  })
})
