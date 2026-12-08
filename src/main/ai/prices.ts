import type { DatabaseSync } from 'node:sqlite'
import type { PriceCheckProgress, PriceCheckRow, PriceCheckScope } from '@shared/assistant'
import { decodeEntities } from '../product-page'
import { chatCompletion, type Fetch } from './openrouter'
import { sitePrice } from './price-data'
import { checkCap, recordUsage } from './versions'

// Vérification des prix par l'IA : la page du produit est lue (texte visible et données structurées), puis
// le modèle de l'assistant dit le prix affiché. Rien n'est changé tout seul : les écarts sont proposés à
// Mélanie, qui les applique (ou non) ; chaque changement de prix va dans l'historique.

type PriceKind = 'fixed' | 'from' | 'per_m2' | 'per_roll' | 'on_quote'
const KINDS: PriceKind[] = ['fixed', 'from', 'per_m2', 'per_roll', 'on_quote']
const MAX_TEXT = 10000
// Par article, au plus : lecture par un modèle « mini », plus une capture lue par le modèle de l'assistant
// quand les deux premières lectures ne s'accordent pas.
export const PRICE_CHECK_ESTIMATE_CENTS = 1.5

// Prix barrés : balises <del>, <s>, <strike>, style « line-through » ou classes habituelles des sites
// (« old-price », « price--strike »…). Sans la mise en forme, l'IA ne pourrait plus les distinguer du prix de vente.
const STRUCK_CLASS = /(strike|line-?through|old[-_]?price|price[-_]?old|was[-_]?price|crossed|barr[ée]|compare[-_]?at|before[-_]?price|prix[-_]?(?:origine|initial|avant))/i
function markStruck(html: string): string {
  const struck = (inner: string) => ` [prix barré : ${inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}] `
  let out = html.replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => struck(inner))
  // Éléments marqués par leur classe ou leur style : jusqu'à leur balise fermante, s'ils ne contiennent qu'un prix.
  const lower = out.toLowerCase()
  const pieces: string[] = []
  let from = 0
  for (const m of out.matchAll(/<(\w+)\b([^>]*)>/g)) {
    if (m.index < from) continue
    const attrs = m[2]
    const cls = /class=["']([^"']*)["']/i.exec(attrs)?.[1] ?? ''
    const style = /style=["']([^"']*)["']/i.exec(attrs)?.[1] ?? ''
    if (!STRUCK_CLASS.test(cls) && !/line-through/i.test(style)) continue
    const close = lower.indexOf(`</${m[1].toLowerCase()}`, m.index + m[0].length)
    if (close < 0) continue
    const inner = out.slice(m.index + m[0].length, close)
    if (inner.replace(/<[^>]+>/g, '').trim().length > 40) continue // un bloc entier, pas un prix
    pieces.push(out.slice(from, m.index), struck(inner))
    from = close
  }
  if (pieces.length) out = pieces.join('') + out.slice(from)
  return out
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

// Texte utile d'une page : données structurées (JSON-LD, balises meta de prix) puis le texte visible autour du
// nom du produit (pas le début de la page, souvent des menus et des produits suggérés).
export function pageDigest(html: string, articleName = ''): string {
  const parts: string[] = []
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (/"(Product|Offer|AggregateOffer)"/.test(m[1])) parts.push(m[1].replace(/\s+/g, ' ').slice(0, 2500))
  }
  for (const m of html.matchAll(/<meta[^>]+(?:property|name|itemprop)=["']([^"']*(?:price|title|availability)[^"']*)["'][^>]*>/gi)) {
    const content = m[0].match(/content=["']([^"']*)["']/i)?.[1]
    if (content) parts.push(`${m[1]} = ${decodeEntities(content)}`)
  }
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const h1 = decodeEntities(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, ' ') ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const lines = decodeEntities(
    markStruck(
      html
        .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<(footer|nav)[\s\S]*?<\/\1>/gi, ' ')
        // L'en-tête du site part, sauf s'il porte le titre du produit (certains sites le mettent dans un <header>).
        .replace(/<header[\s\S]*?<\/header>/gi, (m) => (/<h1/i.test(m) ? m : ' '))
    )
      .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|section)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  // Repère : le titre du produit (h1), sinon la ligne qui reprend le plus de mots du nom de l'article.
  let anchor = h1 ? lines.findIndex((l) => plain(l).includes(plain(h1).slice(0, 40))) : -1
  if (anchor < 0 && articleName) {
    const wanted = plain(articleName).split(/[^a-z0-9]+/).filter((w) => w.length >= 3)
    let best = 0
    lines.forEach((l, i) => {
      const score = wanted.filter((w) => plain(l).includes(w)).length
      if (score > best && l.length < 200) [best, anchor] = [score, i]
    })
  }
  let text = lines.join('\n')
  if (anchor > 0) {
    const at = lines.slice(0, anchor).join('\n').length
    text = text.slice(Math.max(0, at - 1200))
  }
  const head = [title ? `Titre : ${decodeEntities(title).trim()}` : '', h1 ? `Titre du produit : ${h1}` : '', ...parts].filter(Boolean).join('\n').slice(0, 3500)
  return `${head}\nTexte de la page (autour du produit ; « [prix barré : …] » = ancien prix barré) :\n${text}`.slice(0, MAX_TEXT)
}

interface Answer {
  status: 'found' | 'unavailable' | 'not_product' | 'unknown'
  price_eur?: number | null
  price_kind?: string
  same_product?: boolean
  note?: string
}

const ANSWER_FORMAT =
  'Réponds uniquement en JSON : ' +
  '{"status": "found" | "unavailable" | "not_product" | "unknown", "price_eur": nombre ou null, ' +
  '"price_kind": "fixed" | "from" | "per_m2" | "per_roll" | "on_quote", "same_product": true/false, "note": "courte explication en français"}. ' +
  'Prix = prix de vente actuel TTC en euros de cet article (prix soldé s’il y en a un, jamais le prix barré, jamais la livraison, ' +
  'jamais une mensualité ni le prix d’un autre produit suggéré, d’un accessoire ou d’une option). ' +
  '« from » si la page indique « à partir de » ou plusieurs tailles à des prix différents sans taille choisie ; « per_m2 » / « per_roll » pour un prix au m² ou au rouleau. ' +
  '« unavailable » si le produit n’est plus vendu ou en rupture définitive ; « not_product » si la page n’est pas celle d’un produit (accueil, liste, erreur) ; ' +
  '« unknown » si le prix n’apparaît pas. N’invente jamais un prix.'

function parseAnswer(raw: string): Answer {
  try {
    return JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim()) as Answer
  } catch {
    return { status: 'unknown' } // réponse illisible : prix inconnu
  }
}

export async function askPrice(
  key: string,
  model: string,
  fetch: Fetch,
  article: { name: string; supplier: string | null; priceCents: number | null },
  digest: string,
  signal?: AbortSignal
): Promise<{ answer: Answer; costCents: number }> {
  const out = await chatCompletion(
    key,
    fetch,
    {
      model,
      json: true,
      messages: [
        { role: 'system', content: `Tu lis la page d’un site marchand pour vérifier le prix d’un article. ${ANSWER_FORMAT}` },
        { role: 'user', content: `Article attendu : ${article.name}${article.supplier ? ` (${article.supplier})` : ''}\n\n${digest}` }
      ]
    },
    signal
  )
  return { answer: parseAnswer(out.text), costCents: out.costCents }
}

// En cas de doute : capture du haut de la page, lue par un modèle qui voit l'image (comme Mélanie la voit :
// prix barré, prix soldé, taille choisie). Les prix déjà lus lui sont donnés comme pistes, sans l'obliger.
export async function askPriceFromCapture(
  key: string,
  model: string,
  fetch: Fetch,
  article: { name: string; supplier: string | null },
  capture: string,
  readings: number[],
  signal?: AbortSignal
): Promise<{ answer: Answer; costCents: number }> {
  const hints = readings.length
    ? `\nDes lectures automatiques ont trouvé : ${readings.map((c) => `${(c / 100).toFixed(2)} €`).join(', ')}. Elles peuvent être fausses : fie-toi à la capture.`
    : ''
  const out = await chatCompletion(
    key,
    fetch,
    {
      model,
      json: true,
      messages: [
        {
          role: 'system',
          content: `Tu regardes la capture d’écran d’une page produit d’un site marchand pour vérifier le prix d’un article. ${ANSWER_FORMAT}`
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: `Article attendu : ${article.name}${article.supplier ? ` (${article.supplier})` : ''}${hints}` },
            { type: 'image_url', image_url: { url: capture } }
          ]
        }
      ]
    },
    signal
  )
  return { answer: parseAnswer(out.text), costCents: out.costCents }
}

// Articles à vérifier selon le choix de Mélanie.
export function priceCheckTargets(db: DatabaseSync, scope: PriceCheckScope): { id: number; name: string; supplier: string | null; url: string; price_cents: number | null; price_kind: string }[] {
  const base = `SELECT a.id, a.name, s.name AS supplier, a.url, a.price_cents, a.price_kind FROM articles a
    LEFT JOIN suppliers s ON s.id = a.supplier_id WHERE a.deleted_at IS NULL AND a.url IS NOT NULL`
  if (scope === 'projects') {
    return db
      .prepare(
        `${base} AND a.id IN (SELECT na.article_id FROM need_articles na JOIN needs n ON n.id = na.need_id
          JOIN projects p ON p.id = n.project_id WHERE p.deleted_at IS NULL) ORDER BY a.id`
      )
      .all() as never
  }
  if (scope === 'stale') {
    const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString()
    return db.prepare(`${base} AND a.price_cents IS NOT NULL AND a.updated_at < ? ORDER BY a.updated_at`).all(yearAgo) as never
  }
  const ids = scope.filter((n) => Number.isInteger(n))
  if (!ids.length) return []
  return db.prepare(`${base} AND a.id IN (${ids.map(() => '?').join(',')}) ORDER BY a.id`).all(...ids) as never
}

export interface PriceCheckTools {
  capture?: (url: string) => Promise<string | null> // capture JPEG (data URL) du haut de la page, pour les cas douteux
  captureModel?: string // modèle qui lit la capture (il doit voir les images)
}

const euros = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
const priceOf = (a: Answer): number | null =>
  a.status === 'found' && typeof a.price_eur === 'number' && a.price_eur > 0 && a.same_product !== false ? Math.round(a.price_eur * 100) : null
const kindOf = (a: Answer | null): PriceKind => (a && KINDS.includes(a.price_kind as PriceKind) ? (a.price_kind as PriceKind) : 'fixed')

// Vérification en trois temps, pour chaque article :
// 1. le prix déclaré par le site (données pour Google, sans IA) ;
// 2. la lecture de la page par l'IA (prix barrés marqués, texte autour du produit) ;
// 3. si les deux s'accordent : « sûr ». Sinon, capture de la page lue par un modèle qui voit l'image :
//    s'il retrouve l'un des deux prix, c'est « sûr » ; sinon, « à vérifier », avec ce que chaque lecture a trouvé.
export async function checkPrices(
  db: DatabaseSync,
  key: string,
  model: string,
  fetch: Fetch,
  scope: PriceCheckScope,
  readPage: (url: string) => Promise<string | null>,
  onProgress: (p: PriceCheckProgress) => void,
  signal: AbortSignal,
  tools: PriceCheckTools = {}
): Promise<PriceCheckRow[]> {
  const targets = priceCheckTargets(db, scope)
  checkCap(db, targets.length * PRICE_CHECK_ESTIMATE_CENTS)
  const captureModel = tools.captureModel ?? model
  const rows: PriceCheckRow[] = []
  const progress: PriceCheckProgress = { done: 0, total: targets.length, differences: 0 }
  let next = 0
  let cost = 0
  let captureCost = 0

  const checkOne = async (a: (typeof targets)[number], row: PriceCheckRow) => {
    const html = await readPage(a.url)
    if (!html) {
      row.note = 'Le site n’a pas laissé lire la page : à vérifier à la main.'
      return
    }
    const article = { name: a.name, supplier: a.supplier, priceCents: a.price_cents }
    const site = sitePrice(html, a.url, a.name)
    const read = await askPrice(key, model, fetch, article, pageDigest(html, a.name), signal)
    cost += read.costCents
    const ai = read.answer
    const aiCents = priceOf(ai)
    const sitePrices = site?.prices ?? []

    if (sitePrices.length) {
      row.readings.push(
        `Données du site : ${sitePrices.length > 1 ? `${sitePrices.map(euros).join(' / ')} selon la taille ou le coloris` : euros(sitePrices[0])}${site?.available === false ? ' (indiqué en rupture)' : ''}`
      )
    }
    row.readings.push(
      aiCents !== null
        ? `Lecture de la page : ${euros(aiCents)}`
        : ai.status === 'found' && ai.same_product === false
          ? 'Lecture de la page : un autre produit'
          : `Lecture de la page : ${ai.status === 'unavailable' ? 'plus vendu' : ai.status === 'not_product' ? 'pas une page produit' : 'prix introuvable'}`
    )
    row.note = ai.note ?? ''

    // 1 et 2 d'accord : le prix est sûr.
    if (aiCents !== null && sitePrices.includes(aiCents)) {
      Object.assign(row, { status: 'found', foundCents: aiCents, foundKind: kindOf(ai), confidence: 'sure' })
      return
    }
    // Page disparue ou produit plus vendu, sans prix déclaré par le site pour dire le contraire.
    if ((ai.status === 'unavailable' || ai.status === 'not_product') && (!sitePrices.length || site?.available === false)) {
      row.status = ai.status
      return
    }

    // Doute : la capture tranche.
    const candidates = [...new Set([...sitePrices, ...(aiCents !== null ? [aiCents] : [])])]
    let seen: Answer | null = null
    const shot = tools.capture ? await tools.capture(a.url).catch(() => null) : null
    if (shot && !signal.aborted) {
      const look = await askPriceFromCapture(key, captureModel, fetch, article, shot, candidates, signal)
      captureCost += look.costCents
      seen = look.answer
      const seenCents = priceOf(seen)
      row.readings.push(
        seenCents !== null ? `Capture de la page : ${euros(seenCents)}` : `Capture de la page : ${seen.status === 'unavailable' ? 'plus vendu' : 'prix non visible'}`
      )
      if (seen.note) row.note = seen.note
      if (seenCents !== null) {
        Object.assign(row, { status: 'found', foundCents: seenCents, foundKind: kindOf(seen), confidence: candidates.includes(seenCents) ? 'sure' : 'check' })
        return
      }
      if (seen.status === 'unavailable' && ai.status === 'unavailable') {
        row.status = 'unavailable'
        return
      }
    }
    // Rien de concordant : le prix le plus probable, à vérifier.
    const guess = aiCents ?? (sitePrices.length === 1 ? sitePrices[0] : null)
    if (guess !== null) Object.assign(row, { status: 'found', foundCents: guess, foundKind: aiCents !== null ? kindOf(ai) : 'fixed', confidence: 'check' })
    else if (ai.status === 'unavailable' || ai.status === 'not_product') row.status = ai.status
    else if (ai.status === 'found' && ai.same_product === false) row.note = `La page semble montrer un autre produit. ${row.note}`.trim()
  }

  const worker = async () => {
    while (next < targets.length && !signal.aborted) {
      const a = targets[next++]
      const row: PriceCheckRow = {
        articleId: a.id,
        name: a.name,
        supplier: a.supplier,
        url: a.url,
        currentCents: a.price_cents,
        currentKind: a.price_kind,
        foundCents: null,
        foundKind: null,
        status: 'unknown',
        confidence: 'check',
        readings: [],
        note: ''
      }
      try {
        await checkOne(a, row)
      } catch (e) {
        if (signal.aborted) break
        row.note = (e as Error).message
      }
      const differs =
        (row.status === 'found' && (row.foundCents !== row.currentCents || (row.foundKind !== row.currentKind && row.currentKind !== 'unknown'))) ||
        row.status === 'unavailable' ||
        row.status === 'not_product'
      // La lecture de la page par l'IA vaut vérification du lien (même pour les sites qui refusent les robots).
      const link = row.status === 'found' ? 'ok' : row.status === 'unavailable' || row.status === 'not_product' ? 'gone' : null
      if (link) db.prepare('UPDATE articles SET link_status = ?, link_checked_at = ? WHERE id = ?').run(link, new Date().toISOString(), a.id)
      if (row.status === 'found' && !differs) db.prepare('UPDATE articles SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), a.id)
      if (differs || row.status === 'unknown') rows.push(row)
      if (differs) progress.differences++
      progress.done++
      onProgress({ ...progress })
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, worker))
  } finally {
    recordUsage(db, 'check', model, cost)
    recordUsage(db, 'check', captureModel, captureCost)
  }
  // Les prix sûrs d'abord, puis ceux à vérifier, puis les pages disparues et les prix introuvables.
  const rank = (r: PriceCheckRow) => (r.status === 'found' ? (r.confidence === 'sure' ? 0 : 1) : r.status === 'unknown' ? 3 : 2)
  return rows.sort((x, y) => rank(x) - rank(y))
}

// Applique un prix trouvé (avec l'historique des prix).
export function applyFoundPrice(db: DatabaseSync, articleId: number, cents: number, kind: string): void {
  const before = db.prepare('SELECT price_cents FROM articles WHERE id = ?').get(articleId) as { price_cents: number | null } | undefined
  if (!before) return
  db.prepare('UPDATE articles SET price_cents = ?, price_kind = ?, price_text = NULL, updated_at = ? WHERE id = ?').run(
    cents,
    KINDS.includes(kind as PriceKind) ? kind : 'fixed',
    new Date().toISOString(),
    articleId
  )
  if (before.price_cents !== cents) {
    db.prepare('INSERT INTO price_history (article_id, old_cents, new_cents, origin) VALUES (?, ?, ?, ?)').run(articleId, before.price_cents, cents, 'verification-ia')
  }
}
