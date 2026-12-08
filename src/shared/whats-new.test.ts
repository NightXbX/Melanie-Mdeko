import { describe, expect, it } from 'vitest'
import { hello, RELEASES, unseenReleases, type Release } from './whats-new'

const release = (id: string): Release => ({ id, date: id, items: [] })
const list = [release('2026-12-20'), release('2026-12-15b'), release('2026-12-15'), release('2026-12-01')]

describe('nouveautés', () => {
  it('montre ce qui est plus récent que la dernière page vue', () => {
    expect(unseenReleases('2026-12-15', list).map((r) => r.id)).toEqual(['2026-12-20', '2026-12-15b'])
    expect(unseenReleases('2026-12-20', list)).toEqual([])
    // Entrée vue puis retirée de la liste : on compare les dates.
    expect(unseenReleases('2026-12-10', list).map((r) => r.id)).toEqual(['2026-12-20', '2026-12-15b', '2026-12-15'])
  })

  it('première fois : seulement la dernière mise à jour', () => {
    expect(unseenReleases(null, list).map((r) => r.id)).toEqual(['2026-12-20'])
  })

  it('dit bonjour le jour et bonsoir le soir', () => {
    expect(hello(new Date(2026, 11, 8, 9))).toBe('Bonjour')
    expect(hello(new Date(2026, 11, 8, 19))).toBe('Bonsoir')
    expect(hello(new Date(2026, 11, 8, 2))).toBe('Bonsoir')
  })

  it('chaque livraison a un identifiant unique, de la plus récente à la plus ancienne', () => {
    const ids = RELEASES.map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort().reverse()).toEqual(ids)
    for (const r of RELEASES) expect(r.items.length).toBeGreaterThan(0)
  })
})
