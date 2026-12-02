import PptxGenJS from 'pptxgenjs'
import { COLORS, FONT_FACES, PAGE } from './charte'
import { lineCurves, lineSpread, type Element, type Page, type ShapeName } from '@shared/book'
import { exported } from './html'

const MM_PER_INCH = 25.4
const inch = (mm: number) => mm / MM_PER_INCH
const hex = (color: string | undefined) => (color ?? COLORS.text).replace('#', '')

function position(e: { x: number; y: number; w: number; h: number }) {
  return { x: inch(e.x), y: inch(e.y), w: inch(e.w), h: inch(e.h) }
}

// Formes de PowerPoint correspondantes (dessin natif, modifiable).
const SHAPES: Record<ShapeName, PptxGenJS.SHAPE_NAME> = {
  roundRect: 'roundRect',
  triangle: 'triangle',
  diamond: 'diamond',
  star: 'star5',
  heart: 'heart',
  callout: 'wedgeRoundRectCallout',
  blockArrow: 'rightArrow'
}

const DASHES = { solid: undefined, dash: 'dash', dot: 'sysDot' } as const

function addElement(pptx: PptxGenJS, slide: PptxGenJS.Slide, e: Element): void {
  switch (e.type) {
    case 'image':
      slide.addImage({ path: e.image.path, ...position(e) })
      return
    case 'rect':
    case 'ellipse':
      slide.addShape(e.type === 'rect' ? pptx.ShapeType.rect : pptx.ShapeType.ellipse, {
        ...position(e),
        fill: e.fill ? { color: hex(e.fill) } : { type: 'none' },
        line: e.line ? { color: hex(e.line), width: e.lineWidth ?? 0.7 } : { type: 'none' }
      })
      return
    case 'shape':
      slide.addShape(SHAPES[e.shape], {
        ...position(e),
        fill: e.fill ? { color: hex(e.fill) } : { type: 'none' },
        line: e.line ? { color: hex(e.line), width: e.lineWidth ?? 0.7 } : { type: 'none' },
        ...(e.shape === 'roundRect' ? { rectRadius: inch(Math.min(e.w, e.h) * 0.1667) } : {})
      })
      return
    case 'line': {
      const line = {
        color: hex(e.line),
        width: e.lineWidth ?? 1.5,
        ...(e.arrow ? { endArrowType: 'triangle' as const } : {}),
        ...(e.arrowStart ? { beginArrowType: 'triangle' as const } : {}),
        ...(e.dash && DASHES[e.dash] ? { dashType: DASHES[e.dash] } : {})
      }
      if (!e.path || e.path === 'straight') {
        // Trait horizontal au milieu de la boîte ; PowerPoint le tourne autour de son centre, comme le PDF.
        slide.addShape(pptx.ShapeType.line, { x: inch(e.x), y: inch(e.y + e.h / 2), w: inch(e.w), h: 0, line, ...(e.rotate ? { rotate: e.rotate } : {}) })
        return
      }
      // Courbe ou vague : forme libre faite des mêmes courbes de Bézier que le PDF, dans une boîte centrée sur le
      // trait (PowerPoint la tourne autour du même centre) ; les pointes sont celles de PowerPoint.
      const pad = lineSpread(e) + 1
      const top = e.h / 2 - pad
      const pt = (p: [number, number]) => ({ x: inch(p[0]), y: inch(p[1] - top) })
      const { start, parts } = lineCurves(e)
      slide.addShape('custGeom' as PptxGenJS.SHAPE_NAME, {
        x: inch(e.x),
        y: inch(e.y + top),
        w: inch(e.w),
        h: inch(2 * pad),
        fill: { type: 'none' },
        line,
        ...(e.rotate ? { rotate: e.rotate } : {}),
        points: [
          { ...pt(start), moveTo: true },
          ...parts.map((p) =>
            p.type === 'quadratic'
              ? { ...pt(p.to), curve: { type: 'quadratic' as const, x1: pt(p.c).x, y1: pt(p.c).y } }
              : p.type === 'cubic'
                ? { ...pt(p.to), curve: { type: 'cubic' as const, x1: pt(p.c1).x, y1: pt(p.c1).y, x2: pt(p.c2).x, y2: pt(p.c2).y } }
                : pt(p.to)
          )
        ]
      })
      return
    }
    case 'text': {
      const s = e.style
      const runs = e.runs.map((r) => ({
        text: r.text,
        options: {
          color: hex(r.color ?? s.color),
          fontFace: FONT_FACES[r.weight ?? s.weight ?? 200],
          ...((r.italic ?? s.italic) ? { italic: true } : {}),
          ...((r.underline ?? s.underline) ? { underline: { style: 'sng' as const } } : {}),
          ...(e.link ? { hyperlink: { url: e.link } } : {})
        }
      }))
      slide.addText(runs, {
        ...position(e),
        fontSize: s.size,
        fontFace: FONT_FACES[s.weight ?? 200],
        color: hex(s.color),
        align: s.align ?? 'left',
        valign: s.valign ?? 'top',
        lineSpacingMultiple: s.lineHeight ?? 1.3,
        charSpacing: s.letterSpacing,
        rotate: e.rotate,
        margin: 0,
        fit: 'none',
        wrap: true
      })
    }
  }
}

// PowerPoint modifiable : chaque texte et chaque image est un élément séparé, placé comme dans le PDF.
export async function bookPptx(pages: Page[], title: string): Promise<Buffer> {
  const pptx = new PptxGenJS()
  pptx.defineLayout({ name: 'A4_PAYSAGE', width: inch(PAGE.width), height: inch(PAGE.height) })
  pptx.layout = 'A4_PAYSAGE'
  pptx.title = title
  pptx.company = 'm·deko'
  for (const page of pages) {
    const slide = pptx.addSlide()
    slide.background = { color: 'FFFFFF' }
    for (const e of exported(page)) addElement(pptx, slide, e)
  }
  return (await pptx.write({ outputType: 'nodebuffer' })) as Buffer
}
