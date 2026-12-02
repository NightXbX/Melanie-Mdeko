import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import {
  bendAt,
  bendHandle,
  DEFAULT_BEND,
  lineDrawing,
  lineEnds,
  lineFromEnds,
  PAGE_SIZE,
  shapePath,
  type BookAdjustment,
  type Box,
  type Element,
  type LinePath,
  type ObjectKind,
  type ObjectStyle,
  type Page,
  type ShapeName
} from '@shared/book'
import { useApp, useUndoHandler } from '../../app-context'
import { hasImages, readDrop, uploadDrop } from '../../lib/images'
import { useViewActive } from '../../lib/keep-alive'
import { Icon } from '../Icon'

const CSS_PX_PER_MM = 96 / 25.4

// Les textes d'une seule ligne se valident avec Entrée ; les paragraphes acceptent les retours à la ligne.
const SINGLE_LINE = /^(caption|needLabel|text):/

// Couleurs proposées : celles de la charte d'abord, puis quelques couleurs franches pour signaler.
const PALETTE = [
  { hex: '#1F1F1F', name: 'Noir' },
  { hex: '#6B6660', name: 'Gris' },
  { hex: '#BFB6A3', name: 'Taupe' },
  { hex: '#9C927E', name: 'Taupe foncé' },
  { hex: '#CCC7B9', name: 'Gris clair' },
  { hex: '#2B3840', name: 'Bleu nuit' },
  { hex: '#5E4553', name: 'Prune' },
  { hex: '#FFFFFF', name: 'Blanc' },
  { hex: '#C0392B', name: 'Rouge' },
  { hex: '#D68910', name: 'Orange' },
  { hex: '#2E7D4F', name: 'Vert' },
  { hex: '#2563A8', name: 'Bleu' }
]

interface Props {
  projectId: number
  version: unknown
  onChanged(): void
}

type Pt = [number, number]
type TextElement = Extract<Element, { type: 'text' }>
type LineElement = Extract<Element, { type: 'line' }>
type Selection = { pageKey: string; element: Element } | null
// Pendant un geste : position, et pour un trait son angle et son point du milieu (forme, courbure, place).
type Live = { key: string; box: Box; rotate?: number; path?: LinePath; bend?: number; shift?: number } | null
type Undo = () => Promise<unknown>
type DragMode = 'move' | 'resize' | 'start' | 'end' | 'bend'

// Objet copié (⌘C ou « Copier ») : un objet inséré, une image ou un texte du book. Gardé pour tous les projets.
type Copied = { projectId: number; pageKey: string; x: number; y: number } & ({ note: number } | { imageId: number; w: number; h: number } | { text: string; w: number })
const CLIP_TYPE = 'application/x-mdeko-objet'
let copied: Copied | null = null

const PAGE_MARGIN = 10 // un objet posé sur une autre page y tient entièrement, à 10 mm des bords au moins

const keyOf = (pageKey: string, e: Element) => `${pageKey}|${e.id}`
// Élément tel qu'il est pendant un geste (place, et pour un trait : angle et point du milieu).
const liveLine = (e: Element, l: Live): Element => {
  if (!l) return e
  if (e.type !== 'line') return { ...e, ...l.box }
  const { rotate, path, bend, shift } = l
  return { ...e, ...l.box, ...(rotate !== undefined ? { rotate } : {}), ...(bend !== undefined ? { path, bend, shift } : {}) }
}
const noteId = (e: Element) => (e.id?.startsWith('note:') ? Number(e.id.slice(5)) : null)
const isShape = (e: Element | null) => e?.type === 'rect' || e?.type === 'ellipse' || e?.type === 'shape' || e?.type === 'line'
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)))
const isEditing = () => {
  const t = document.activeElement
  return (t instanceof HTMLElement && t.isContentEditable) || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement
}

// Objet posé sur une autre page : il y tient entièrement (réduit s'il le faut, une image garde ses proportions).
function fitOnPage(e: Element, box: Box, rotate?: number): Box {
  const [W, H, M] = [PAGE_SIZE.width, PAGE_SIZE.height, PAGE_MARGIN]
  if (e.type === 'line') {
    const { start, end } = lineEnds({ ...box, rotate })
    const shift = (a: number, b: number, size: number) => {
      const [lo, hi] = [Math.min(a, b), Math.max(a, b)]
      return lo < M ? M - lo : hi > size - M ? Math.max(M - lo, size - M - hi) : 0
    }
    return { ...box, x: box.x + shift(start[0], end[0], W), y: box.y + shift(start[1], end[1], H) }
  }
  const k = Math.min(1, (W - 2 * M) / box.w, e.type === 'text' ? 1 : (H - 2 * M) / box.h)
  const [w, h] = [box.w * k, box.h * k]
  return { x: clamp(box.x, M, W - M - w), y: clamp(box.y, M, H - M - (e.type === 'text' ? 10 : h)), w, h }
}

// Aperçu du book, page par page, modifiable sur place comme dans PowerPoint : barre d'outils en haut (insérer
// un texte, une image, une forme ; mettre en forme l'élément choisi), clic sur un texte pour le changer, glisser
// pour déplacer (jusque sur la page du dessus ou du dessous), poignée pour la taille, double-clic pour une
// annotation, ⌘C / ⌘V pour copier d'une page à l'autre. Tout se retrouve à l'identique dans le PDF et le
// PowerPoint ; ⌘Z annule chaque geste.
export function BookPreview({ projectId, version, onChanged }: Props) {
  const { notify } = useApp()
  const [pages, setPages] = useState<Page[]>([])
  const [scale, setScale] = useState(1) // px d'écran par mm
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [selected, setSelected] = useState<Selection>(null)
  const [live, setLive] = useState<Live>(null) // position pendant un déplacement, jusqu'au rechargement
  const [dragging, setDragging] = useState<{ from: string; to: string | null } | null>(null)
  const [canPaste, setCanPaste] = useState(copied !== null)
  const undo = useRef<Undo[]>([])
  const panel = useRef<HTMLDivElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const pointerPage = useRef<string | null>(null) // page sous la souris : là où l'on colle
  const active = useViewActive()
  const api = window.mdeko.projects

  const load = async (select?: { pageKey: string; id: string }) => {
    const next = await api.pages(projectId)
    setPages(next)
    setLive(null)
    // La sélection suit l'élément rechargé (nouvelle position, nouvelle taille), ou l'objet qu'on vient d'insérer.
    setSelected((s) => {
      const target = select ?? (s ? { pageKey: s.pageKey, id: s.element.id } : null)
      if (!target) return null
      const element = next.find((p) => p.key === target.pageKey)?.elements.find((e) => e.id === target.id)
      return element ? { pageKey: target.pageKey, element } : null
    })
  }

  useEffect(() => {
    const t = setTimeout(() => void load(), 200)
    return () => clearTimeout(t)
  }, [projectId, version])

  useEffect(() => {
    const el = panel.current
    if (!el) return
    const observer = new ResizeObserver(() => setScale(Math.max(0.5, (el.clientWidth - 64) / PAGE_SIZE.width)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Nouveau texte : on place le curseur dedans dès qu'il apparaît.
  useEffect(() => {
    if (!focusKey) return
    const el = panel.current?.querySelector<HTMLElement>(`[data-edit="${focusKey}"]`)
    if (el) {
      el.focus()
      setFocusKey(null)
    }
  }, [pages, focusKey])

  const changed = async (select?: { pageKey: string; id: string }) => {
    await load(select)
    onChanged()
  }

  // Chaque geste enregistre de quoi le défaire (⌘Z), dans l'ordre inverse.
  const remember = (fn: Undo) => {
    undo.current.push(fn)
    if (undo.current.length > 100) undo.current.shift()
  }

  useUndoHandler(() => {
    const last = undo.current.pop()
    if (!last) return false
    void last().then(() => changed())
    return true
  }, active)

  // Suppr / ⌫ retire l'objet inséré choisi ; les flèches le déplacent (Maj : de 5 mm) ; Échap le désélectionne.
  useEffect(() => {
    if (!active) return
    const onKey = (ev: KeyboardEvent) => {
      if (isEditing()) return
      if (ev.key === 'Escape') setSelected(null)
      if (!selected || document.querySelector('.sheet-backdrop')) return
      const e = selected.element
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && noteId(e) !== null) {
        ev.preventDefault()
        void remove(e)
      }
      const step = ev.shiftKey ? 5 : 1
      const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
      const move = moves[ev.key]
      if (move) {
        ev.preventDefault()
        void saveBox(selected.pageKey, e, { x: e.x + move[0], y: e.y + move[1], w: e.w, h: e.h })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, selected])

  // ⌘C / ⌘X / ⌘V (menu Édition) : copier l'objet choisi, le coller sur la page sous la souris. Une image copiée
  // ailleurs (Finder, capture d'écran, site web) se colle aussi sur la page.
  useEffect(() => {
    if (!active) return
    const onCopy = (ev: ClipboardEvent, cut: boolean) => {
      if (isEditing() || !selected || document.querySelector('.sheet-backdrop')) return
      const payload = copyOf(selected.pageKey, selected.element)
      if (!payload) return
      ev.preventDefault()
      ev.clipboardData?.setData(CLIP_TYPE, JSON.stringify(payload))
      if (selected.element.type === 'text') ev.clipboardData?.setData('text/plain', selected.element.runs.map((r) => r.text).join(''))
      if (cut && noteId(selected.element) !== null) void remove(selected.element)
    }
    const copy = (ev: ClipboardEvent) => onCopy(ev, false)
    const cut = (ev: ClipboardEvent) => onCopy(ev, true)
    const paste = (ev: ClipboardEvent) => {
      if (isEditing() || document.querySelector('.sheet-backdrop') || !ev.clipboardData) return
      const raw = ev.clipboardData.getData(CLIP_TYPE)
      const files = [...ev.clipboardData.files].filter((f) => f.type.startsWith('image/'))
      if (!raw && !files.length) return
      ev.preventDefault()
      const pageKey = targetPage(true)
      if (!pageKey) return
      if (raw) {
        try {
          void pasteObject(JSON.parse(raw) as Copied, pageKey)
        } catch {
          // presse-papiers illisible
        }
      } else void insertImages(files, pageKey)
    }
    document.addEventListener('copy', copy)
    document.addEventListener('cut', cut)
    document.addEventListener('paste', paste)
    return () => {
      document.removeEventListener('copy', copy)
      document.removeEventListener('cut', cut)
      document.removeEventListener('paste', paste)
    }
  }, [active, selected, pages, scale])

  const saveText = async (key: string, text: string) => {
    await api.editText(projectId, key, text)
    await changed()
  }

  // Position ou taille changée : un objet inséré garde sa place dans ses données, le reste devient un ajustement du book.
  const saveBox = async (pageKey: string, e: Element, box: Box) => {
    const note = noteId(e)
    if (note !== null) {
      const keepsHeight = e.type !== 'text'
      await api.moveNote(note, box.x, box.y, box.w, keepsHeight ? box.h : undefined)
      remember(() => api.moveNote(note, e.x, e.y, e.w, keepsHeight ? e.h : undefined))
    } else {
      await adjust(pageKey, e, { x: box.x, y: box.y, w: box.w, h: box.h }, false)
    }
    await changed()
  }

  // Trait ou flèche : une extrémité tirée (nouvelle place, longueur et angle) ou le point du milieu déplacé.
  const saveLine = async (e: LineElement, result: NonNullable<Live>) => {
    const note = noteId(e)
    if (note === null) return
    if (result.bend !== undefined) {
      const before = await api.styleNote(note, { path: result.path, bend: result.bend, shift: result.shift })
      remember(() => api.styleNote(note, before, true))
    } else {
      await api.moveNote(note, result.box.x, result.box.y, result.box.w, result.box.h)
      const before = await api.styleNote(note, { rotate: result.rotate ?? 0 })
      remember(async () => {
        await api.moveNote(note, e.x, e.y, e.w, e.h)
        await api.styleNote(note, before, true)
      })
    }
    await changed()
  }

  // Objet glissé sur la page du dessus ou du dessous : un objet inséré y passe ; une image du book y est copiée
  // (l'originale reste à sa place dans le book).
  const moveToPage = async (from: string, to: string, e: Element, box: Box) => {
    const note = noteId(e)
    if (note !== null) {
      const keepsHeight = e.type !== 'text'
      await api.moveNote(note, box.x, box.y, box.w, keepsHeight ? box.h : undefined, to)
      remember(() => api.moveNote(note, e.x, e.y, e.w, keepsHeight ? e.h : undefined, from))
      await changed({ pageKey: to, id: e.id! })
    } else if (e.type === 'image' && e.image.id) {
      const id = await api.addObject(projectId, to, 'image', { x: box.x, y: box.y, w: box.w, h: box.h, imageId: e.image.id })
      remember(() => api.deleteNote(id))
      await changed({ pageKey: to, id: `note:${id}` })
      notify('Image copiée sur cette page : l’originale reste à sa place dans le book.')
    } else {
      setLive(null)
    }
  }

  // Ajustement d'un élément du book (position, taille, mise en forme), annulable.
  const adjust = async (pageKey: string, e: Element, patch: BookAdjustment | null, reload = true) => {
    const before = await api.adjust(projectId, pageKey, e.id!, patch)
    remember(() => api.restoreAdjustment(projectId, pageKey, e.id!, before))
    if (reload) await changed()
  }

  // Mise en forme de l'élément choisi : un objet inséré la garde avec lui, un élément du book en ajustement.
  const applyStyle = async (patch: ObjectStyle) => {
    if (!selected) return
    const { pageKey, element: e } = selected
    const note = noteId(e)
    if (note === null) return adjust(pageKey, e, { style: patch })
    const before = await api.styleNote(note, patch)
    remember(() => api.styleNote(note, before, true))
    await changed()
  }

  const changeSize = (delta: number) => {
    if (!selected || selected.element.type !== 'text') return
    const size = Math.max(5, Math.min(120, selected.element.style.size + delta))
    if (noteId(selected.element) !== null) void applyStyle({ size })
    else void adjust(selected.pageKey, selected.element, { size })
  }

  const remove = async (e: Element) => {
    const note = noteId(e)
    if (note === null) return
    const row = await api.deleteNote(note)
    if (row) remember(() => api.restoreNote(row))
    setSelected(null)
    await changed()
  }

  // Ce qu'on copie : un objet inséré tel quel, une image ou un texte du book (collés comme objets insérés).
  const copyOf = (pageKey: string, e: Element): Copied | null => {
    const note = noteId(e)
    const at = { projectId, pageKey, x: e.x, y: e.y }
    const payload: Copied | null =
      note !== null
        ? { ...at, note }
        : e.type === 'image' && e.image.id
          ? { ...at, imageId: e.image.id, w: e.w, h: e.h }
          : e.type === 'text'
            ? { ...at, text: e.runs.map((r) => r.text).join(''), w: e.w }
            : null
    if (payload) {
      copied = payload
      setCanPaste(true)
    }
    return payload
  }

  const pasteObject = async (c: Copied, pageKey: string) => {
    // Collé sur la même page : un peu décalé, pour ne pas cacher l'original.
    const shift = c.pageKey === pageKey && c.projectId === projectId ? 8 : 0
    const [x, y] = [Math.min(c.x + shift, PAGE_SIZE.width - PAGE_MARGIN - 20), Math.min(c.y + shift, PAGE_SIZE.height - PAGE_MARGIN - 10)]
    const id =
      'note' in c
        ? await api.copyNote(projectId, c.note, pageKey, x, y)
        : 'imageId' in c
          ? await api.addObject(projectId, pageKey, 'image', { x, y, w: c.w, h: c.h, imageId: c.imageId })
          : await api.addObject(projectId, pageKey, 'text', { x, y, w: c.w, text: c.text })
    if (!id) {
      notify('L’objet copié n’existe plus.')
      return
    }
    remember(() => api.deleteNote(id))
    await changed({ pageKey, id: `note:${id}` })
  }

  // Retirer une page ne supprime rien : elle reste grisée dans l'aperçu et se remet d'un clic (ou ⌘Z).
  const setHidden = async (pageKey: string, hidden: boolean) => {
    setSelected(null)
    await api.setPageHidden(projectId, pageKey, hidden)
    remember(() => api.setPageHidden(projectId, pageKey, !hidden))
    await changed()
  }

  const pageNode = (key: string) => [...(panel.current?.querySelectorAll<HTMLElement>('[data-page]') ?? [])].find((n) => n.dataset.page === key) ?? null

  // Page sous ce point de l'écran (ou la plus proche), parmi celles qui sont dans le document.
  const pageAt = (clientY: number): string | null => {
    let best: { key: string; distance: number } | null = null
    for (const node of panel.current?.querySelectorAll<HTMLElement>('[data-page]') ?? []) {
      if (node.classList.contains('is-hidden')) continue
      const r = node.getBoundingClientRect()
      const distance = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0
      if (!best || distance < best.distance) best = { key: node.dataset.page!, distance }
    }
    return best?.key ?? null
  }

  // Page où insérer : celle de l'élément choisi (pour coller : celle sous la souris), sinon celle du milieu de l'aperçu.
  const targetPage = (forPaste = false): string | null => {
    if (forPaste && pointerPage.current && pageNode(pointerPage.current)) return pointerPage.current
    if (selected) return selected.pageKey
    const el = panel.current
    if (!el) return null
    return pageAt(el.getBoundingClientRect().top + el.clientHeight / 2)
  }

  const insert = async (kind: ObjectKind, at: { x?: number; y?: number; imageId?: number; ratio?: number; style?: ObjectStyle } = {}, pageKey = targetPage()) => {
    if (!pageKey) return
    const id = await api.addObject(projectId, pageKey, kind, at)
    remember(() => api.deleteNote(id))
    if (kind === 'text') setFocusKey(`note:${id}`)
    await changed({ pageKey, id: `note:${id}` })
  }

  const insertImages = async (files: Blob[], pageKey = targetPage(), at: { x?: number; y?: number } = {}) => {
    try {
      const uploaded = await uploadDrop({ files, url: null })
      for (const [i, image] of uploaded.entries()) {
        const bitmap = await createImageBitmap(files[i])
        await insert('image', { ...at, imageId: image.id, ratio: bitmap.width / Math.max(1, bitmap.height) }, pageKey)
      }
    } catch (err) {
      notify((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  // Déplacement (« move »), taille (poignée), extrémité d'un trait (« start », « end ») ou courbure (« bend ») à la
  // souris. L'aperçu défile tout seul près des bords ; lâché sur une autre page, l'objet y passe.
  const startDrag = (down: ReactMouseEvent, pageKey: string, e: Element, mode: DragMode) => {
    down.preventDefault()
    down.stopPropagation()
    setSelected({ pageKey, element: e })
    const origin = pageNode(pageKey)
    const scroller = panel.current
    if (!origin || !scroller) return
    const at = (ev: { clientX: number; clientY: number }): Pt => {
      const r = origin.getBoundingClientRect()
      return [(ev.clientX - r.left) / scale, (ev.clientY - r.top) / scale]
    }
    const p0 = at(down)
    const key = keyOf(pageKey, e)
    const ratio = e.h / Math.max(e.w, 0.1)
    const ends = e.type === 'line' ? lineEnds(e) : null
    const crossPage = mode === 'move' && (noteId(e) !== null || (e.type === 'image' && !!e.image.id))

    const result = (ev: { clientX: number; clientY: number; shiftKey: boolean }): NonNullable<Live> => {
      const p = at(ev)
      const [dx, dy] = [p[0] - p0[0], p[1] - p0[1]]
      if (mode === 'move') return { key, box: { x: e.x + dx, y: e.y + dy, w: e.w, h: e.h } }
      if (e.type === 'line' && ends && (mode === 'start' || mode === 'end')) {
        const fixed = mode === 'start' ? ends.end : ends.start
        let moving = p
        if (ev.shiftKey) {
          // Maj : angle par pas de 15°, comme dans PowerPoint.
          const len = Math.hypot(p[0] - fixed[0], p[1] - fixed[1])
          const angle = Math.round(Math.atan2(p[1] - fixed[1], p[0] - fixed[0]) / (Math.PI / 12)) * (Math.PI / 12)
          moving = [fixed[0] + Math.cos(angle) * len, fixed[1] + Math.sin(angle) * len]
        }
        const r = mode === 'start' ? lineFromEnds(moving, fixed, e.h) : lineFromEnds(fixed, moving, e.h)
        return { key, box: r.box, rotate: r.rotate }
      }
      if (e.type === 'line' && mode === 'bend') return { key, box: { x: e.x, y: e.y, w: e.w, h: e.h }, ...bendAt(e, p) }
      if (e.type === 'line') {
        // Trait du book : il s'allonge dans sa direction, son point de départ ne bouge pas.
        const angle = ((e.rotate ?? 0) * Math.PI) / 180
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
        const w = Math.max(5, e.w + dx * cos + dy * sin)
        const startX = e.x + e.w / 2 - (e.w / 2) * cos
        const startY = e.y + e.h / 2 - (e.w / 2) * sin
        return { key, box: { x: startX + (w / 2) * cos - w / 2, y: startY + (w / 2) * sin - e.h / 2, w, h: e.h } }
      }
      const w = Math.max(5, e.w + dx)
      // Une image garde ses proportions ; un texte ou une forme s'élargit ou s'allonge librement.
      return { key, box: { x: e.x, y: e.y, w, h: e.type === 'image' ? w * ratio : Math.max(3, e.h + dy) } }
    }

    let last = { clientX: down.clientX, clientY: down.clientY, shiftKey: down.shiftKey }
    const update = () => {
      setLive(result(last))
      if (crossPage) {
        const to = pageAt(last.clientY)
        setDragging({ from: pageKey, to: to && to !== pageKey ? to : null })
      }
    }
    // Défilement automatique près du haut ou du bas de l'aperçu.
    let frame = requestAnimationFrame(function tick() {
      const r = scroller.getBoundingClientRect()
      const edge = 48
      const speed = last.clientY < r.top + edge ? -(r.top + edge - last.clientY) : last.clientY > r.bottom - edge ? last.clientY - (r.bottom - edge) : 0
      if (speed) {
        scroller.scrollBy(0, Math.max(-24, Math.min(24, speed / 2)))
        update()
      }
      frame = requestAnimationFrame(tick)
    })
    setDragging({ from: pageKey, to: null })
    const move = (ev: MouseEvent) => {
      last = { clientX: ev.clientX, clientY: ev.clientY, shiftKey: ev.shiftKey }
      update()
    }
    const up = (ev: MouseEvent) => {
      cancelAnimationFrame(frame)
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setDragging(null)
      last = { clientX: ev.clientX, clientY: ev.clientY, shiftKey: ev.shiftKey }
      const r = result(last)
      const box = r.box
      const unchanged = Math.abs(box.x - e.x) + Math.abs(box.y - e.y) + Math.abs(box.w - e.w) + Math.abs(box.h - e.h) < 0.5 && r.bend === undefined
      if (unchanged) {
        setLive(null)
        return
      }
      setLive(r)
      const to = crossPage ? pageAt(ev.clientY) : null
      const target = to && to !== pageKey ? pageNode(to) : null
      if (to && target) {
        // Même place à l'écran, en coordonnées de la nouvelle page, puis bien dans la page.
        const [from, dest] = [origin.getBoundingClientRect(), target.getBoundingClientRect()]
        const moved = { ...box, x: box.x + (from.left - dest.left) / scale, y: box.y + (from.top - dest.top) / scale }
        void moveToPage(pageKey, to, e, fitOnPage(e, moved, e.type === 'line' ? e.rotate : undefined))
      } else if (e.type === 'line' && (mode === 'start' || mode === 'end' || mode === 'bend')) {
        void saveLine(e, r)
      } else {
        void saveBox(pageKey, e, box)
      }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const addNote = async (page: Page, e: ReactMouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-edit], [data-el], .pv-frame, .pv-handle')) return
    const box = e.currentTarget.getBoundingClientRect()
    const id = await api.addNote(projectId, page.key, (e.clientX - box.left) / scale, (e.clientY - box.top) / scale)
    remember(() => api.deleteNote(id))
    setFocusKey(`note:${id}`)
    await load({ pageKey: page.key, id: `note:${id}` })
  }

  const handle = 10 / scale // poignées de 10 px quelle que soit la taille de l'aperçu
  const sel = selected?.element ?? null

  return (
    <div className="book-preview" ref={panel}>
      <Ribbon
        selected={sel}
        onInsert={(kind, style) => (kind === 'image' ? imageInput.current?.click() : void insert(kind, style ? { style } : {}))}
        onStyle={(patch) => void applyStyle(patch)}
        onSize={changeSize}
        onReset={selected && sel?.adjusted && noteId(sel) === null ? () => void adjust(selected.pageKey, sel, null) : null}
        onDelete={sel && noteId(sel) !== null ? () => void remove(sel) : null}
        onCopy={selected && sel && (noteId(sel) !== null || sel.type === 'image' || sel.type === 'text') ? () => void copyOf(selected.pageKey, sel) : null}
        onPaste={canPaste ? () => copied && void pasteObject(copied, targetPage() ?? '') : null}
      />
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          if (files.length) void insertImages(files)
        }}
      />
      {pages.map((page) => {
        if (page.hidden) {
          return (
            <div key={page.key} data-page={page.key} className="preview-page is-hidden" style={{ width: PAGE_SIZE.width * scale, height: PAGE_SIZE.height * scale }}>
              <div className="preview-sheet" style={{ transform: `scale(${scale / CSS_PX_PER_MM})` }}>
                {page.elements.map((el, i) => (
                  <PreviewElement key={el.id ?? i} element={el} readOnly onSave={() => undefined} />
                ))}
              </div>
              <div className="pv-hidden-banner">
                <span>Page retirée : elle ne sera pas dans le document.</span>
                <button type="button" className="button" onClick={() => void setHidden(page.key, false)}>
                  Remettre la page
                </button>
              </div>
            </div>
          )
        }
        const pageSel = selected?.pageKey === page.key ? selected.element : null
        const liveSel = pageSel && live?.key === keyOf(page.key, pageSel) ? live : null
        const selBox = pageSel && (liveSel ? liveSel.box : pageSel)
        const selLine: LineElement | null = pageSel?.type === 'line' && noteId(pageSel) !== null ? (liveLine(pageSel, liveSel) as LineElement) : null
        const hasAdjustments = page.elements.some((e) => e.adjusted)
        const lineTurn = pageSel?.type === 'line' && pageSel.rotate ? `rotate(${pageSel.rotate}deg)` : undefined
        const pageClass = `preview-page${dragging?.from === page.key ? ' is-dragging' : ''}${dragging?.to === page.key ? ' is-drop-target' : ''}`
        return (
          <div
            key={page.key}
            data-page={page.key}
            className={pageClass}
            style={{ width: PAGE_SIZE.width * scale, height: PAGE_SIZE.height * scale }}
            onMouseEnter={() => (pointerPage.current = page.key)}
            onMouseDown={(e) => !(e.target as HTMLElement).closest('[data-el], .pv-frame, .pv-handle') && setSelected(null)}
            onDoubleClick={(e) => void addNote(page, e)}
            onDragOver={(e) => {
              if (!hasImages(e.dataTransfer)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
            }}
            onDrop={(e) => {
              const drop = readDrop(e.dataTransfer)
              if (!drop.files.length && !drop.url) return
              e.preventDefault()
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              const at = { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }
              if (drop.files.length) void insertImages(drop.files, page.key, at)
              else
                void uploadDrop(drop)
                  .then(async ([image]) => {
                    if (!image) return
                    const img = new Image()
                    img.src = image.url
                    await img.decode().catch(() => undefined)
                    await insert('image', { ...at, imageId: image.id, ratio: img.naturalWidth / Math.max(1, img.naturalHeight) }, page.key)
                  })
                  .catch((err: Error) => notify(err.message))
            }}
          >
            <div className="preview-sheet" style={{ transform: `scale(${scale / CSS_PX_PER_MM})` }}>
              {page.elements.map((el, i) => {
                const key = el.id ? keyOf(page.key, el) : null
                const l = key && live?.key === key ? live : null
                const shown: Element = liveLine(el, l)
                return (
                  <PreviewElement
                    key={el.type === 'text' && el.edit ? el.edit : (el.id ?? i)}
                    element={shown}
                    onSave={saveText}
                    onGrab={el.id ? (down) => startDrag(down, page.key, el, 'move') : undefined}
                    onFocus={el.id ? () => setSelected({ pageKey: page.key, element: el }) : undefined}
                  />
                )
              })}
              {selLine && pageSel && (
                // Trait ou flèche, comme dans Canva : une poignée à chaque bout (dans tous les sens ; Maj : par 15°),
                // et le point du milieu, à tirer où l'on veut pour courber le trait (ou creuser la vague).
                <>
                  {(['start', 'end'] as const).map((which) => {
                    const p = lineEnds(selLine)[which]
                    return (
                      <span
                        key={which}
                        className="pv-handle pv-end"
                        title={which === 'start' ? 'Faire glisser le début' : 'Faire glisser le bout'}
                        style={{ left: mm(p[0] - handle / 2), top: mm(p[1] - handle / 2), width: mm(handle), height: mm(handle) }}
                        onMouseDown={(down) => startDrag(down, page.key, pageSel, which)}
                      />
                    )
                  })}
                  <span
                    className="pv-handle pv-bend"
                    title={selLine.path === 'wave' ? 'Faire glisser pour creuser la vague' : 'Faire glisser pour courber'}
                    style={(() => {
                      const p = bendHandle(selLine)
                      return { left: mm(p[0] - handle / 2), top: mm(p[1] - handle / 2), width: mm(handle), height: mm(handle) }
                    })()}
                    onMouseDown={(down) => startDrag(down, page.key, pageSel, 'bend')}
                  />
                </>
              )}
              {pageSel && selBox && !selLine && (
                <div
                  className="pv-frame"
                  style={{
                    left: mm(selBox.x),
                    top: mm(selBox.y),
                    width: mm(selBox.w),
                    height: mm(selBox.h),
                    borderWidth: 1.5 / scale + 'mm',
                    transform: lineTurn
                  }}
                >
                  {pageSel.type === 'text' && (
                    <button
                      type="button"
                      className="pv-grab"
                      title="Faire glisser pour déplacer"
                      style={{ width: mm(handle * 1.8), height: mm(handle * 1.8), left: mm(-handle * 2.2), top: mm(-handle * 0.4) }}
                      onMouseDown={(down) => startDrag(down, page.key, pageSel, 'move')}
                    >
                      <Icon name="move" size={11} />
                    </button>
                  )}
                  <span
                    className="pv-resize"
                    title="Faire glisser pour changer la taille"
                    style={
                      pageSel.type === 'line'
                        ? { width: mm(handle), height: mm(handle), right: mm(-handle / 2), top: `calc(50% - ${mm(handle / 2)})`, cursor: 'ew-resize' }
                        : { width: mm(handle), height: mm(handle), right: mm(-handle / 2), bottom: mm(-handle / 2) }
                    }
                    onMouseDown={(down) => startDrag(down, page.key, pageSel, 'resize')}
                  />
                </div>
              )}
            </div>
            {dragging?.to === page.key && (
              // Du côté d'où l'on arrive : en bas de la page du dessus, en haut de celle du dessous.
              <div className={`pv-drop-hint${pages.findIndex((p) => p.key === page.key) < pages.findIndex((p) => p.key === dragging.from) ? ' is-bottom' : ''}`}>
                Lâcher pour mettre sur cette page
              </div>
            )}
            <button
              type="button"
              className="pv-remove-page"
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={() => void setHidden(page.key, true)}
            >
              <Icon name="trash" size={12} />
              Retirer la page
            </button>
            {hasAdjustments && (
              <button
                type="button"
                className="pv-reset-page"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={async () => {
                  const ok = await window.mdeko.confirm(
                    'Remettre toute la page en place ?',
                    'Les images et les textes déplacés, agrandis ou mis en forme sur cette page reprennent leur place et leur aspect d’origine. Les textes écrits et les objets ajoutés sont conservés.',
                    'Remettre en place'
                  )
                  if (!ok) return
                  await api.resetPage(projectId, page.key)
                  setSelected(null)
                  await changed()
                }}
              >
                Remettre la page en place
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

// --- Barre d'outils façon PowerPoint ------------------------------------------------------------------

// Galerie « Formes » : traits et flèches, puis formes pleines (comme le menu Formes de PowerPoint, en plus court).
const LINE_CHOICES: { label: string; kind: ObjectKind; style?: ObjectStyle; icon: ReactNode }[] = [
  { label: 'Ligne', kind: 'line', icon: <line x1="3" y1="15" x2="15" y2="3" /> },
  {
    label: 'Flèche',
    kind: 'arrow',
    icon: (
      <>
        <line x1="3" y1="15" x2="13" y2="5" />
        <polygon points="15.5,2.5 10,4 14,8" fill="currentColor" stroke="none" />
      </>
    )
  },
  {
    label: 'Double flèche',
    kind: 'arrow',
    style: { startArrow: true },
    icon: (
      <>
        <line x1="5" y1="13" x2="13" y2="5" />
        <polygon points="15.5,2.5 10,4 14,8" fill="currentColor" stroke="none" />
        <polygon points="2.5,15.5 8,14 4,10" fill="currentColor" stroke="none" />
      </>
    )
  },
  {
    label: 'Flèche courbe',
    kind: 'arrow',
    style: { path: 'curve', bend: DEFAULT_BEND.curve },
    icon: (
      <>
        <path d="M2.5 13.5Q9 1.5 13.5 11" fill="none" />
        <polygon points="15,14.5 11,11.5 15.5,9.5" fill="currentColor" stroke="none" />
      </>
    )
  },
  {
    label: 'Flèche en vague',
    kind: 'arrow',
    style: { path: 'wave', bend: DEFAULT_BEND.wave },
    icon: (
      <>
        <path d="M1.5 9c1.5-4 3-4 4 0s2.5 4 4 0 2.5-4 3.5-1" fill="none" />
        <polygon points="16.5,9 12,6 12.5,11.5" fill="currentColor" stroke="none" />
      </>
    )
  }
]

const SHAPE_CHOICES: { label: string; kind: ObjectKind; shape?: ShapeName }[] = [
  { label: 'Rectangle', kind: 'rect' },
  { label: 'Rectangle arrondi', kind: 'roundRect', shape: 'roundRect' },
  { label: 'Rond', kind: 'ellipse' },
  { label: 'Triangle', kind: 'triangle', shape: 'triangle' },
  { label: 'Losange', kind: 'diamond', shape: 'diamond' },
  { label: 'Étoile', kind: 'star', shape: 'star' },
  { label: 'Cœur', kind: 'heart', shape: 'heart' },
  { label: 'Bulle', kind: 'callout', shape: 'callout' },
  { label: 'Flèche pleine', kind: 'blockArrow', shape: 'blockArrow' }
]

function ShapeIcon({ choice }: { choice: (typeof SHAPE_CHOICES)[number] }) {
  if (choice.kind === 'rect') return <rect x="2.5" y="4.5" width="13" height="9" />
  if (choice.kind === 'ellipse') return <circle cx="9" cy="9" r="6" />
  const [w, h] = choice.shape === 'callout' ? [13, 9] : choice.shape === 'blockArrow' ? [14, 8] : [12, 12]
  return <path d={shapePath(choice.shape!, w, h)} transform={`translate(${(18 - w) / 2} ${choice.shape === 'callout' ? 3 : (18 - h) / 2})`} />
}

interface RibbonProps {
  selected: Element | null
  onInsert(kind: ObjectKind, style?: ObjectStyle): void
  onStyle(patch: ObjectStyle): void
  onSize(delta: number): void
  onReset: (() => void) | null
  onDelete: (() => void) | null
  onCopy: (() => void) | null
  onPaste: (() => void) | null
}

const PATHS: { path: LinePath; label: string; icon: ReactNode }[] = [
  { path: 'straight', label: 'Trait droit', icon: <line x1="3" y1="13" x2="15" y2="5" /> },
  { path: 'curve', label: 'Trait courbe', icon: <path d="M3 14Q9 0 15 12" fill="none" /> },
  { path: 'wave', label: 'Trait en vague', icon: <path d="M2 9c1.6-4 3.2-4 4.4 0s2.8 4 4.4 0 2.8-4 4.4 0" fill="none" /> }
]

function Ribbon({ selected: e, onInsert, onStyle, onSize, onReset, onDelete, onCopy, onPaste }: RibbonProps) {
  const text = e?.type === 'text' ? e : null
  const shape = isShape(e) ? e : null
  const lineEl = e?.type === 'line' ? e : null
  const weight = text ? Math.min(...[text.style.weight ?? 200, ...text.runs.map((r) => r.weight ?? text.style.weight ?? 200)]) : 200
  const bold = weight >= 500
  const italic = !!text?.style.italic
  const underline = !!text?.style.underline
  const align = text?.style.align ?? 'left'
  const fill = shape && shape.type !== 'line' ? (shape.fill ?? '') : ''
  const line = shape ? (shape.line ?? '') : ''
  const lineWidth = shape ? (shape.lineWidth ?? (shape.type === 'line' ? 1.5 : 1)) : 1
  const path = lineEl?.path ?? 'straight'
  const dash = lineEl?.dash ?? 'solid'
  const nextDash = { solid: 'dash', dash: 'dot', dot: 'solid' } as const

  // Les boutons ne prennent pas le focus : le texte en cours de frappe reste sélectionné.
  return (
    <div className="pv-ribbon" onMouseDown={(ev) => !(ev.target as HTMLElement).closest('input') && ev.preventDefault()}>
      <RibbonGroup label="Insérer">
        <ToolButton label="Texte" onClick={() => onInsert('text')}>
          <span className="pv-tool-letter">T</span>
        </ToolButton>
        <ToolButton label="Image…" onClick={() => onInsert('image')}>
          <Icon name="photo" size={15} />
        </ToolButton>
        <ToolButton label="Rectangle" onClick={() => onInsert('rect')}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <rect x="2.5" y="4.5" width="13" height="9" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </ToolButton>
        <ToolButton label="Rond" onClick={() => onInsert('ellipse')}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </ToolButton>
        <ToolButton label="Ligne" onClick={() => onInsert('line')}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <line x1="2" y1="15" x2="16" y2="3" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </ToolButton>
        <ToolButton label="Flèche" onClick={() => onInsert('arrow')}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <line x1="2" y1="15" x2="13.5" y2="5.5" stroke="currentColor" strokeWidth="1.4" />
            <polygon points="16,3 10.5,4.6 13.4,8.1" fill="currentColor" />
          </svg>
        </ToolButton>
        <ShapeMenu onInsert={onInsert} />
      </RibbonGroup>

      <RibbonGroup label="Texte" disabled={!text}>
        <ToolButton label="Plus petit" compact onClick={() => onSize(-1)}>
          <span className="pv-tool-letter small">A−</span>
        </ToolButton>
        <ToolButton label="Plus grand" compact onClick={() => onSize(1)}>
          <span className="pv-tool-letter">A+</span>
        </ToolButton>
        <ToolButton label="Gras" compact pressed={bold} onClick={() => onStyle({ bold: !bold })}>
          <b className="pv-tool-letter">G</b>
        </ToolButton>
        <ToolButton label="Italique" compact pressed={italic} onClick={() => onStyle({ italic: !italic })}>
          <i className="pv-tool-letter">I</i>
        </ToolButton>
        <ToolButton label="Souligné" compact pressed={underline} onClick={() => onStyle({ underline: !underline })}>
          <u className="pv-tool-letter">S</u>
        </ToolButton>
        <ColorButton label="Couleur" value={text?.style.color ?? '#1F1F1F'} onPick={(color) => onStyle({ color })}>
          <span className="pv-tool-letter">A</span>
        </ColorButton>
        {(['left', 'center', 'right'] as const).map((a) => (
          <ToolButton key={a} label={{ left: 'À gauche', center: 'Centré', right: 'À droite' }[a]} compact pressed={align === a} onClick={() => onStyle({ align: a })}>
            <AlignIcon align={a} />
          </ToolButton>
        ))}
      </RibbonGroup>

      <RibbonGroup label="Forme" disabled={!shape}>
        {shape?.type !== 'line' && (
          <ColorButton label="Fond" value={fill} allowNone onPick={(color) => onStyle({ fill: color })}>
            <svg viewBox="0 0 18 18" width="17" height="17">
              <rect x="3" y="3" width="12" height="12" rx="2" fill="currentColor" opacity="0.35" stroke="currentColor" />
            </svg>
          </ColorButton>
        )}
        <ColorButton label="Trait" value={line} onPick={(color) => onStyle({ line: color })}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <rect x="3" y="3" width="12" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </ColorButton>
        <ToolButton label="Trait plus fin" compact onClick={() => onStyle({ lineWidth: Math.max(0.25, lineWidth - 0.5) })}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <line x1="3" y1="9" x2="15" y2="9" stroke="currentColor" strokeWidth="0.8" />
          </svg>
        </ToolButton>
        <ToolButton label="Trait plus épais" compact onClick={() => onStyle({ lineWidth: Math.min(20, lineWidth + 0.5) })}>
          <svg viewBox="0 0 18 18" width="17" height="17">
            <line x1="3" y1="9" x2="15" y2="9" stroke="currentColor" strokeWidth="3" />
          </svg>
        </ToolButton>
        {lineEl && (
          <>
            <ToolButton
              label={{ solid: 'Trait plein (cliquer pour des tirets)', dash: 'Tirets (cliquer pour des points)', dot: 'Pointillés (cliquer pour un trait plein)' }[dash]}
              compact
              pressed={dash !== 'solid'}
              onClick={() => onStyle({ dash: nextDash[dash] })}
            >
              <svg viewBox="0 0 18 18" width="17" height="17">
                <line x1="2" y1="9" x2="16" y2="9" stroke="currentColor" strokeWidth="1.8" strokeDasharray={dash === 'solid' ? '3 2' : dash === 'dash' ? '0.1 2.6' : undefined} strokeLinecap={dash === 'dash' ? 'round' : 'butt'} />
              </svg>
            </ToolButton>
            {PATHS.map((p) => (
              <ToolButton key={p.path} label={p.label} compact pressed={path === p.path} onClick={() => onStyle({ path: p.path, bend: DEFAULT_BEND[p.path], shift: 0 })}>
                <svg viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5">
                  {p.icon}
                </svg>
              </ToolButton>
            ))}
            <ToolButton label="Pointe au début" compact pressed={!!lineEl.arrowStart} onClick={() => onStyle({ startArrow: !lineEl.arrowStart })}>
              <svg viewBox="0 0 18 18" width="17" height="17">
                <line x1="6" y1="9" x2="16" y2="9" stroke="currentColor" strokeWidth="1.5" />
                <polygon points="2,9 7,5.5 7,12.5" fill="currentColor" />
              </svg>
            </ToolButton>
            <ToolButton label="Pointe au bout" compact pressed={!!lineEl.arrow} onClick={() => onStyle({ endArrow: !lineEl.arrow })}>
              <svg viewBox="0 0 18 18" width="17" height="17">
                <line x1="2" y1="9" x2="12" y2="9" stroke="currentColor" strokeWidth="1.5" />
                <polygon points="16,9 11,5.5 11,12.5" fill="currentColor" />
              </svg>
            </ToolButton>
            <ToolButton label="Tourner à gauche" compact onClick={() => onStyle({ rotate: (lineEl.rotate ?? 0) - 15 })}>
              <span className="pv-tool-letter">↺</span>
            </ToolButton>
            <ToolButton label="Tourner à droite" compact onClick={() => onStyle({ rotate: (lineEl.rotate ?? 0) + 15 })}>
              <span className="pv-tool-letter">↻</span>
            </ToolButton>
          </>
        )}
      </RibbonGroup>

      <RibbonGroup label="Élément" disabled={!onReset && !onDelete && !onCopy && !onPaste}>
        {onReset && (
          <ToolButton label="Remettre à sa place" onClick={onReset}>
            <Icon name="undo" size={15} />
          </ToolButton>
        )}
        <ToolButton label="Copier" onClick={() => onCopy?.()} disabled={!onCopy}>
          <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <rect x="6" y="6" width="9" height="10" rx="1.5" />
            <path d="M12 6V3.5A1.5 1.5 0 0 0 10.5 2h-6A1.5 1.5 0 0 0 3 3.5v8A1.5 1.5 0 0 0 4.5 13H6" />
          </svg>
        </ToolButton>
        <ToolButton label="Coller" onClick={() => onPaste?.()} disabled={!onPaste}>
          <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <rect x="3.5" y="3.5" width="11" height="13" rx="1.5" />
            <rect x="6.5" y="1.8" width="5" height="3.2" rx="1" fill="#fff" />
          </svg>
        </ToolButton>
        <ToolButton label="Supprimer" onClick={() => onDelete?.()} disabled={!onDelete}>
          <Icon name="trash" size={15} />
        </ToolButton>
      </RibbonGroup>
    </div>
  )
}

// Bouton « Formes » : la galerie complète, comme le menu Formes de PowerPoint.
function ShapeMenu({ onInsert }: { onInsert(kind: ObjectKind, style?: ObjectStyle): void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (ev: MouseEvent) => !ref.current?.contains(ev.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  const pick = (kind: ObjectKind, style?: ObjectStyle) => {
    setOpen(false)
    onInsert(kind, style)
  }

  return (
    <div className="pv-color pv-shapes" ref={ref}>
      <button type="button" className="pv-tool" title="Formes" aria-label="Formes" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.3">
          <circle cx="6" cy="6.5" r="3.8" />
          <rect x="8.5" y="8.5" width="7" height="7" />
        </svg>
        <span className="pv-tool-label">
          Formes <Icon name="chevronDown" size={8} />
        </span>
      </button>
      {open && (
        <div className="pv-color-menu pv-shape-menu">
          <span className="pv-color-title">Traits et flèches</span>
          <div className="pv-shape-grid">
            {LINE_CHOICES.map((c) => (
              <button key={c.label} type="button" className="pv-shape-choice" title={c.label} onClick={() => pick(c.kind, c.style)}>
                <svg viewBox="0 0 18 18" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.4">
                  {c.icon}
                </svg>
                <span>{c.label}</span>
              </button>
            ))}
          </div>
          <span className="pv-color-title">Formes</span>
          <div className="pv-shape-grid">
            {SHAPE_CHOICES.map((c) => (
              <button key={c.label} type="button" className="pv-shape-choice" title={c.label} onClick={() => pick(c.kind)}>
                <svg viewBox="0 0 18 18" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
                  <ShapeIcon choice={c} />
                </svg>
                <span>{c.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function RibbonGroup({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
  return (
    <div className={`pv-group${disabled ? ' is-disabled' : ''}`}>
      <div className="pv-group-tools">{children}</div>
      <span className="pv-group-label">{label}</span>
    </div>
  )
}

function ToolButton({
  label,
  compact,
  pressed,
  disabled,
  onClick,
  children
}: {
  label: string
  compact?: boolean
  pressed?: boolean
  disabled?: boolean
  onClick(): void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className={`pv-tool${compact ? ' is-compact' : ''}${pressed ? ' is-pressed' : ''}`}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      {!compact && <span className="pv-tool-label">{label}</span>}
    </button>
  )
}

// Choix d'une couleur : celles de la charte, « Sans » pour un fond transparent, ou n'importe laquelle (sélecteur du Mac).
function ColorButton({
  label,
  value,
  allowNone,
  onPick,
  children
}: {
  label: string
  value: string
  allowNone?: boolean
  onPick(color: string): void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (ev: MouseEvent) => !ref.current?.contains(ev.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  const pick = (color: string) => {
    onPick(color)
    setOpen(false)
  }

  return (
    <div className="pv-color" ref={ref}>
      <button type="button" className="pv-tool is-compact" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="pv-color-icon">
          {children}
          <span className="pv-color-bar" style={{ background: value || 'transparent', borderColor: value ? 'transparent' : undefined }} />
        </span>
        <Icon name="chevronDown" size={9} />
      </button>
      {open && (
        <div className="pv-color-menu">
          <span className="pv-color-title">{label}</span>
          <div className="pv-swatches">
            {PALETTE.map((c) => (
              <button
                key={c.hex}
                type="button"
                className={`pv-swatch${value.toUpperCase() === c.hex ? ' is-active' : ''}`}
                style={{ background: c.hex }}
                aria-label={c.name}
                title={c.name}
                onClick={() => pick(c.hex)}
              />
            ))}
          </div>
          {allowNone && (
            <button type="button" className={`button pv-color-none${value === '' ? ' is-active' : ''}`} onClick={() => pick('')}>
              Sans fond
            </button>
          )}
          <label className="button pv-color-other">
            Autre couleur…
            <input type="color" value={value || '#1F1F1F'} onChange={(ev) => onPick(ev.target.value.toUpperCase())} />
          </label>
        </div>
      )}
    </div>
  )
}

function AlignIcon({ align }: { align: 'left' | 'center' | 'right' }) {
  const lines = [14, 9, 12, 7]
  return (
    <svg viewBox="0 0 18 18" width="16" height="16">
      {lines.map((w, i) => {
        const x = align === 'left' ? 2 : align === 'right' ? 16 - w : 9 - w / 2
        return <line key={i} x1={x} x2={x + w} y1={3.5 + i * 3.7} y2={3.5 + i * 3.7} stroke="currentColor" strokeWidth="1.4" />
      })}
    </svg>
  )
}

// Page en lecture seule (diaporama) : même rendu, sans rien de modifiable ; les liens s'ouvrent dans le navigateur.
export function BookPage({ page, scale }: { page: Page; scale: number }) {
  return (
    <div className="preview-page slide-page" style={{ width: PAGE_SIZE.width * scale, height: PAGE_SIZE.height * scale }}>
      <div className="preview-sheet" style={{ transform: `scale(${scale / CSS_PX_PER_MM})` }}>
        {page.elements.map((el, i) => (
          <PreviewElement key={el.id ?? i} element={el} readOnly onSave={() => undefined} />
        ))}
      </div>
    </div>
  )
}

const mm = (v: number) => `${v.toFixed(2)}mm`
const box = (e: Box): CSSProperties => ({ left: mm(e.x), top: mm(e.y), width: mm(e.w), height: mm(e.h) })
const strokeMm = (pt: number | undefined) => (pt ? pt * 0.3528 : 0.25)

interface ElementProps {
  element: Element
  onSave(key: string, text: string): void
  onGrab?(down: ReactMouseEvent): void // élément déplaçable
  onFocus?(): void
  readOnly?: boolean
}

// Même rendu que html.ts (qui sert au PDF), pour que l'aperçu soit fidèle.
function PreviewElement({ element: e, onSave, onGrab, onFocus, readOnly }: ElementProps) {
  const grab = onGrab ? { 'data-el': '', onMouseDown: onGrab } : {}
  const movable = onGrab ? ' pv-movable' : ''
  if (e.type === 'image') return <img className={`pv${movable}`} src={e.image.url} alt="" style={box(e)} draggable={false} {...grab} />
  if (e.type === 'rect' || e.type === 'ellipse') {
    return (
      <div
        className={`pv${movable}`}
        style={{
          ...box(e),
          background: e.fill,
          border: e.line ? `${strokeMm(e.lineWidth).toFixed(2)}mm solid ${e.line}` : undefined,
          borderRadius: e.type === 'ellipse' ? '50%' : undefined
        }}
        {...grab}
      />
    )
  }
  if (e.type === 'shape') {
    return (
      <svg className={`pv${movable}`} viewBox={`0 0 ${e.w.toFixed(2)} ${e.h.toFixed(2)}`} style={{ ...box(e), overflow: 'visible' }} {...grab}>
        <path
          d={shapePath(e.shape, e.w, e.h)}
          fill={e.fill ?? 'none'}
          stroke={e.line}
          strokeWidth={e.line ? strokeMm(e.lineWidth) : undefined}
          strokeLinejoin="round"
          pointerEvents="all"
        />
      </svg>
    )
  }
  if (e.type === 'line') {
    const g = lineDrawing(e)
    const color = e.line ?? '#1F1F1F'
    return (
      <svg
        className={`pv${movable}`}
        viewBox={`0 0 ${e.w.toFixed(2)} ${e.h.toFixed(2)}`}
        style={{ ...box(e), overflow: 'visible', pointerEvents: 'none', transform: e.rotate ? `rotate(${e.rotate}deg)` : undefined }}
        {...grab}
      >
        <path d={g.path} fill="none" stroke={color} strokeWidth={g.width} strokeLinecap={g.cap} strokeLinejoin="round" strokeDasharray={g.dash ?? undefined} />
        {g.heads.map((points, i) => (
          <polygon key={i} points={points} fill={color} />
        ))}
        {/* Zone large et invisible le long du trait : on l'attrape facilement, même fin ou courbé. */}
        {onGrab && <path d={g.path} fill="none" stroke="transparent" strokeWidth={Math.max(3, g.width + 2)} pointerEvents="stroke" style={{ cursor: 'move' }} />}
      </svg>
    )
  }


  const s = e.style
  const style: CSSProperties = {
    ...box(e),
    fontSize: `${s.size}pt`,
    fontWeight: s.weight ?? 200,
    fontStyle: s.italic ? 'italic' : undefined,
    textDecoration: s.underline ? 'underline' : undefined,
    color: s.color,
    textAlign: s.align,
    justifyContent: { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[s.valign ?? 'top'],
    lineHeight: s.lineHeight ?? 1.3,
    letterSpacing: s.letterSpacing ? `${s.letterSpacing}pt` : undefined,
    transform: e.rotate ? `rotate(-${360 - e.rotate}deg)` : undefined
  }
  const content = e.runs.map((r, i) => (
    <span
      key={i}
      style={{
        color: r.color,
        fontWeight: r.weight,
        fontStyle: r.italic === undefined ? undefined : r.italic ? 'italic' : 'normal',
        textDecoration: r.underline === undefined ? undefined : r.underline ? 'underline' : 'none'
      }}
    >
      {r.text}
    </span>
  ))
  if (!e.edit || readOnly) {
    // Texte fixe (logo, lien) : on le déplace en le faisant glisser. En diaporama, un clic sur le lien ouvre le produit.
    const link = e.link
    const open = readOnly && link ? { onClick: (ev: ReactMouseEvent) => (ev.stopPropagation(), void window.mdeko.openExternal(link)) } : {}
    return (
      <div className={`pv pv-text${movable}`} style={style} {...grab}>
        <div className={link ? 'pv-link' : undefined} {...open}>
          {content}
        </div>
      </div>
    )
  }
  return <EditableText element={e} style={style} onSave={onSave} onFocus={onFocus} />
}

// Texte modifiable : son contenu est géré par le navigateur pendant la frappe, et remis à jour ensuite.
function EditableText({ element: e, style, onSave, onFocus }: Omit<ElementProps, 'element' | 'onGrab'> & { element: TextElement; style: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null)
  const key = e.edit!
  const value = e.runs.map((r) => r.text).join('')
  const note = noteId(e)

  useEffect(() => {
    if (ref.current && document.activeElement !== ref.current) ref.current.innerText = value
  }, [value])

  return (
    <div
      className={`pv pv-text pv-editable${note !== null ? ' pv-note' : ''}`}
      style={{ ...style, ...(note !== null ? { height: 'auto', minHeight: mm(e.h) } : {}) }}
    >
      <div
        ref={ref}
        data-edit={key}
        data-placeholder={e.placeholder ?? ''}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck
        onFocus={onFocus}
        onKeyDown={(ev) => {
          if (ev.key === 'Escape') {
            ev.currentTarget.innerText = value
            ev.currentTarget.blur()
          } else if (ev.key === 'Enter' && SINGLE_LINE.test(key)) {
            ev.preventDefault()
            ev.currentTarget.blur()
          }
        }}
        onBlur={(ev) => {
          const text = ev.currentTarget.innerText
          if (text !== value) onSave(key, text)
        }}
      />
    </div>
  )
}
