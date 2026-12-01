// Calendrier dans la base : calendriers, évènements, occurrences d'une période, import et export iCal,
// et ce dont l'assistant a besoin pour ajouter, lister ou déplacer un rendez-vous.

import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  colorByName,
  dayKey,
  EVENT_COLORS,
  parseDay,
  repeatFromRrule,
  REPEATS,
  rruleFromRepeat,
  type CalendarInfo,
  type EventInput,
  type EventOccurrence,
  type EventSnapshot,
  type Repeat
} from '@shared/calendar'
import type { ChatTool } from '../ai/openrouter'
import { projectTitle } from '../projects'
import type { IcsEvent } from './ics'
import { occurrences } from './recur'

const now = () => new Date().toISOString()
const DAY = 86_400_000

interface CalendarRow {
  id: number
  name: string
  color: string
  source: 'local' | 'subscription'
  url: string | null
  visible: number
  synced_at: string | null
  sync_error: string | null
}

export interface EventRow {
  id: number
  calendar_id: number
  uid: string
  title: string
  location: string
  notes: string
  start_at: string
  end_at: string
  all_day: number
  color: string | null
  reminders: string | null
  rrule: string | null
  exdates: string | null
  recurrence_id: string | null
  project_id: number | null
  mac_uid: string | null
  updated_at: string
  deleted_at: string | null
}

const json = <T>(s: string | null, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback
  } catch {
    return fallback
  }
}
const numbers = (s: string | null) => json<unknown[]>(s, []).filter((n): n is number => typeof n === 'number' && n >= 0)
const strings = (s: string | null) => json<unknown[]>(s, []).filter((n): n is string => typeof n === 'string')

const calendarInfo = (r: CalendarRow): CalendarInfo => ({
  id: r.id,
  name: r.name,
  color: r.color,
  source: r.source,
  url: r.url,
  visible: r.visible === 1,
  syncedAt: r.synced_at,
  syncError: r.sync_error
})

// --- Calendriers ---

export function listCalendars(db: DatabaseSync): CalendarInfo[] {
  return (db.prepare('SELECT * FROM calendars WHERE deleted_at IS NULL ORDER BY source, sort, id').all() as unknown as CalendarRow[]).map(calendarInfo)
}

export function getCalendar(db: DatabaseSync, id: number): CalendarInfo | null {
  const r = db.prepare('SELECT * FROM calendars WHERE id = ? AND deleted_at IS NULL').get(id) as unknown as CalendarRow | undefined
  return r ? calendarInfo(r) : null
}

const cleanColor = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : EVENT_COLORS[0].hex)

export function saveCalendar(db: DatabaseSync, c: { id?: number; name: string; color: string; visible?: boolean }, extra?: { source: 'subscription'; url: string }): CalendarInfo {
  const name = c.name.trim() || 'Sans nom'
  if (c.id) {
    db.prepare('UPDATE calendars SET name = ?, color = ?, visible = COALESCE(?, visible) WHERE id = ?').run(name, cleanColor(c.color), c.visible === undefined ? null : c.visible ? 1 : 0, c.id)
    return getCalendar(db, c.id)!
  }
  const sort = (db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM calendars').get() as { n: number }).n
  const id = Number(
    db
      .prepare('INSERT INTO calendars (name, color, source, url, sort) VALUES (?, ?, ?, ?, ?)')
      .run(name, cleanColor(c.color), extra?.source ?? 'local', extra?.url ?? null, sort).lastInsertRowid
  )
  return getCalendar(db, id)!
}

export function setCalendarDeleted(db: DatabaseSync, id: number, deleted: boolean): void {
  db.prepare('UPDATE calendars SET deleted_at = ? WHERE id = ?').run(deleted ? now() : null, id)
}

// Calendrier où vont les rendez-vous créés sans précision (par l'assistant notamment) : le premier des siens.
export function defaultCalendarId(db: DatabaseSync): number {
  const r = db.prepare("SELECT id FROM calendars WHERE source = 'local' AND deleted_at IS NULL ORDER BY sort, id LIMIT 1").get() as { id: number } | undefined
  return r?.id ?? saveCalendar(db, { name: 'Rendez-vous', color: EVENT_COLORS[0].hex }).id
}

function requireLocal(db: DatabaseSync, calendarId: number): void {
  const c = getCalendar(db, calendarId)
  if (!c) throw new Error('Ce calendrier n’existe plus.')
  if (c.source !== 'local') throw new Error('Ce calendrier est un abonnement : il se modifie dans l’application d’origine (Calendrier d’Apple, Google Agenda…).')
}

// --- Évènements ---

// Horaires vérifiés : ISO UTC, ou jour « AAAA-MM-JJ » ; fin après le début.
function cleanTimes(input: Pick<EventInput, 'start' | 'end' | 'allDay'>): { start: string; end: string } {
  if (input.allDay) {
    const start = dayKey(parseDay(input.start))
    let end = dayKey(parseDay(input.end))
    if (end <= start) end = dayKey(new Date(parseDay(start).getTime() + DAY + 3_600_000))
    return { start, end }
  }
  const s = new Date(input.start)
  if (Number.isNaN(s.getTime())) throw new Error('Date de début invalide.')
  let e = new Date(input.end)
  if (Number.isNaN(e.getTime()) || e <= s) e = new Date(s.getTime() + 3_600_000)
  return { start: s.toISOString(), end: e.toISOString() }
}

const cleanReminders = (list: number[]) => [...new Set(list.filter((n) => Number.isInteger(n) && n >= 0 && n <= 40_320))].sort((a, b) => a - b)

export function createEvent(db: DatabaseSync, input: EventInput): number {
  requireLocal(db, input.calendarId)
  const { start, end } = cleanTimes(input)
  return Number(
    db
      .prepare(
        `INSERT INTO calendar_events (calendar_id, uid, title, location, notes, start_at, end_at, all_day, color, reminders, rrule, project_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.calendarId,
        `${randomUUID()}@mdeko`,
        input.title.trim(),
        input.location.trim(),
        input.notes,
        start,
        end,
        input.allDay ? 1 : 0,
        input.color ? cleanColor(input.color) : null,
        JSON.stringify(cleanReminders(input.reminders)),
        rruleFromRepeat(input.repeat),
        input.projectId
      ).lastInsertRowid
  )
}

export function getEventRow(db: DatabaseSync, id: number): EventRow | null {
  return (db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as unknown as EventRow | undefined) ?? null
}

export function updateEvent(db: DatabaseSync, id: number, input: EventInput): void {
  const row = getEventRow(db, id)
  if (!row) throw new Error('Ce rendez-vous n’existe plus.')
  requireLocal(db, row.calendar_id)
  requireLocal(db, input.calendarId)
  const { start, end } = cleanTimes(input)
  // Une répétition importée qu'on ne sait pas afficher (« personnalisée ») est gardée telle quelle.
  const rrule = input.repeat ? rruleFromRepeat(input.repeat) : row.rrule && !repeatFromRrule(row.rrule) ? row.rrule : null
  db.prepare(
    `UPDATE calendar_events SET calendar_id = ?, title = ?, location = ?, notes = ?, start_at = ?, end_at = ?, all_day = ?, color = ?,
       reminders = ?, rrule = ?, project_id = ?, updated_at = ? WHERE id = ?`
  ).run(
    input.calendarId,
    input.title.trim(),
    input.location.trim(),
    input.notes,
    start,
    end,
    input.allDay ? 1 : 0,
    input.color ? cleanColor(input.color) : null,
    JSON.stringify(cleanReminders(input.reminders)),
    rrule,
    input.projectId,
    now(),
    id
  )
}

export function eventSnapshot(db: DatabaseSync, id: number): EventSnapshot | null {
  const r = getEventRow(db, id)
  if (!r) return null
  return {
    id: r.id,
    calendarId: r.calendar_id,
    title: r.title,
    location: r.location,
    notes: r.notes,
    start: r.start_at,
    end: r.end_at,
    allDay: r.all_day === 1,
    color: r.color,
    reminders: numbers(r.reminders),
    repeat: repeatFromRrule(r.rrule),
    projectId: r.project_id,
    rrule: r.rrule,
    exdates: strings(r.exdates)
  }
}

export function restoreSnapshot(db: DatabaseSync, s: EventSnapshot): void {
  db.prepare(
    `UPDATE calendar_events SET calendar_id = ?, title = ?, location = ?, notes = ?, start_at = ?, end_at = ?, all_day = ?, color = ?,
       reminders = ?, rrule = ?, exdates = ?, project_id = ?, deleted_at = NULL, updated_at = ? WHERE id = ?`
  ).run(
    s.calendarId,
    s.title,
    s.location,
    s.notes,
    s.start,
    s.end,
    s.allDay ? 1 : 0,
    s.color,
    JSON.stringify(s.reminders),
    s.rrule,
    s.exdates.length ? JSON.stringify(s.exdates) : null,
    s.projectId,
    now(),
    s.id
  )
}

export function setEventDeleted(db: DatabaseSync, id: number, deleted: boolean): void {
  const row = getEventRow(db, id)
  if (!row) return
  requireLocal(db, row.calendar_id)
  db.prepare('UPDATE calendar_events SET deleted_at = ?, updated_at = ? WHERE id = ?').run(deleted ? now() : null, now(), id)
}

// Une seule date d'une série : ajoutée aux exceptions (ou retirée).
export function skipOccurrence(db: DatabaseSync, id: number, occurrence: string, skip: boolean): void {
  const row = getEventRow(db, id)
  if (!row) return
  requireLocal(db, row.calendar_id)
  const list = strings(row.exdates).filter((x) => x !== occurrence)
  if (skip) list.push(occurrence)
  db.prepare('UPDATE calendar_events SET exdates = ?, updated_at = ? WHERE id = ?').run(list.length ? JSON.stringify(list) : null, now(), id)
}

// Occurrences de la période [from, to[ (ISO), dans les calendriers affichés.
export function eventsBetween(db: DatabaseSync, fromIso: string, toIso: string, opts: { all?: boolean } = {}): EventOccurrence[] {
  const from = new Date(fromIso)
  const to = new Date(toIso)
  // Marge d'un jour : les journées entières sont des dates sans heure.
  const lo = new Date(from.getTime() - DAY).toISOString()
  const hi = new Date(to.getTime() + DAY).toISOString()
  const rows = db
    .prepare(
      `SELECT e.*, c.color AS cal_color, c.source, p.client_title, p.client_name
       FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id LEFT JOIN projects p ON p.id = e.project_id
       WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL ${opts.all ? '' : 'AND c.visible = 1'}
         AND (e.rrule IS NOT NULL OR (e.start_at < ? AND e.end_at > ?))`
    )
    .all(hi, lo) as unknown as (EventRow & { cal_color: string; source: string; client_title: string | null; client_name: string | null })[]

  // Dates modifiées à part dans une série (importées de Google ou d'Apple) : la série ne les montre pas.
  const normalize = (s: string) => (s.length <= 10 ? s : String(new Date(s).getTime()))
  const overridden = new Map<string, Set<string>>()
  for (const r of rows) {
    if (!r.recurrence_id) continue
    const k = `${r.calendar_id}|${r.uid}`
    if (!overridden.has(k)) overridden.set(k, new Set())
    overridden.get(k)!.add(normalize(r.recurrence_id))
  }

  const out: EventOccurrence[] = []
  for (const r of rows) {
    const allDay = r.all_day === 1
    const skip = overridden.get(`${r.calendar_id}|${r.uid}`)
    const list = occurrences({ start: r.start_at, end: r.end_at, allDay, rrule: r.recurrence_id ? null : r.rrule, exdates: strings(r.exdates) }, from, to)
    for (const o of list) {
      if (r.rrule && !r.recurrence_id && skip?.has(normalize(o.start))) continue
      out.push({
        key: `${r.id}@${o.start}`,
        id: r.id,
        calendarId: r.calendar_id,
        title: r.title,
        location: r.location,
        notes: r.notes,
        start: o.start,
        end: o.end,
        allDay,
        color: r.color ?? r.cal_color,
        ownColor: r.color,
        reminders: numbers(r.reminders),
        repeat: r.recurrence_id ? null : repeatFromRrule(r.rrule),
        repeatLabel: r.rrule && !r.recurrence_id && !repeatFromRrule(r.rrule) ? 'Répétition personnalisée' : null,
        occurrence: o.start,
        readOnly: r.source !== 'local',
        projectId: r.project_id,
        projectLabel: r.project_id && r.client_name !== null ? projectTitle(r.client_title, r.client_name ?? '') : null
      })
    }
  }
  const at = (o: EventOccurrence) => (o.allDay ? parseDay(o.start).getTime() : new Date(o.start).getTime())
  return out.sort((a, b) => at(a) - at(b) || Number(b.allDay) - Number(a.allDay) || a.title.localeCompare(b.title, 'fr'))
}

// --- Import, abonnements, export ---

// Import d'un fichier dans un de ses calendriers : un évènement déjà importé (même UID) est mis à jour.
export function importEvents(db: DatabaseSync, calendarId: number, events: IcsEvent[]): number {
  requireLocal(db, calendarId)
  db.exec('BEGIN')
  try {
    for (const e of events) {
      const existing = db
        .prepare('SELECT id FROM calendar_events WHERE calendar_id = ? AND uid = ? AND COALESCE(recurrence_id, \'\') = ? AND deleted_at IS NULL')
        .get(calendarId, e.uid, e.recurrenceId ?? '') as { id: number } | undefined
      if (existing) db.prepare('DELETE FROM calendar_events WHERE id = ?').run(existing.id)
      insertIcs(db, calendarId, e)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return events.length
}

function insertIcs(db: DatabaseSync, calendarId: number, e: IcsEvent): void {
  db.prepare(
    `INSERT INTO calendar_events (calendar_id, uid, title, location, notes, start_at, end_at, all_day, color, reminders, rrule, exdates, recurrence_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    calendarId,
    e.uid,
    e.title,
    e.location,
    e.notes,
    e.start,
    e.end,
    e.allDay ? 1 : 0,
    e.color,
    JSON.stringify(e.reminders),
    e.rrule,
    e.exdates.length ? JSON.stringify(e.exdates) : null,
    e.recurrenceId
  )
}

// Abonnement : le calendrier reprend exactement le contenu du lien. Les rendez-vous copiés depuis Mdeko
// dans le Calendrier du Mac (et revenus par l'abonnement) ne sont pas montrés deux fois.
export function replaceSubscription(db: DatabaseSync, calendarId: number, events: IcsEvent[]): number {
  const mine = new Set(
    (db.prepare('SELECT mac_uid FROM calendar_events WHERE mac_uid IS NOT NULL').all() as { mac_uid: string }[]).map((r) => r.mac_uid)
  )
  const kept = events.filter((e) => !e.uid.endsWith('@mdeko') && !mine.has(e.uid))
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM calendar_events WHERE calendar_id = ?').run(calendarId)
    for (const e of kept) insertIcs(db, calendarId, e)
    db.prepare('UPDATE calendars SET synced_at = ?, sync_error = NULL WHERE id = ?').run(now(), calendarId)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return kept.length
}

export function exportEvents(db: DatabaseSync, calendarIds: number[] | null): (IcsEvent & { updatedAt: string })[] {
  const rows = db
    .prepare('SELECT e.* FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY e.start_at')
    .all() as unknown as EventRow[]
  return rows
    .filter((r) => !calendarIds || calendarIds.includes(r.calendar_id))
    .map((r) => ({
      uid: r.uid,
      title: r.title,
      location: r.location,
      notes: r.notes,
      start: r.start_at,
      end: r.end_at,
      allDay: r.all_day === 1,
      rrule: r.rrule,
      exdates: strings(r.exdates),
      recurrenceId: r.recurrence_id,
      reminders: numbers(r.reminders),
      color: r.color,
      updatedAt: r.updated_at
    }))
}

// --- Assistant ---

export const CALENDAR_TOOLS: ChatTool[] = [
  {
    type: 'function',
    function: {
      name: 'add_event',
      description: 'Ajoute un rendez-vous ou un évènement au calendrier de Mélanie.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Titre court, ex. « RDV Mme Durand – métré salon ».' },
          start: { type: 'string', description: 'Début, heure de Paris : « AAAA-MM-JJTHH:MM », ou « AAAA-MM-JJ » pour une journée entière.' },
          end: { type: 'string', description: 'Fin, même format. Facultatif (1 heure par défaut, ou la journée).' },
          all_day: { type: 'boolean', description: 'Journée entière (sans heure).' },
          location: { type: 'string', description: 'Lieu ou adresse, facultatif.' },
          notes: { type: 'string', description: 'Notes, facultatif.' },
          reminder_minutes: {
            type: 'array',
            items: { type: 'integer' },
            description: 'Rappels en minutes avant le début (ex. [60, 1440]). Journée entière : minutes avant 9 h le jour même (0 = le jour même à 9 h, 1440 = la veille à 9 h).'
          },
          repeat: { type: 'string', enum: REPEATS.map((r) => r.value), description: 'Répétition, facultatif.' },
          color: { type: 'string', enum: EVENT_COLORS.map((c) => c.name), description: 'Couleur, facultatif.' }
        },
        required: ['title', 'start']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_events',
      description: 'Liste les rendez-vous du calendrier entre deux dates (avec leur numéro, pour les modifier).',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Premier jour, « AAAA-MM-JJ ».' },
          to: { type: 'string', description: 'Dernier jour inclus, « AAAA-MM-JJ ».' }
        },
        required: ['from', 'to']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_event',
      description: 'Modifie un rendez-vous existant (numéro donné par list_events) : seuls les champs fournis changent.',
      parameters: {
        type: 'object',
        properties: {
          event_id: { type: 'integer' },
          title: { type: 'string' },
          start: { type: 'string', description: '« AAAA-MM-JJTHH:MM » ou « AAAA-MM-JJ ».' },
          end: { type: 'string' },
          location: { type: 'string' },
          notes: { type: 'string' },
          reminder_minutes: { type: 'array', items: { type: 'integer' } },
          color: { type: 'string', enum: EVENT_COLORS.map((c) => c.name) }
        },
        required: ['event_id']
      }
    }
  }
]

// « 2026-12-03T14:00 » ou « 2026-12-03 » (heure de l'ordinateur) → valeur enregistrée.
function localValue(s: string, allDay: boolean): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(s.trim())
  if (!m) throw new Error(`date illisible : ${s}`)
  const [, y, mo, d, h, mi] = m
  if (allDay) return `${y}-${mo}-${d}`
  return new Date(+y, +mo - 1, +d, +(h ?? 9), +(mi ?? 0)).toISOString()
}

export const describeOccurrence = (o: Pick<EventOccurrence, 'title' | 'start' | 'end' | 'allDay' | 'location'>): string => {
  const start = o.allDay ? parseDay(o.start) : new Date(o.start)
  const day = start.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
  const time = (d: Date) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const when = o.allDay ? `${day} (journée entière)` : `${day}, ${time(start)}–${time(new Date(o.end))}`
  return `« ${o.title || 'Sans titre'} », ${when}${o.location ? `, ${o.location}` : ''}`
}

// Exécute un outil du calendrier demandé par l'assistant ; renvoie le texte pour le modèle, le résumé pour
// Mélanie et les évènements touchés.
export function runCalendarTool(
  db: DatabaseSync,
  name: string,
  args: Record<string, unknown>,
  projectId: number | null
): { result: string; note: string | null; changed: number[] } | null {
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const reminders = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : null)
  if (name === 'add_event') {
    const startText = text(args.start)
    const allDay = args.all_day === true || /^\d{4}-\d{2}-\d{2}$/.test(startText.trim())
    const start = localValue(startText, allDay)
    const end = args.end
      ? localValue(text(args.end), allDay)
      : allDay
        ? dayKey(new Date(parseDay(start).getTime() + DAY + 3_600_000))
        : new Date(new Date(start).getTime() + 3_600_000).toISOString()
    // Fin d'une journée entière donnée comme dernier jour inclus : on passe au lendemain.
    const endValue = allDay && args.end ? dayKey(new Date(parseDay(end).getTime() + DAY + 3_600_000)) : end
    const input: EventInput = {
      calendarId: defaultCalendarId(db),
      title: text(args.title).trim() || 'Rendez-vous',
      location: text(args.location),
      notes: text(args.notes),
      start,
      end: endValue,
      allDay,
      color: colorByName(text(args.color)),
      reminders: reminders(args.reminder_minutes) ?? (allDay ? [] : [60]),
      repeat: (REPEATS.some((r) => r.value === args.repeat) ? args.repeat : null) as Repeat | null,
      projectId
    }
    const id = createEvent(db, input)
    const summary = describeOccurrence({ ...input, start: input.start, end: input.end })
    return { result: `Ajouté (rendez-vous n° ${id}) : ${summary}.`, note: `Ajouté au calendrier : ${summary}`, changed: [id] }
  }
  if (name === 'list_events') {
    const from = parseDay(text(args.from) || dayKey(new Date()))
    const to = new Date(parseDay(text(args.to) || text(args.from) || dayKey(new Date())).getTime() + DAY + 3_600_000)
    const list = eventsBetween(db, from.toISOString(), new Date(to.getFullYear(), to.getMonth(), to.getDate()).toISOString(), { all: true })
    if (!list.length) return { result: 'Aucun rendez-vous sur cette période.', note: null, changed: [] }
    return {
      result: list
        .slice(0, 80)
        .map((o) => `- n° ${o.id}${o.readOnly ? ' (calendrier abonné, non modifiable)' : ''} : ${describeOccurrence(o)}${o.projectLabel ? ` [projet ${o.projectLabel}]` : ''}`)
        .join('\n'),
      note: null,
      changed: []
    }
  }
  if (name === 'update_event') {
    const id = Number(args.event_id)
    const s = eventSnapshot(db, id)
    if (!s) return { result: 'Ce rendez-vous n’existe pas.', note: null, changed: [] }
    const allDay = s.allDay
    const input: EventInput = { ...s }
    if (typeof args.title === 'string') input.title = args.title
    if (typeof args.location === 'string') input.location = args.location
    if (typeof args.notes === 'string') input.notes = args.notes
    if (typeof args.color === 'string') input.color = colorByName(args.color) ?? input.color
    const r = reminders(args.reminder_minutes)
    if (r) input.reminders = r
    if (typeof args.start === 'string') {
      // Même durée si seule l'heure de début change.
      const duration = (allDay ? parseDay(s.end).getTime() - parseDay(s.start).getTime() : new Date(s.end).getTime() - new Date(s.start).getTime())
      input.start = localValue(args.start, allDay)
      input.end = allDay
        ? dayKey(new Date(parseDay(input.start).getTime() + duration + 3_600_000))
        : new Date(new Date(input.start).getTime() + duration).toISOString()
    }
    if (typeof args.end === 'string') input.end = allDay ? dayKey(new Date(parseDay(localValue(args.end, true)).getTime() + DAY + 3_600_000)) : localValue(args.end, false)
    updateEvent(db, id, input)
    const summary = describeOccurrence(input)
    return { result: `Modifié : ${summary}.`, note: `Calendrier modifié : ${summary}`, changed: [id] }
  }
  return null
}
