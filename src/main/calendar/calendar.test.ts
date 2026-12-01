import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { dayKey } from '@shared/calendar'
import { migrate, openDatabase } from '../db/database'
import { parseDuration, parseIcs, writeIcs, zonedToUtc } from './ics'
import { expand, occurrences } from './recur'
import {
  createEvent,
  defaultCalendarId,
  eventsBetween,
  importEvents,
  replaceSubscription,
  runCalendarTool,
  saveCalendar,
  skipOccurrence,
  updateEvent
} from './store'

const ICS = `BEGIN:VCALENDAR\r
VERSION:2.0\r
X-WR-CALNAME:Agenda pro\r
BEGIN:VTIMEZONE\r
TZID:Europe/Paris\r
BEGIN:STANDARD\r
DTSTART:19701025T030000\r
TZOFFSETFROM:+0200\r
TZOFFSETTO:+0100\r
END:STANDARD\r
END:VTIMEZONE\r
BEGIN:VEVENT\r
UID:abc-1@google.com\r
DTSTART;TZID=Europe/Paris:20261203T140000\r
DTEND;TZID=Europe/Paris:20261203T153000\r
SUMMARY:RDV Mme Durand\\, métré\r
LOCATION:12 rue des Lilas\\nParis\r
DESCRIPTION:Apporter les échantillons de tissu pour le canapé du salon et les rid\r
 eaux de la chambre\r
BEGIN:VALARM\r
ACTION:DISPLAY\r
TRIGGER:-PT30M\r
END:VALARM\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:abc-2\r
DTSTART;VALUE=DATE:20261224\r
DTEND;VALUE=DATE:20261225\r
SUMMARY:Réveillon\r
BEGIN:VALARM\r
TRIGGER:-PT15H\r
END:VALARM\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:abc-3\r
DTSTART:20261207T090000Z\r
DURATION:PT2H\r
RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4\r
EXDATE:20261209T090000Z\r
SUMMARY:Chantier\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:abc-4\r
STATUS:CANCELLED\r
DTSTART:20261207T090000Z\r
SUMMARY:Annulé\r
END:VEVENT\r
END:VCALENDAR\r
`

describe('format iCal', () => {
  it('lit les évènements, fuseaux, alarmes et répétitions', () => {
    const { name, events } = parseIcs(ICS)
    expect(name).toBe('Agenda pro')
    expect(events).toHaveLength(3)
    const [rdv, noel, chantier] = events
    expect(rdv.title).toBe('RDV Mme Durand, métré')
    expect(rdv.location).toBe('12 rue des Lilas\nParis')
    expect(rdv.notes).toContain('les rideaux de la chambre')
    expect(rdv.start).toBe('2026-12-03T13:00:00.000Z') // 14 h à Paris en hiver
    expect(rdv.end).toBe('2026-12-03T14:30:00.000Z')
    expect(rdv.reminders).toEqual([30])
    expect(noel).toMatchObject({ allDay: true, start: '2026-12-24', end: '2026-12-25', reminders: [1440] })
    expect(chantier.end).toBe('2026-12-07T11:00:00.000Z')
    expect(chantier.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4')
    expect(chantier.exdates).toEqual(['2026-12-09T09:00:00.000Z'])
  })

  it('passe à l’heure d’été', () => {
    expect(zonedToUtc(2026, 7, 1, 10, 0, 0, 'Europe/Paris').toISOString()).toBe('2026-07-01T08:00:00.000Z')
    expect(zonedToUtc(2026, 7, 1, 10, 0, 0, 'Romance Standard Time').toISOString()).toBe('2026-07-01T08:00:00.000Z')
  })

  it('lit les durées', () => {
    expect(parseDuration('-PT15M')).toBe(-15)
    expect(parseDuration('-P1DT2H')).toBe(-1560)
    expect(parseDuration('PT9H')).toBe(540)
  })

  it('réécrit ce qu’il a lu', () => {
    const { events } = parseIcs(ICS)
    const again = parseIcs(writeIcs('Mdeko', events)).events
    expect(again.map((e) => [e.title, e.start, e.end, e.allDay, e.reminders, e.rrule, e.exdates, e.location])).toEqual(
      events.map((e) => [e.title, e.start, e.end, e.allDay, e.reminders, e.rrule, e.exdates, e.location])
    )
  })
})

describe('répétitions', () => {
  it('chaque semaine, lundi et mercredi, 4 fois', () => {
    const start = new Date(2026, 11, 7, 10, 0)
    const list = expand(start, 3_600_000, 'FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4', new Date(2026, 11, 1), new Date(2027, 1, 1))
    expect(list.map(dayKey)).toEqual(['2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16'])
  })

  it('le dernier vendredi du mois, et garde l’heure après le changement d’heure', () => {
    const start = new Date(2026, 0, 30, 10, 0)
    const list = expand(start, 3_600_000, 'FREQ=MONTHLY;BYDAY=-1FR', new Date(2026, 0, 1), new Date(2026, 4, 1))
    expect(list.map(dayKey)).toEqual(['2026-01-30', '2026-02-27', '2026-03-27', '2026-04-24'])
    expect(list.every((d) => d.getHours() === 10)).toBe(true)
  })

  it('un 31 du mois saute les mois plus courts ; jusqu’à une date', () => {
    const list = expand(new Date(2026, 0, 31, 9), 0, 'FREQ=MONTHLY;UNTIL=20260601T000000Z', new Date(2026, 0, 1), new Date(2027, 0, 1))
    expect(list.map(dayKey)).toEqual(['2026-01-31', '2026-03-31', '2026-05-31'])
  })

  it('retire les dates supprimées et les journées entières', () => {
    const list = occurrences({ start: '2026-12-01', end: '2026-12-02', allDay: true, rrule: 'FREQ=DAILY;INTERVAL=2', exdates: ['2026-12-03'] }, new Date(2026, 11, 1), new Date(2026, 11, 8))
    expect(list.map((o) => o.start)).toEqual(['2026-12-01', '2026-12-05', '2026-12-07'])
    expect(list[0].end).toBe('2026-12-02')
  })
})

describe('calendrier dans la base', () => {
  let db: DatabaseSync
  beforeEach(() => {
    db = openDatabase(':memory:')
    migrate(db)
  })

  const range = (a: Date, b: Date) => [a.toISOString(), b.toISOString()] as const

  it('crée, modifie et répète un rendez-vous', () => {
    const calendarId = defaultCalendarId(db)
    const id = createEvent(db, {
      calendarId,
      title: ' Pose cuisine ',
      location: '',
      notes: '',
      start: new Date(2026, 11, 2, 9).toISOString(),
      end: new Date(2026, 11, 2, 8).toISOString(), // fin avant le début : 1 heure
      allDay: false,
      color: '#ff3b30',
      reminders: [15, 15, -3],
      repeat: null,
      projectId: null
    })
    let list = eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2026, 11, 31)))
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ title: 'Pose cuisine', color: '#FF3B30', reminders: [15], readOnly: false })
    expect(new Date(list[0].end).getTime() - new Date(list[0].start).getTime()).toBe(3_600_000)

    updateEvent(db, id, { ...list[0], repeat: 'weekly' })
    list = eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2026, 11, 31)))
    expect(list.map((o) => dayKey(new Date(o.start)))).toEqual(['2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23', '2026-12-30'])
    skipOccurrence(db, id, list[1].occurrence, true)
    expect(eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2026, 11, 31)))).toHaveLength(4)
  })

  it('cache les calendriers masqués et refuse de modifier un abonnement', () => {
    const sub = saveCalendar(db, { name: 'Google', color: '#007aff' }, { source: 'subscription', url: 'https://exemple.fr/a.ics' })
    replaceSubscription(db, sub.id, parseIcs(ICS).events)
    const all = eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2027, 0, 1)))
    expect(all.filter((o) => o.calendarId === sub.id).length).toBeGreaterThan(3)
    expect(all.every((o) => o.readOnly)).toBe(true)
    expect(() => importEvents(db, sub.id, [])).toThrow(/abonnement/)
    saveCalendar(db, { id: sub.id, name: 'Google', color: '#007aff', visible: false })
    expect(eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2027, 0, 1)))).toHaveLength(0)
  })

  it('n’importe pas deux fois le même fichier', () => {
    const id = defaultCalendarId(db)
    importEvents(db, id, parseIcs(ICS).events)
    importEvents(db, id, parseIcs(ICS).events)
    expect((db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE deleted_at IS NULL').get() as { n: number }).n).toBe(3)
  })

  it('l’assistant ajoute, liste et déplace un rendez-vous', () => {
    const added = runCalendarTool(db, 'add_event', { title: 'RDV Mme Durand', start: '2026-12-03T14:00', location: 'Paris', color: 'Vert' }, null)!
    expect(added.note).toContain('RDV Mme Durand')
    const [id] = added.changed
    const listed = runCalendarTool(db, 'list_events', { from: '2026-12-03', to: '2026-12-03' }, null)!
    expect(listed.result).toContain(`n° ${id}`)
    runCalendarTool(db, 'update_event', { event_id: id, start: '2026-12-04T16:30' }, null)
    const [o] = eventsBetween(db, ...range(new Date(2026, 11, 1), new Date(2026, 11, 31)))
    expect(new Date(o.start).getTime()).toBe(new Date(2026, 11, 4, 16, 30).getTime())
    expect(new Date(o.end).getTime()).toBe(new Date(2026, 11, 4, 17, 30).getTime())
    expect(o.color).toBe('#34C759')
    expect(o.reminders).toEqual([60])

    const day = runCalendarTool(db, 'add_event', { title: 'Salon Maison & Objet', start: '2027-01-15', end: '2027-01-17' }, null)!
    const salon = eventsBetween(db, ...range(new Date(2027, 0, 1), new Date(2027, 1, 1)))[0]
    expect(day.changed).toHaveLength(1)
    expect(salon).toMatchObject({ allDay: true, start: '2027-01-15', end: '2027-01-18' })
  })
})
