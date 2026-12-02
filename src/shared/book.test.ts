import { describe, expect, it } from 'vitest'
import { bendAt, bendHandle, cleanStyle, lineDrawing, lineEnds, lineFromEnds, lineSpread, shapePath, SHAPE_NAMES } from './book'

const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5))

describe('traits et flèches', () => {
  it('passe des deux extrémités à la boîte et à l’angle, et inversement', () => {
    const { box, rotate } = lineFromEnds([10, 10], [10, 60], 8)
    expect(rotate).toBeCloseTo(90)
    expect(box.w).toBeCloseTo(50)
    const ends = lineEnds({ ...box, rotate })
    close(ends.start, [10, 10])
    close(ends.end, [10, 60])
    // Vers la gauche et vers le haut : dans tous les sens.
    const back = lineFromEnds([80, 50], [20, 20], 8)
    const e2 = lineEnds({ ...back.box, rotate: back.rotate })
    close(e2.start, [80, 50])
    close(e2.end, [20, 20])
  })

  it('tire le point du milieu où l’on veut, comme dans Canva', () => {
    const e = { x: 0, y: 0, w: 100, h: 8, rotate: 0, path: 'curve' as const, bend: 0.2 }
    close(bendHandle(e), [50, 4 - 20])
    expect(bendAt(e, [50, 4 - 30])).toEqual({ path: 'curve', bend: 0.3, shift: 0 })
    expect(bendAt(e, [50, 4 + 500]).bend).toBeCloseTo(-0.6)
    // Vers un bout : le sommet se décale le long du trait, et la courbe passe par lui.
    const off = bendAt(e, [80, 4 - 20])
    expect(off.shift).toBeCloseTo(0.3)
    close(bendHandle({ ...e, ...off }), [80, 4 - 20])
    // Tournée de 90° : la poignée part vers la droite.
    close(bendHandle({ ...e, rotate: 90 }), [70, 4])
    // Un trait droit a sa poignée au milieu, devient une courbe, et redevient droit ramené sur le trait.
    const straight = { x: 0, y: 0, w: 100, h: 8 }
    close(bendHandle(straight), [50, 4])
    expect(bendAt(straight, [40, 4 + 15])).toMatchObject({ path: 'curve', bend: -0.15 })
    expect(bendAt(straight, [60, 4.5])).toEqual({ path: 'straight', bend: 0, shift: 0 })
    // Une vague ne change que de hauteur.
    expect(bendAt({ ...straight, path: 'wave' }, [90, 4 - 5])).toEqual({ path: 'wave', bend: 0.05, shift: 0 })
  })

  it('dessine pointes, courbes, vagues et pointillés', () => {
    const straight = lineDrawing({ w: 60, h: 8, arrow: true, arrowStart: true })
    expect(straight.heads).toHaveLength(2)
    expect(straight.dash).toBeNull()
    const wave = lineDrawing({ w: 60, h: 8, path: 'wave', dash: 'dot' })
    expect(wave.heads).toHaveLength(0)
    expect(wave.cap).toBe('round')
    expect(wave.path.split('L').length).toBeGreaterThan(50)
    expect(lineSpread({ w: 60, h: 8, path: 'wave', bend: 0.06 })).toBeGreaterThan(3)
    expect(lineSpread({ w: 60, h: 8 })).toBe(0)
  })

  it('garde seulement des réglages sûrs', () => {
    expect(cleanStyle({ path: 'curve', bend: -4, startArrow: true, endArrow: 'oui', dash: 'dash' } as never)).toEqual({
      path: 'curve',
      bend: -1,
      startArrow: true,
      dash: 'dash'
    })
  })
})

describe('formes', () => {
  it('donne un contour fermé pour chaque forme', () => {
    for (const shape of SHAPE_NAMES) {
      const d = shapePath(shape, 40, 30)
      expect(d.startsWith('M')).toBe(true)
      expect(d.endsWith('Z')).toBe(true)
      expect(d).not.toMatch(/NaN/)
    }
  })
})
