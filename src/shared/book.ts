// Modèle de page du design book, partagé entre le moteur (processus principal) et l'aperçu modifiable.
// Toutes les positions sont en millimètres sur une page A4 paysage.

export type Weight = 200 | 300 | 400 | 500

export interface ImageRef {
  id?: number // image en base (copier-coller d'une page à l'autre)
  url: string // mdeko:// pour l'aperçu et le PDF
  path: string // fichier, pour le PPTX
  width: number
  height: number
}

export interface TextStyle {
  size: number
  weight?: Weight
  color?: string
  align?: 'left' | 'center' | 'right' | 'justify'
  valign?: 'top' | 'middle' | 'bottom'
  lineHeight?: number
  letterSpacing?: number // pt
  italic?: boolean
  underline?: boolean
}

export interface Run {
  text: string
  color?: string
  weight?: Weight
  italic?: boolean
  underline?: boolean
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

// Texte modifiable dans l'aperçu : « intro », « wishes », « closing », « caption:<rendu> »,
// « needLabel:<besoin> », « note:<annotation> » ou « text:<page>|<élément> » (texte propre à ce book).
// Un texte vide avec `placeholder` n'est pas exporté.
export type EditKey = string

// `id` : élément que Mélanie peut déplacer et redimensionner dans l'aperçu (unique dans sa page).
// `adjusted` : elle l'a déjà fait (on peut alors le rétablir).
interface Common {
  id?: string
  adjusted?: boolean
}

export type Element = Common &
  (
    | (Box & { type: 'text'; runs: Run[]; style: TextStyle; link?: string; rotate?: number; edit?: EditKey; placeholder?: string })
    | (Box & { type: 'image'; image: ImageRef })
    | (Box & { type: 'rect'; fill?: string; line?: string; lineWidth?: number })
    | (Box & { type: 'ellipse'; fill?: string; line?: string; lineWidth?: number })
    // Autres formes de PowerPoint (rectangle arrondi, triangle, étoile…), dessinées dans leur boîte.
    | (Box & { type: 'shape'; shape: ShapeName; fill?: string; line?: string; lineWidth?: number })
    // Trait du milieu gauche au milieu droit de la boîte, tourné autour de son centre (degrés, sens des aiguilles
    // d'une montre) : droit, courbé ou en vague ; pointe au bout (`arrow`) et/ou au début (`arrowStart`).
    | (Box & {
        type: 'line'
        line?: string
        lineWidth?: number
        arrow?: boolean
        arrowStart?: boolean
        rotate?: number
        path?: LinePath
        bend?: number
        shift?: number
        dash?: LineDash
      })
  )

export type ShapeName = 'roundRect' | 'triangle' | 'diamond' | 'star' | 'heart' | 'callout' | 'blockArrow'
export const SHAPE_NAMES: ShapeName[] = ['roundRect', 'triangle', 'diamond', 'star', 'heart', 'callout', 'blockArrow']
export type LinePath = 'straight' | 'curve' | 'wave'
export type LineDash = 'solid' | 'dash' | 'dot'

// Objets que Mélanie insère dans l'aperçu, comme dans PowerPoint.
export type ObjectKind = 'text' | 'image' | 'rect' | 'ellipse' | 'line' | 'arrow' | ShapeName
export const OBJECT_KINDS: ObjectKind[] = ['text', 'image', 'rect', 'ellipse', 'line', 'arrow', ...SHAPE_NAMES]

// Mise en forme choisie dans la barre d'outils (texte : couleur, gras, italique, souligné, alignement ;
// forme : fond, trait, épaisseur, rotation). `fill: ''` : sans fond.
export interface ObjectStyle {
  color?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  align?: 'left' | 'center' | 'right'
  size?: number // pt (annotations ; ailleurs, c'est l'ajustement `size`)
  fill?: string
  line?: string
  lineWidth?: number // pt
  rotate?: number
  // Traits et flèches : forme du trait, courbure (décalage du milieu / longueur), place du sommet le long du
  // trait (courbe : -0,4 à 0,4 de la longueur, 0 = au milieu), pointes, pointillés.
  path?: LinePath
  bend?: number
  shift?: number
  startArrow?: boolean
  endArrow?: boolean
  dash?: LineDash
}

// Annotation supprimée, telle qu'en base, pour la remettre (⌘Z).
export type DeletedNote = Record<string, string | number | null>

// --- Traits et flèches -----------------------------------------------------------------------------
// Repère local d'un trait : de (0, h/2) à (w, h/2) dans sa boîte, avant rotation.

type Pt = [number, number]
export type LineShape = { w: number; h: number; lineWidth?: number; arrow?: boolean; arrowStart?: boolean; path?: LinePath; bend?: number; shift?: number; dash?: LineDash }

// Courbure par défaut d'une flèche courbe, amplitude par défaut d'une vague (rapportées à la longueur).
export const DEFAULT_BEND: Record<LinePath, number> = { straight: 0, curve: 0.25, wave: 0.06 }
export const BEND_LIMIT: Record<LinePath, number> = { straight: 0, curve: 0.6, wave: 0.25 }

export type CurvePart = { type: 'quadratic'; c: Pt; to: Pt } | { type: 'cubic'; c1: Pt; c2: Pt; to: Pt } | { type: 'line'; to: Pt }

// Une demi-vague tous les 10 mm environ (au moins deux).
const halfWaves = (w: number) => Math.max(2, Math.round(w / 10))

export const SHIFT_LIMIT = 0.4
// Une vague garde son sommet au milieu ; seule une courbe peut le déplacer le long du trait.
const shiftOf = (e: { path?: LinePath; shift?: number }) => (e.path === 'curve' ? Math.max(-SHIFT_LIMIT, Math.min(SHIFT_LIMIT, e.shift ?? 0)) : 0)

const bendOf = (e: { path?: LinePath; bend?: number }) => {
  const path = e.path ?? 'straight'
  return Math.max(-BEND_LIMIT[path], Math.min(BEND_LIMIT[path], e.bend ?? DEFAULT_BEND[path]))
}

// Le trait en morceaux de Bézier (PowerPoint les dessine tels quels ; le PDF et l'aperçu les échantillonnent).
export function lineCurves(e: LineShape): { start: Pt; parts: CurvePart[] } {
  const y = e.h / 2
  const bend = bendOf(e)
  if (e.path === 'curve') {
    // La courbe passe par son sommet, à `bend × longueur` du trait droit et décalé de `shift × longueur` le long
    // du trait : point de contrôle deux fois plus loin du milieu.
    return { start: [0, y], parts: [{ type: 'quadratic', c: [e.w / 2 + 2 * shiftOf(e) * e.w, y - 2 * bend * e.w], to: [e.w, y] }] }
  }
  if (e.path === 'wave') {
    const n = halfWaves(e.w)
    const step = e.w / n
    const height = (4 / 3) * bend * e.w // contrôles à 4/3 de l'amplitude : sommet à l'amplitude
    const parts: CurvePart[] = []
    for (let i = 0; i < n; i++) {
      const x0 = i * step
      const sign = i % 2 === 0 ? -1 : 1
      parts.push({ type: 'cubic', c1: [x0 + step / 3, y + sign * height], c2: [x0 + (2 * step) / 3, y + sign * height], to: [x0 + step, y] })
    }
    return { start: [0, y], parts }
  }
  return { start: [0, y], parts: [{ type: 'line', to: [e.w, y] }] }
}

// Écart maximal des points de contrôle de part et d'autre de la ligne droite (mm), pour la boîte de PowerPoint.
export function lineSpread(e: LineShape): number {
  const { start, parts } = lineCurves(e)
  let max = 0
  for (const p of parts) {
    const pts = p.type === 'line' ? [p.to] : p.type === 'quadratic' ? [p.c, p.to] : [p.c1, p.c2, p.to]
    for (const q of pts) max = Math.max(max, Math.abs(q[1] - start[1]))
  }
  return max
}

function samplePoints(e: LineShape): Pt[] {
  const { start, parts } = lineCurves(e)
  const out: Pt[] = [start]
  let from = start
  for (const p of parts) {
    if (p.type === 'line') out.push(p.to)
    else {
      const steps = p.type === 'quadratic' ? 48 : 20
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const u = 1 - t
        if (p.type === 'quadratic') out.push([u * u * from[0] + 2 * u * t * p.c[0] + t * t * p.to[0], u * u * from[1] + 2 * u * t * p.c[1] + t * t * p.to[1]])
        else
          out.push([
            u * u * u * from[0] + 3 * u * u * t * p.c1[0] + 3 * u * t * t * p.c2[0] + t * t * t * p.to[0],
            u * u * u * from[1] + 3 * u * u * t * p.c1[1] + 3 * u * t * t * p.c2[1] + t * t * t * p.to[1]
          ])
      }
    }
    from = p.to
  }
  return out
}

// Retire `length` mm au bout de la suite de points (place de la pointe).
function trimEnd(points: Pt[], length: number): Pt[] {
  const out = points.slice()
  let left = length
  while (out.length > 1 && left > 0) {
    const [a, b] = [out[out.length - 2], out[out.length - 1]]
    const d = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (d > left) {
      out[out.length - 1] = [b[0] - ((b[0] - a[0]) * left) / d, b[1] - ((b[1] - a[1]) * left) / d]
      return out
    }
    left -= d
    out.pop()
  }
  return out
}

// Pointe triangulaire au dernier point de `points`, orientée comme le trait qui y arrive.
function headAt(points: Pt[], size: number): string {
  const tip = points[points.length - 1]
  let i = points.length - 2
  while (i > 0 && Math.hypot(tip[0] - points[i][0], tip[1] - points[i][1]) < size) i--
  const from = points[Math.max(0, i)]
  const d = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1
  const [ux, uy] = [(tip[0] - from[0]) / d, (tip[1] - from[1]) / d]
  const base: Pt = [tip[0] - ux * size, tip[1] - uy * size]
  const corners: Pt[] = [tip, [base[0] - (uy * size) / 2, base[1] + (ux * size) / 2], [base[0] + (uy * size) / 2, base[1] - (ux * size) / 2]]
  return corners.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ')
}

// Dessin d'un trait ou d'une flèche dans sa boîte (mm) : chemin SVG, pointes, épaisseur et pointillés.
// Même dessin pour l'aperçu et le PDF.
export function lineDrawing(e: LineShape): { width: number; path: string; heads: string[]; dash: string | null; cap: 'butt' | 'round' } {
  const width = (e.lineWidth ?? 1.5) * 0.3528
  const head = Math.max(2, width * 3.5)
  let points = samplePoints(e)
  const heads: string[] = []
  if (e.arrow) {
    heads.push(headAt(points, head))
    points = trimEnd(points, head * 0.8)
  }
  if (e.arrowStart) {
    const reversed = points.slice().reverse()
    heads.push(headAt(samplePoints(e).reverse(), head))
    points = trimEnd(reversed, head * 0.8).reverse()
  }
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('')
  const dash = e.dash === 'dash' ? `${(width * 3.5).toFixed(2)} ${(width * 2.5).toFixed(2)}` : e.dash === 'dot' ? `0.01 ${(width * 2).toFixed(2)}` : null
  return { width, path, heads, dash, cap: e.dash === 'dot' ? 'round' : 'butt' }
}

// Extrémités d'un trait sur la page (mm), d'après sa boîte et son angle.
export function lineEnds(e: Box & { rotate?: number }): { start: Pt; end: Pt } {
  const a = ((e.rotate ?? 0) * Math.PI) / 180
  const [cx, cy] = [e.x + e.w / 2, e.y + e.h / 2]
  const [dx, dy] = [(Math.cos(a) * e.w) / 2, (Math.sin(a) * e.w) / 2]
  return { start: [cx - dx, cy - dy], end: [cx + dx, cy + dy] }
}

// Boîte et angle d'un trait tiré entre deux points (la hauteur de la boîte ne change pas).
export function lineFromEnds(start: Pt, end: Pt, h: number): { box: Box; rotate: number } {
  const w = Math.max(3, Math.hypot(end[0] - start[0], end[1] - start[1]))
  const [cx, cy] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  const rotate = ((((Math.atan2(end[1] - start[1], end[0] - start[0]) * 180) / Math.PI) % 360) + 360) % 360
  return { box: { x: cx - w / 2, y: cy - h / 2, w, h }, rotate }
}

// Point du milieu sur la page, comme dans Canva : sommet de la courbe ou de la vague, milieu d'un trait droit.
export function bendHandle(e: Box & { rotate?: number; path?: LinePath; bend?: number; shift?: number }): Pt {
  const [lx, ly] = [shiftOf(e) * e.w, -bendOf(e) * e.w] // repère du trait : x le long, y vers le bas
  const a = ((e.rotate ?? 0) * Math.PI) / 180
  return [e.x + e.w / 2 + lx * Math.cos(a) - ly * Math.sin(a), e.y + e.h / 2 + lx * Math.sin(a) + ly * Math.cos(a)]
}

// Point du milieu tiré au point `p` de la page. Un trait droit devient une courbe qui passe par ce point (où l'on
// veut, aussi vers un bout) ; ramené sur le trait, il redevient droit. Une vague ne change que de hauteur.
export function bendAt(e: Box & { rotate?: number; path?: LinePath }, p: Pt): { path: LinePath; bend: number; shift: number } {
  const a = ((e.rotate ?? 0) * Math.PI) / 180
  const [rx, ry] = [p[0] - (e.x + e.w / 2), p[1] - (e.y + e.h / 2)]
  const w = Math.max(e.w, 1)
  const along = (rx * Math.cos(a) + ry * Math.sin(a)) / w
  const across = (rx * Math.sin(a) - ry * Math.cos(a)) / w // vers le haut du trait
  if (e.path === 'wave') return { path: 'wave', bend: Math.max(-BEND_LIMIT.wave, Math.min(BEND_LIMIT.wave, across)), shift: 0 }
  if (Math.abs(across) < 0.02) return { path: 'straight', bend: 0, shift: 0 }
  return {
    path: 'curve',
    bend: Math.max(-BEND_LIMIT.curve, Math.min(BEND_LIMIT.curve, across)),
    shift: Math.max(-SHIFT_LIMIT, Math.min(SHIFT_LIMIT, along))
  }
}

// --- Formes -----------------------------------------------------------------------------------------

// Contour d'une forme dans sa boîte (mm), proche du dessin de PowerPoint. La bulle déborde sous sa boîte (sa pointe).
export function shapePath(shape: ShapeName, w: number, h: number): string {
  const f = (n: number) => n.toFixed(2)
  const poly = (pts: Pt[]) => `M${pts.map((p) => `${f(p[0])} ${f(p[1])}`).join('L')}Z`
  const rounded = (r: number, bottom: string) =>
    `M${f(r)} 0H${f(w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(w - r)} ${f(h)}${bottom}H${f(r)}A${f(r)} ${f(r)} 0 0 1 0 ${f(h - r)}V${f(r)}A${f(r)} ${f(r)} 0 0 1 ${f(r)} 0Z`
  switch (shape) {
    case 'roundRect':
      return rounded(Math.min(w, h) * 0.1667, '')
    case 'callout':
      return rounded(Math.min(w, h) * 0.1667, `H${f(w * 0.42)}L${f(w * 0.29)} ${f(h * 1.125)}L${f(w * 0.25)} ${f(h)}`)
    case 'triangle':
      return poly([
        [w / 2, 0],
        [w, h],
        [0, h]
      ])
    case 'diamond':
      return poly([
        [w / 2, 0],
        [w, h / 2],
        [w / 2, h],
        [0, h / 2]
      ])
    case 'star': {
      const pts: Pt[] = []
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? 1 : 0.382
        const a = -Math.PI / 2 + (i * Math.PI) / 5
        pts.push([w / 2 + (w / 2) * r * Math.cos(a), h * 0.525 + h * 0.525 * r * Math.sin(a)])
      }
      return poly(pts)
    }
    case 'heart':
      return (
        `M${f(w / 2)} ${f(h * 0.25)}` +
        `C${f(w * 0.5)} ${f(-h * 0.05)} ${f(-w * 0.05)} ${f(-h * 0.05)} 0 ${f(h * 0.3)}` +
        `C${f(w * 0.02)} ${f(h * 0.6)} ${f(w * 0.35)} ${f(h * 0.75)} ${f(w / 2)} ${f(h)}` +
        `C${f(w * 0.65)} ${f(h * 0.75)} ${f(w * 0.98)} ${f(h * 0.6)} ${f(w)} ${f(h * 0.3)}` +
        `C${f(w * 1.05)} ${f(-h * 0.05)} ${f(w * 0.5)} ${f(-h * 0.05)} ${f(w / 2)} ${f(h * 0.25)}Z`
      )
    case 'blockArrow': {
      const head = Math.min(w, h) * 0.5
      return poly([
        [0, h * 0.25],
        [w - head, h * 0.25],
        [w - head, 0],
        [w, h / 2],
        [w - head, h],
        [w - head, h * 0.75],
        [0, h * 0.75]
      ])
    }
  }
}

const COLOR = /^#[0-9a-f]{6}$/i

// Garde seulement des valeurs sûres (la mise en forme vient de l'interface et finit dans le HTML du PDF).
export function cleanStyle(input: unknown): ObjectStyle {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: ObjectStyle = {}
  for (const k of ['color', 'line'] as const) if (typeof s[k] === 'string' && COLOR.test(s[k])) out[k] = s[k]
  if (typeof s.fill === 'string' && (s.fill === '' || COLOR.test(s.fill))) out.fill = s.fill
  for (const k of ['bold', 'italic', 'underline'] as const) if (typeof s[k] === 'boolean') out[k] = s[k]
  if (s.align === 'left' || s.align === 'center' || s.align === 'right') out.align = s.align
  const num = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(v, max)) : undefined)
  const size = num(s.size, 5, 120)
  if (size !== undefined) out.size = size
  const lineWidth = num(s.lineWidth, 0.25, 20)
  if (lineWidth !== undefined) out.lineWidth = lineWidth
  const rotate = num(s.rotate, -3600, 3600)
  if (rotate !== undefined) out.rotate = ((rotate % 360) + 360) % 360
  if (s.path === 'straight' || s.path === 'curve' || s.path === 'wave') out.path = s.path
  if (s.dash === 'solid' || s.dash === 'dash' || s.dash === 'dot') out.dash = s.dash
  const bend = num(s.bend, -1, 1)
  if (bend !== undefined) out.bend = bend
  const shift = num(s.shift, -SHIFT_LIMIT, SHIFT_LIMIT)
  if (shift !== undefined) out.shift = shift
  for (const k of ['startArrow', 'endArrow'] as const) if (typeof s[k] === 'boolean') out[k] = s[k]
  return out
}

export interface Page {
  key: string // identifie la page pour y rattacher annotations et ajustements (« cover », « render:12 »…)
  elements: Element[]
  hidden?: boolean // retirée par Mélanie : montrée grisée dans l'aperçu, ni exportée ni numérotée
}

// Ajustement fait dans l'aperçu : position et taille (mm), taille du texte (pt), texte remplacé.
export interface BookAdjustment {
  x?: number
  y?: number
  w?: number
  h?: number
  size?: number
  text?: string
  style?: ObjectStyle
}

export const PAGE_SIZE = { width: 297, height: 210 }

// Clé d'édition d'un texte propre au book (sans équivalent dans la base).
export const textKey = (pageKey: string, elementId: string) => `text:${pageKey}|${elementId}`
