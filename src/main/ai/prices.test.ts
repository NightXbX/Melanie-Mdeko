import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { migrate, openDatabase } from '../db/database'
import type { Fetch } from './openrouter'
import { sitePrice } from './price-data'
import { applyFoundPrice, checkPrices, pageDigest } from './prices'
import { monthSpentCents } from './versions'

let db: DatabaseSync

beforeEach(() => {
  db = openDatabase(':memory:')
  migrate(db)
  db.prepare("INSERT INTO articles (id, name, url, price_cents, price_kind) VALUES (1, 'Fauteuil Lina', 'https://exemple.fr/lina', 29900, 'fixed')").run()
  db.prepare("INSERT INTO articles (id, name, url, price_cents, price_kind) VALUES (2, 'Lampe Opale', 'https://exemple.fr/opale', 8900, 'fixed')").run()
})

const answer = (content: unknown, cost = 0.002): Fetch => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost } })
})

describe('vérification des prix par l’IA', () => {
  it('garde le texte utile de la page', () => {
    const html =
      '<html><head><title>Lampe Opale | Exemple</title><meta property="product:price:amount" content="79.00">' +
      '<script>var x = 1</script><script type="application/ld+json">{"@type":"Product","offers":{"price":"79"}}</script></head>' +
      '<body><nav>Menu</nav><h1>Lampe Opale</h1><p>79,00&nbsp;€</p></body></html>'
    const digest = pageDigest(html)
    expect(digest).toContain('Titre : Lampe Opale')
    expect(digest).toContain('product:price:amount = 79.00')
    expect(digest).toContain('"price":"79"')
    expect(digest).toContain('79,00')
    expect(digest).not.toContain('var x')
    expect(digest).not.toContain('Menu')
  })

  it('propose les écarts sans rien changer, puis applique avec l’historique', async () => {
    const rows = await checkPrices(
      db,
      'cle',
      'modele',
      answer({ status: 'found', price_eur: 79, price_kind: 'fixed', same_product: true, note: 'Soldé' }),
      [1, 2],
      async () => '<title>Produit</title>',
      () => undefined,
      new AbortController().signal
    )
    expect(rows.map((r) => [r.articleId, r.foundCents])).toEqual([
      [1, 7900],
      [2, 7900]
    ])
    expect((db.prepare('SELECT price_cents FROM articles WHERE id = 1').get() as { price_cents: number }).price_cents).toBe(29900)
    // Le coût compte dans le budget du mois.
    expect(monthSpentCents(db)).toBeCloseTo(0.4)

    applyFoundPrice(db, 1, 7900, 'fixed')
    expect(db.prepare('SELECT old_cents, new_cents, origin FROM price_history').all()).toEqual([{ old_cents: 29900, new_cents: 7900, origin: 'verification-ia' }])
  })

  it('signale une page qui n’est plus celle du produit, et ignore un autre produit', async () => {
    const gone = await checkPrices(db, 'k', 'm', answer({ status: 'not_product' }), [1], async () => '<title>Accueil</title>', () => undefined, new AbortController().signal)
    expect(gone[0].status).toBe('not_product')
    const other = await checkPrices(db, 'k', 'm', answer({ status: 'found', price_eur: 10, same_product: false }), [1], async () => 'x', () => undefined, new AbortController().signal)
    expect(other[0]).toMatchObject({ status: 'unknown', foundCents: null })
  })

  it('marque les prix barrés et garde le texte autour du produit', () => {
    const filler = '<p>Produit suggéré à 12,00 €</p>'.repeat(600)
    const html = `<html><body>${filler}<h1>Lampe Opale</h1><span class="price old-price">99,00 €</span><span class="price">79,00 €</span><del>109 €</del></body></html>`
    const digest = pageDigest(html, 'Lampe Opale')
    expect(digest).toContain('[prix barré : 99,00 €]')
    expect(digest).toContain('[prix barré : 109 €]')
    expect(digest).toContain('79,00 €')
    expect(digest.indexOf('Lampe Opale')).toBeGreaterThan(-1)
  })

  it('page sans titre du produit : en-tête du site retiré, en-tête du produit gardé', () => {
    const digest = pageDigest('<header>Menu du site</header><article><header><h1>Lampe Opale</h1></header><p>79 €</p></article>')
    expect(digest).not.toContain('Menu du site')
    expect(digest).toContain('Lampe Opale')
  })
})

const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`

describe('prix déclaré par le site', () => {
  it('lit le prix de vente, jamais le prix barré déclaré', () => {
    const html = ld({
      '@type': 'Product',
      name: 'Lampe Opale',
      offers: {
        '@type': 'Offer',
        priceCurrency: 'EUR',
        priceSpecification: [
          { '@type': 'UnitPriceSpecification', price: 99, priceType: 'https://schema.org/StrikethroughPrice' },
          { '@type': 'UnitPriceSpecification', price: 79 }
        ]
      }
    })
    expect(sitePrice(html, 'https://exemple.fr/opale', 'Lampe Opale')).toMatchObject({ prices: [7900], source: 'json-ld' })
  })

  it('prend la variante du lien, sinon toutes les variantes du produit', () => {
    const group = {
      '@type': 'ProductGroup',
      name: 'Tapis Berbère',
      hasVariant: [
        { '@type': 'Product', name: 'Tapis Berbère 160x230', sku: 'TB160', offers: { price: '199.00', priceCurrency: 'EUR' } },
        { '@type': 'Product', name: 'Tapis Berbère 200x290', sku: 'TB200', offers: { price: '299.00', priceCurrency: 'EUR' } }
      ]
    }
    expect(sitePrice(ld(group), 'https://exemple.fr/tapis?variant=TB200', 'Tapis Berbère')?.prices).toEqual([29900])
    expect(sitePrice(ld(group), 'https://exemple.fr/tapis', 'Tapis Berbère')?.prices).toEqual([19900, 29900])
  })

  it('ignore les produits suggérés et les autres devises', () => {
    const html = ld([
      { '@type': 'Product', name: 'Fauteuil Lina velours', offers: { price: 299, priceCurrency: 'EUR' } },
      { '@type': 'Product', name: 'Coussin rond', offers: { price: 19, priceCurrency: 'EUR' } }
    ])
    expect(sitePrice(html, 'https://exemple.fr/lina', 'Fauteuil Lina')?.prices).toEqual([29900])
    expect(sitePrice(ld({ '@type': 'Product', name: 'Lina', offers: { price: 299, priceCurrency: 'USD' } }), 'https://exemple.fr/lina', 'Lina')).toBeNull()
    expect(sitePrice('<meta property="product:price:amount" content="45.50">', 'https://exemple.fr/x', 'X')).toMatchObject({ prices: [4550], source: 'balises' })
  })
})

describe('vérification en trois temps', () => {
  // Réponses de l'IA : la lecture de la page (texte), puis celle de la capture (image).
  const twoReaders = (text: unknown, capture: unknown): Fetch => async (_url, init) => {
    const content = JSON.stringify((init.body ?? '').includes('image_url') ? capture : text)
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], usage: { cost: 0.001 } }) }
  }
  const page = (euros: number) => async () => `<title>Lampe Opale</title>${ld({ '@type': 'Product', name: 'Lampe Opale', offers: { price: euros, priceCurrency: 'EUR' } })}`
  const run = (fetch: Fetch, read: () => Promise<string>, capture?: () => Promise<string | null>) =>
    checkPrices(db, 'k', 'm', fetch, [2], read, () => undefined, new AbortController().signal, { capture, captureModel: 'vue' })

  it('prix du site et lecture de la page d’accord : sûr, sans capture', async () => {
    let captured = false
    const rows = await run(twoReaders({ status: 'found', price_eur: 79 }, {}), page(79), async () => ((captured = true), 'data:image/jpeg;base64,'))
    expect(rows[0]).toMatchObject({ status: 'found', foundCents: 7900, confidence: 'sure' })
    expect(rows[0].readings).toEqual(['Données du site : 79,00 €', 'Lecture de la page : 79,00 €'])
    expect(captured).toBe(false)
  })

  it('désaccord : la capture tranche', async () => {
    const sure = await run(twoReaders({ status: 'found', price_eur: 99 }, { status: 'found', price_eur: 79 }), page(79), async () => 'data:image/jpeg;base64,')
    expect(sure[0]).toMatchObject({ foundCents: 7900, confidence: 'sure' })
    const other = await run(twoReaders({ status: 'found', price_eur: 99 }, { status: 'found', price_eur: 69 }), page(79), async () => 'data:image/jpeg;base64,')
    expect(other[0]).toMatchObject({ foundCents: 6900, confidence: 'check' })
    const none = await run(twoReaders({ status: 'found', price_eur: 99 }, {}), page(79), async () => null)
    expect(none[0]).toMatchObject({ foundCents: 9900, confidence: 'check' })
  })
})

