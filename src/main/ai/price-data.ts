import { decodeEntities, isType, jsonLdNodes, metaTags, priceToCents } from '../product-page'

// Prix déclaré par le site lui-même, sans IA : données « Product » (JSON-LD) que les sites marchands publient
// pour Google, sinon balises de prix. C'est exact quand le site les tient à jour ; la lecture de la page par
// l'IA sert à le confirmer (voir prices.ts).

export interface SitePrice {
  prices: number[] // prix distincts de ce produit (plusieurs : tailles ou coloris à des prix différents)
  available: boolean | null // false : le site indique toutes les offres en rupture ou arrêtées
  source: 'json-ld' | 'balises'
}

type Node = Record<string, unknown>

interface Offer {
  cents: number
  url: string | null
  sku: string | null
  available: boolean | null
}

const text = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null)

// Prix barré ou prix conseillé déclaré dans une offre : ce n'est pas le prix de vente.
const isListPrice = (spec: Node) => /strikethrough|listprice|msrp|srp/i.test(String(spec.priceType ?? ''))

function offerCents(o: Node): number | null {
  const currency = text(o.priceCurrency)
  if (currency && currency.toUpperCase() !== 'EUR') return null
  const direct = priceToCents(o.price)
  if (direct !== null) return direct
  const specs = ([] as unknown[]).concat(o.priceSpecification ?? []).filter((s): s is Node => !!s && typeof s === 'object')
  const sale = specs.filter((s) => !isListPrice(s)).map((s) => offerCents(s)).filter((c): c is number => c !== null)
  return sale.length ? Math.min(...sale) : null
}

function availability(o: Node): boolean | null {
  const a = text(o.availability)
  if (!a) return null
  return !/outofstock|discontinued|soldout/i.test(a)
}

// Offres d'un produit : une offre, une liste, ou une fourchette (AggregateOffer : prix bas et haut, offres détaillées).
function offersOf(product: Node): Offer[] {
  const list: Offer[] = []
  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!v || typeof v !== 'object') return
    const o = v as Node
    if (o.offers) return visit(o.offers)
    const cents = offerCents(o)
    if (cents !== null) return void list.push({ cents, url: text(o.url), sku: text(o.sku) ?? text(product.sku), available: availability(o) })
    // Fourchette sans détail (AggregateOffer) : le prix le plus bas et le plus haut.
    for (const key of ['lowPrice', 'highPrice']) {
      const c = priceToCents(o[key])
      if (c !== null && (!o.priceCurrency || String(o.priceCurrency).toUpperCase() === 'EUR')) list.push({ cents: c, url: null, sku: null, available: availability(o) })
    }
  }
  visit(product.offers)
  return list
}

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3)

// Part des mots du nom de l'article qu'on retrouve dans ce nom (0 à 1).
function likeness(name: unknown, articleName: string): number {
  const wanted = words(articleName)
  const found = new Set(words(text(name) ?? ''))
  return wanted.length ? wanted.filter((w) => found.has(w)).length / wanted.length : 0
}

const sameUrl = (a: string, b: string) => {
  try {
    const x = new URL(a, b)
    const y = new URL(b)
    return x.host === y.host && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '') && x.search === y.search
  } catch {
    return false
  }
}

export function sitePrice(html: string, pageUrl: string, articleName: string): SitePrice | null {
  const nodes = jsonLdNodes(html)
  // Produits décrits : chaque produit, et chaque variante d'un groupe de produits (tailles, coloris).
  const products: Node[] = []
  for (const n of nodes) {
    if (isType(n, 'Product')) products.push(n)
    if (isType(n, 'ProductGroup') || Array.isArray(n.hasVariant)) {
      for (const v of ([] as unknown[]).concat(n.hasVariant ?? [])) if (v && typeof v === 'object') products.push(v as Node)
    }
  }
  const described = products.map((p) => ({ p, offers: offersOf(p) })).filter((x) => x.offers.length)

  if (described.length) {
    const all = described.flatMap((x) => x.offers.map((o) => ({ ...o, product: x.p })))
    // La variante du lien (même adresse, ou sa référence dans l'adresse) donne le prix exact.
    let query = ''
    let search = ''
    try {
      const u = new URL(pageUrl)
      search = u.search
      query = decodeURIComponent(u.pathname + u.search)
    } catch {
      // adresse illisible : pas de variante reconnue
    }
    const exact = all.filter(
      (o) =>
        (o.url && search && sameUrl(o.url, pageUrl)) ||
        (o.sku && o.sku.length >= 4 && query.includes(o.sku)) ||
        [o.product.sku, o.product.gtin13, o.product.productID].some((id) => text(id) && text(id)!.length >= 4 && query.includes(text(id)!))
    )
    let chosen = exact
    if (!chosen.length) {
      // Sinon : le produit de la page, c'est-à-dire celui dont le nom ressemble à l'article (les autres sont
      // des suggestions), ou le seul décrit.
      const groups = [...new Set(all.map((o) => o.product))]
      const best = Math.max(...groups.map((p) => likeness(p.name, articleName)))
      const kept = groups.length === 1 ? groups : groups.filter((p) => best >= 0.5 && likeness(p.name, articleName) >= best - 0.01)
      // Variantes d'un même groupe : leurs noms se ressemblent tous ; sans nom ressemblant, on garde tout.
      chosen = all.filter((o) => (kept.length ? kept : groups).includes(o.product))
    }
    const prices = [...new Set(chosen.map((o) => o.cents))].sort((a, b) => a - b)
    const states = chosen.map((o) => o.available)
    return {
      prices,
      available: states.every((s) => s === false) ? false : states.some((s) => s === true) ? true : null,
      source: 'json-ld'
    }
  }

  // Sans données « Product » : balises de prix (Open Graph, microdonnées).
  const meta = metaTags(html)
  const microdata = /<[^>]+itemprop=["']price["'][^>]*content=["']([^"']+)["']|<[^>]+content=["']([^"']+)["'][^>]*itemprop=["']price["']/i.exec(html)
  const currency = meta.get('product:price:currency') ?? meta.get('og:price:currency')
  if (currency && currency.toUpperCase() !== 'EUR') return null
  const cents =
    priceToCents(meta.get('product:price:amount')) ??
    priceToCents(meta.get('og:price:amount')) ??
    (microdata ? priceToCents(decodeEntities(microdata[1] ?? microdata[2])) : null)
  return cents === null ? null : { prices: [cents], available: null, source: 'balises' }
}
