// Format iCal (.ics) : celui qu'échangent le Calendrier d'Apple, Google Agenda et Outlook (RFC 5545).
// Lecture tolérante (lignes repliées, fuseaux horaires, alarmes, répétitions) et écriture.

import { dayKey, pad2 } from '@shared/calendar'

export interface IcsEvent {
  uid: string
  title: string
  location: string
  notes: string
  start: string // ISO UTC, ou « AAAA-MM-JJ » pour une journée entière
  end: string
  allDay: boolean
  rrule: string | null
  exdates: string[]
  recurrenceId: string | null
  reminders: number[]
  color: string | null
}

interface Prop {
  name: string
  params: Record<string, string>
  value: string
}

function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
}

function parseLine(line: string): Prop | null {
  // NOM;PARAM=valeur;PARAM="va:leur":VALEUR — le premier « : » hors guillemets sépare la valeur.
  let quoted = false
  let colon = -1
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted
    else if (line[i] === ':' && !quoted) {
      colon = i
      break
    }
  }
  if (colon < 0) return null
  const [name, ...rawParams] = line.slice(0, colon).split(';')
  const params: Record<string, string> = {}
  for (const p of rawParams) {
    const eq = p.indexOf('=')
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) }
}

const unescapeText = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
const escapeText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

// Fuseaux Windows (Outlook) les plus courants en France.
const WINDOWS_ZONES: Record<string, string> = {
  'Romance Standard Time': 'Europe/Paris',
  'W. Europe Standard Time': 'Europe/Berlin',
  'GMT Standard Time': 'Europe/London',
  'UTC': 'UTC'
}

// Décalage (ms) du fuseau à un instant donné : heure locale du fuseau − heure UTC.
function zoneOffset(utc: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(new Date(utc))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - utc
}

// Heure « murale » d'un fuseau → instant UTC.
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, zone: string | null): Date {
  const tz = zone ? (WINDOWS_ZONES[zone] ?? zone.replace(/^\/[^/]+\/[^/]+\//, '')) : null
  if (tz) {
    try {
      const wall = Date.UTC(y, mo - 1, d, h, mi, s)
      let utc = wall - zoneOffset(wall, tz)
      utc = wall - zoneOffset(utc, tz) // seconde passe : changement d'heure
      return new Date(utc)
    } catch {
      // Fuseau inconnu : heure de l'ordinateur.
    }
  }
  return new Date(y, mo - 1, d, h, mi, s)
}

// Valeur DATE ou DATE-TIME → ISO UTC (ou « AAAA-MM-JJ » si c'est une date seule).
export function parseIcsDate(value: string, params: Record<string, string>): { value: string; allDay: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s, z] = m
  if (h === undefined || params.VALUE === 'DATE') return { value: `${y}-${mo}-${d}`, allDay: true }
  const date = z
    ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s ?? 0)))
    : zonedToUtc(+y, +mo, +d, +h, +mi, +(s ?? 0), params.TZID ?? null)
  return { value: date.toISOString(), allDay: false }
}

// Durée iCal (-PT15M, P1D, -P1DT2H…) → minutes.
export function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim())
  if (!m) return null
  const [, sign, w, d, h, mi, s] = m
  const minutes = (+(w ?? 0) * 7 + +(d ?? 0)) * 1440 + +(h ?? 0) * 60 + +(mi ?? 0) + Math.round(+(s ?? 0) / 60)
  return sign === '-' ? -minutes : minutes
}

const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number)
  return dayKey(new Date(y, m - 1, d + n))
}

// Déclencheurs → rappels de l'appli : minutes avant le début ; journée entière : minutes avant 9 h le jour
// même (« la veille à 9 h », écrit -PT15H par Apple, donne 1440).
function reminders(triggers: number[], allDay: boolean): number[] {
  const list = triggers.map((t) => (allDay ? 9 * 60 - t : -t)).filter((m) => m >= 0)
  return [...new Set(list)].sort((a, b) => a - b)
}

export function parseIcs(text: string): { name: string | null; events: IcsEvent[] } {
  const events: IcsEvent[] = []
  let name: string | null = null
  let current: (Partial<IcsEvent> & { durationMin?: number; cancelled?: boolean; triggers?: number[] }) | null = null
  let alarm: { trigger: number | null } | null = null
  let depth = 0 // composants imbriqués ignorés (VTIMEZONE…)

  for (const line of unfold(text)) {
    const prop = parseLine(line)
    if (!prop) continue
    if (prop.name === 'BEGIN') {
      const what = prop.value.toUpperCase()
      if (what === 'VEVENT' && !current) current = { exdates: [], triggers: [], rrule: null, recurrenceId: null, color: null }
      else if (what === 'VALARM' && current) alarm = { trigger: null }
      else if (what !== 'VCALENDAR') depth++
      continue
    }
    if (prop.name === 'END') {
      const what = prop.value.toUpperCase()
      if (what === 'VALARM' && current && alarm) {
        // Déclencheur relatif au début (en minutes, négatif = avant) ; un rappel à heure fixe n'est pas repris.
        if (alarm.trigger !== null) current.triggers!.push(alarm.trigger)
        alarm = null
      } else if (what === 'VEVENT' && current) {
        if (current.start && !current.cancelled) {
          let end = current.end
          if (!end && current.durationMin !== undefined) {
            end = current.allDay ? addDays(current.start, Math.max(1, Math.round(current.durationMin / 1440))) : new Date(new Date(current.start).getTime() + current.durationMin * 60_000).toISOString()
          }
          if (!end || end <= current.start) end = current.allDay ? addDays(current.start, 1) : current.start
          events.push({
            uid: current.uid || `import-${events.length}-${current.start}`,
            title: current.title ?? '',
            location: current.location ?? '',
            notes: current.notes ?? '',
            start: current.start,
            end,
            allDay: current.allDay ?? false,
            rrule: current.rrule ?? null,
            exdates: current.exdates ?? [],
            recurrenceId: current.recurrenceId ?? null,
            reminders: reminders(current.triggers ?? [], current.allDay ?? false),
            color: current.color ?? null
          })
        }
        current = null
      } else if (what !== 'VCALENDAR') depth = Math.max(0, depth - 1)
      continue
    }

    if (!current) {
      if (prop.name === 'X-WR-CALNAME' && depth === 0) name = unescapeText(prop.value).trim() || null
      continue
    }
    if (alarm) {
      if (prop.name === 'TRIGGER' && prop.params.VALUE !== 'DATE-TIME' && prop.params.RELATED !== 'END') alarm.trigger = parseDuration(prop.value)
      continue
    }
    if (depth > 0) continue
    switch (prop.name) {
      case 'UID':
        current.uid = prop.value.trim()
        break
      case 'SUMMARY':
        current.title = unescapeText(prop.value)
        break
      case 'LOCATION':
        current.location = unescapeText(prop.value)
        break
      case 'DESCRIPTION':
        current.notes = unescapeText(prop.value)
        break
      case 'STATUS':
        if (prop.value.toUpperCase() === 'CANCELLED') current.cancelled = true
        break
      case 'DTSTART': {
        const d = parseIcsDate(prop.value, prop.params)
        if (d) {
          current.start = d.value
          current.allDay = d.allDay
        }
        break
      }
      case 'DTEND': {
        const d = parseIcsDate(prop.value, prop.params)
        if (d) current.end = d.value
        break
      }
      case 'DURATION': {
        const min = parseDuration(prop.value)
        if (min !== null) current.durationMin = min
        break
      }
      case 'RRULE':
        current.rrule = prop.value.trim()
        break
      case 'EXDATE':
        for (const v of prop.value.split(',')) {
          const d = parseIcsDate(v, prop.params)
          if (d) current.exdates!.push(d.value)
        }
        break
      case 'RECURRENCE-ID': {
        const d = parseIcsDate(prop.value, prop.params)
        if (d) current.recurrenceId = d.value
        break
      }
      case 'COLOR':
        if (/^#[0-9a-f]{6}$/i.test(prop.value.trim())) current.color = prop.value.trim()
        break
    }
  }
  return { name, events }
}

// --- Écriture ---

const icsUtc = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '')
const icsDay = (day: string) => day.replace(/-/g, '')

function fold(line: string): string {
  const out: string[] = []
  let rest = line
  while (Buffer.byteLength(rest) > 74) {
    let cut = 74
    while (Buffer.byteLength(rest.slice(0, cut)) > 74) cut--
    out.push(rest.slice(0, cut))
    rest = ` ${rest.slice(cut)}`
  }
  out.push(rest)
  return out.join('\r\n')
}

export function writeIcs(calendarName: string, events: (IcsEvent & { updatedAt?: string })[]): string {
  const now = icsUtc(new Date().toISOString())
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//m·deko//Mdeko//FR', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(calendarName)}`]
  for (const e of events) {
    const date = (v: string) => (e.allDay ? `;VALUE=DATE:${icsDay(v)}` : `:${icsUtc(v)}`)
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${e.updatedAt ? icsUtc(e.updatedAt) : now}`)
    if (e.recurrenceId) lines.push(`RECURRENCE-ID${date(e.recurrenceId)}`)
    lines.push(`DTSTART${date(e.start)}`, `DTEND${date(e.end)}`, `SUMMARY:${escapeText(e.title)}`)
    if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`)
    if (e.notes) lines.push(`DESCRIPTION:${escapeText(e.notes)}`)
    if (e.color) lines.push(`COLOR:${e.color}`)
    if (e.rrule) lines.push(`RRULE:${e.rrule}`)
    for (const x of e.exdates) lines.push(`EXDATE${date(x)}`)
    for (const minutes of e.reminders) {
      // Journée entière : rappel compté depuis 9 h (on écrit le décalage depuis minuit).
      const before = e.allDay ? minutes - 9 * 60 : minutes
      const sign = before >= 0 ? '-' : ''
      const abs = Math.abs(before)
      const trigger = `${sign}P${Math.floor(abs / 1440) ? `${Math.floor(abs / 1440)}D` : ''}${abs % 1440 ? `T${Math.floor((abs % 1440) / 60) ? `${Math.floor((abs % 1440) / 60)}H` : ''}${abs % 60 ? `${abs % 60}M` : ''}` : abs === 0 ? 'T0M' : ''}`
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(e.title || 'Rappel')}`, `TRIGGER:${trigger}`, 'END:VALARM')
    }
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return `${lines.map(fold).join('\r\n')}\r\n`
}

export const formatIcsDay = (d: Date) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
