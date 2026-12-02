import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { dayKey, parseDay, toLocal, type CalendarInfo, type EventInput, type EventOccurrence } from '@shared/calendar'
import type { ProjectSummary } from '@shared/projects'
import { useApp, useUndoHandler } from '../app-context'
import { CalendarSheet, EventInspector, PhoneSheet, SubscribeSheet } from '../components/calendar/CalendarPanels'
import { DictationButton } from '../components/DictationButton'
import { Icon } from '../components/Icon'
import { useRestartGuard } from '../lib/restart-guard'

// Calendrier façon Calendrier d'Apple : jour, semaine, mois ; glisser pour créer, déplacer ou allonger un
// rendez-vous ; panneau de droite pour le modifier (tout s'enregistre au fil de la saisie, ⌘Z annule).

type Mode = 'day' | 'week' | 'month'
const HOUR_H = 48
const SNAP_MIN = 15
const DAY = 86_400_000
const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7))
const sameDay = (a: Date, b: Date) => dayKey(a) === dayKey(b)
const time = (d: Date) => `${d.getHours()} h${d.getMinutes() ? ` ${String(d.getMinutes()).padStart(2, '0')}` : ''}`
const WEEKDAYS = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.']
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const occStart = (o: EventOccurrence) => toLocal(o.start, o.allDay)
const occEnd = (o: EventOccurrence) => toLocal(o.end, o.allDay)

function rangeOf(mode: Mode, cursor: Date): { from: Date; to: Date; days: Date[] } {
  let from: Date
  let count: number
  if (mode === 'day') {
    from = startOfDay(cursor)
    count = 1
  } else if (mode === 'week') {
    from = startOfWeek(cursor)
    count = 7
  } else {
    from = startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1))
    count = 42
  }
  const days = Array.from({ length: count }, (_, i) => addDays(from, i))
  return { from, to: addDays(from, count), days }
}

// Annulation propre au calendrier (⌘Z ou « Annuler » du bandeau).
interface UndoEntry {
  label: string
  run(): Promise<void>
}

export function CalendarView({ openDay }: { openDay: { day: string; n: number } | null }) {
  const { notify } = useApp()
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('calendar-mode') as Mode | null) ?? 'week')
  const [cursor, setCursor] = useState(() => startOfDay(new Date()))
  const [calendars, setCalendars] = useState<CalendarInfo[]>([])
  const [events, setEvents] = useState<EventOccurrence[]>([])
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [focusTitle, setFocusTitle] = useState(0)
  const [sheet, setSheet] = useState<'subscribe' | 'phone' | { calendar: CalendarInfo | null } | null>(null)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const undoStack = useRef<UndoEntry[]>([])

  const range = useMemo(() => rangeOf(mode, cursor), [mode, cursor])
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => localStorage.setItem('calendar-mode', mode), [mode])
  useEffect(() => window.mdeko.onCalendarChanged(reload), [reload])
  useEffect(() => {
    void window.mdeko.calendar.calendars().then(setCalendars)
    void window.mdeko.calendar.events(range.from.toISOString(), range.to.toISOString()).then(setEvents)
  }, [range, version])
  useEffect(() => {
    void window.mdeko.projects.list().then(setProjects)
  }, [])
  // Clic sur une notification de rappel : le jour du rendez-vous.
  useEffect(() => {
    if (openDay) {
      setCursor(parseDay(openDay.day))
      if (mode === 'month') setMode('week')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDay])

  const selectedEvent = events.find((e) => e.key === selected) ?? null
  // Après un déplacement, la clé d'une occurrence change : on garde la sélection sur le même évènement.
  useEffect(() => {
    if (selected && !selectedEvent) {
      const id = Number(selected.split('@')[0])
      const same = events.find((e) => e.id === id)
      if (same) setSelected(same.key)
    }
  }, [events, selected, selectedEvent])

  const pushUndo = (entry: UndoEntry) => {
    undoStack.current.push(entry)
    if (undoStack.current.length > 50) undoStack.current.shift()
  }
  const runUndo = async () => {
    const entry = undoStack.current.pop()
    if (!entry) return false
    await entry.run()
    reload()
    notify(`Annulé : ${entry.label}`)
    return true
  }
  useUndoHandler(() => {
    if (!undoStack.current.length) return false
    void runUndo()
    return true
  })

  // --- Modifications ---

  const create = async (input: Omit<EventInput, 'calendarId' | 'title' | 'location' | 'notes' | 'color' | 'reminders' | 'repeat' | 'projectId'> & Partial<EventInput>) => {
    setError(null)
    const calendarId = input.calendarId ?? calendars.find((c) => c.source === 'local' && c.visible)?.id ?? calendars.find((c) => c.source === 'local')?.id
    if (!calendarId) return
    try {
      const id = await window.mdeko.calendar.createEvent({
        calendarId,
        title: '',
        location: '',
        notes: '',
        color: null,
        reminders: input.allDay ? [] : [60],
        repeat: null,
        projectId: null,
        ...input
      })
      pushUndo({ label: 'nouveau rendez-vous', run: () => window.mdeko.calendar.deleteEvent(id) })
      const list = await window.mdeko.calendar.events(range.from.toISOString(), range.to.toISOString())
      setEvents(list)
      setSelected(list.find((e) => e.id === id)?.key ?? null)
      setFocusTitle((n) => n + 1)
    } catch (e) {
      setError(cleanError(e))
    }
  }

  // Enregistre une occurrence modifiée. Pour un évènement répété, le décalage s'applique à toute la série.
  const save = async (o: EventOccurrence, change: Partial<EventInput>, label = 'modification') => {
    setError(null)
    const before = await window.mdeko.calendar.snapshot(o.id)
    if (!before) return
    const allDay = change.allDay ?? o.allDay
    let start = change.start ?? o.start
    let end = change.end ?? o.end
    if (o.repeat || o.repeatLabel) {
      const shift = (allDay ? parseDay(start).getTime() : new Date(start).getTime()) - (o.allDay ? parseDay(o.occurrence).getTime() : new Date(o.occurrence).getTime())
      const length = (allDay ? parseDay(end).getTime() : new Date(end).getTime()) - (allDay ? parseDay(start).getTime() : new Date(start).getTime())
      const base = toLocal(before.start, before.allDay).getTime() + shift
      start = allDay ? dayKey(new Date(base + 3_600_000)) : new Date(base).toISOString()
      end = allDay ? dayKey(new Date(parseDay(start).getTime() + length + 3_600_000)) : new Date(base + length).toISOString()
    }
    const input: EventInput = {
      calendarId: before.calendarId,
      title: before.title,
      location: before.location,
      notes: before.notes,
      color: before.color,
      reminders: before.reminders,
      repeat: before.repeat,
      projectId: before.projectId,
      ...change,
      allDay,
      start,
      end
    }
    try {
      await window.mdeko.calendar.updateEvent(o.id, input)
      pushUndo({ label, run: () => window.mdeko.calendar.restoreSnapshot(before) })
      reload()
    } catch (e) {
      setError(cleanError(e))
    }
  }

  const remove = async (o: EventOccurrence, only: boolean) => {
    if (only) {
      await window.mdeko.calendar.skipOccurrence(o.id, o.occurrence, true)
      pushUndo({ label: 'suppression', run: () => window.mdeko.calendar.skipOccurrence(o.id, o.occurrence, false) })
    } else {
      await window.mdeko.calendar.deleteEvent(o.id)
      pushUndo({ label: 'suppression', run: () => window.mdeko.calendar.restoreEvent(o.id) })
    }
    setSelected(null)
    reload()
    notify(`« ${o.title || 'Nouvel évènement'} » supprimé`, () => void runUndo())
  }

  const askRemove = async (o: EventOccurrence) => {
    if (o.readOnly) return
    const ok = await window.mdeko.confirm(`Supprimer « ${o.title || 'Nouvel évènement'} » ?`, o.repeat || o.repeatLabel ? 'Toutes les dates de ce rendez-vous répété seront supprimées.' : 'Le rendez-vous sera retiré du calendrier.', 'Supprimer')
    if (ok) await remove(o, false)
  }

  // Clavier : Suppr efface le rendez-vous choisi, Échap le désélectionne, flèches pour changer de période.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement | null)?.isContentEditable) return
      if (document.querySelector('.sheet-backdrop')) return
      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedEvent) {
        e.preventDefault()
        void askRemove(selectedEvent)
      } else if (e.key === 'Escape') setSelected(null)
      else if (e.key === 'ArrowLeft' && !selectedEvent) move(-1)
      else if (e.key === 'ArrowRight' && !selectedEvent) move(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const move = (dir: number) =>
    setCursor((c) => (mode === 'day' ? addDays(c, dir) : mode === 'week' ? addDays(c, dir * 7) : new Date(c.getFullYear(), c.getMonth() + dir, 1)))

  const title =
    mode === 'day'
      ? capital(cursor.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
      : mode === 'month'
        ? capital(cursor.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))
        : (() => {
            const a = range.days[0]
            const b = range.days[6]
            return a.getMonth() === b.getMonth()
              ? capital(a.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))
              : `${capital(a.toLocaleDateString('fr-FR', { month: 'short' }))} – ${b.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}`
          })()

  const colorOf = (o: EventOccurrence) => o.color
  const writable = calendars.filter((c) => c.source === 'local')

  // Glisser un fichier .ics sur le calendrier : importé dans un nouveau calendrier.
  const [dropping, setDropping] = useState(false)
  const importFile = async (path: string | null) => {
    setError(null)
    try {
      const res = await window.mdeko.calendar.importFile(path, null)
      if (res) notify(`${res.count} rendez-vous importés`)
      reload()
    } catch (e) {
      setError(cleanError(e))
    }
  }

  return (
    <div
      className={`calendar${dropping ? ' is-dropping' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDropping(false)
        const file = [...e.dataTransfer.files].find((f) => /\.ics$/i.test(f.name))
        if (file) void importFile(window.mdeko.pathForFile(file))
        else setError('Seuls les fichiers de calendrier (.ics) peuvent être glissés ici.')
      }}
    >
      <header className="toolbar calendar-toolbar">
        <h1 className="toolbar-title">Calendrier</h1>
        <div className="calendar-modes" role="tablist">
          {(['day', 'week', 'month'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'is-active' : ''} onClick={() => setMode(m)}>
              {m === 'day' ? 'Jour' : m === 'week' ? 'Semaine' : 'Mois'}
            </button>
          ))}
        </div>
        <div className="toolbar-items">
          <div className="calendar-nav">
            <button type="button" className="button button-icon" onClick={() => move(-1)} aria-label="Précédent">
              <Icon name="chevronLeft" />
            </button>
            <button type="button" className="button" onClick={() => setCursor(startOfDay(new Date()))}>
              Aujourd’hui
            </button>
            <button type="button" className="button button-icon" onClick={() => move(1)} aria-label="Suivant">
              <Icon name="chevronRight" />
            </button>
          </div>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              const base = mode === 'month' ? (sameDay(cursor, new Date()) || cursor.getMonth() !== new Date().getMonth() ? cursor : new Date()) : cursor
              const start = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.min(18, Math.max(9, new Date().getHours() + 1)))
              void create({ start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), allDay: false })
            }}
          >
            <Icon name="plus" size={14} />
            Nouveau rendez-vous
          </button>
        </div>
      </header>

      <div className="calendar-body">
        <aside className="calendar-side">
          <MiniMonth
            cursor={cursor}
            events={events}
            onPick={(d) => {
              setCursor(d)
              if (mode === 'month') setMode('day')
            }}
          />
          <CalendarList
            calendars={calendars}
            onToggle={async (c) => {
              await window.mdeko.calendar.saveCalendar({ ...c, visible: !c.visible })
              reload()
            }}
            onEdit={(c) => setSheet({ calendar: c })}
            onSync={async (c) => {
              await window.mdeko.calendar.sync(c.id)
              reload()
            }}
          />
          <div className="calendar-side-actions">
            <button type="button" className="button button-plain" onClick={() => setSheet({ calendar: null })}>
              <Icon name="plus" size={13} />
              Nouveau calendrier
            </button>
            <button type="button" className="button button-plain" onClick={() => setSheet('subscribe')}>
              <Icon name="refresh" size={13} />
              Ajouter Apple, Google…
            </button>
            <button type="button" className="button button-plain" onClick={() => void importFile(null)}>
              <Icon name="folder" size={13} />
              Importer un fichier…
            </button>
            <button type="button" className="button button-plain" onClick={() => setSheet('phone')}>
              <Icon name="phone" size={13} />
              Sur mon iPhone
            </button>
          </div>
        </aside>

        <section className="calendar-main">
          <h2 className="calendar-period">{title}</h2>
          <QuickAdd
            onDone={async (ids) => {
              if (!ids.length) return
              const all = await window.mdeko.calendar.events(new Date(Date.now() - 400 * DAY).toISOString(), new Date(Date.now() + 800 * DAY).toISOString())
              const first = all.find((e) => e.id === ids[0])
              if (first) {
                setCursor(startOfDay(occStart(first)))
                if (mode === 'month' && !first.allDay) setMode('week')
                setSelected(first.key)
              }
              reload()
            }}
          />
          {error && (
            <p className="editor-error calendar-error" onClick={() => setError(null)}>
              {error}
            </p>
          )}
          {mode === 'month' ? (
            <MonthGrid
              cursor={cursor}
              days={range.days}
              events={events}
              selected={selected}
              colorOf={colorOf}
              onSelect={setSelected}
              onOpenDay={(d) => {
                setCursor(d)
                setMode('day')
              }}
              onCreate={(d) => {
                const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9)
                void create({ start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), allDay: false })
              }}
              onMove={(o, d) => {
                const shift = startOfDay(d).getTime() - startOfDay(occStart(o)).getTime()
                if (!shift) return
                const s = new Date(occStart(o).getTime() + shift)
                const e = new Date(occEnd(o).getTime() + shift)
                void save(o, o.allDay ? { start: dayKey(s), end: dayKey(new Date(e.getTime() + 3_600_000)) } : { start: s.toISOString(), end: e.toISOString() }, 'déplacement')
              }}
            />
          ) : (
            <TimeGrid
              days={range.days}
              events={events}
              selected={selected}
              colorOf={colorOf}
              onSelect={setSelected}
              onCreate={(start, end, allDay) =>
                void create(allDay ? { start: dayKey(start), end: dayKey(addDays(start, 1)), allDay: true } : { start: start.toISOString(), end: end.toISOString(), allDay: false })
              }
              onChange={(o, start, end) => void save(o, { start: start.toISOString(), end: end.toISOString(), allDay: false }, 'déplacement')}
              onOpenDay={(d) => {
                setCursor(d)
                setMode('day')
              }}
            />
          )}
        </section>

        {selectedEvent && (
          <EventInspector
            key={selectedEvent.id}
            event={selectedEvent}
            calendars={writable}
            allCalendars={calendars}
            projects={projects}
            focusTitle={focusTitle}
            onSave={(change, label) => save(selectedEvent, change, label)}
            onDelete={(only) => (only ? void remove(selectedEvent, true) : void askRemove(selectedEvent))}
            onClose={() => setSelected(null)}
          />
        )}
      </div>

      {sheet === 'subscribe' && <SubscribeSheet onClose={() => setSheet(null)} onDone={reload} />}
      {sheet === 'phone' && <PhoneSheet calendars={calendars} onClose={() => setSheet(null)} />}
      {sheet && typeof sheet === 'object' && (
        <CalendarSheet
          calendar={sheet.calendar}
          onClose={() => setSheet(null)}
          onDeleted={(c) => {
            pushUndo({ label: `calendrier « ${c.name} »`, run: () => window.mdeko.calendar.restoreCalendar(c.id) })
            notify(`Calendrier « ${c.name} » supprimé`, () => void runUndo())
          }}
          onDone={reload}
        />
      )}
    </div>
  )
}

// --- Phrase libre ou dictée : l'assistant crée le rendez-vous ---

function QuickAdd({ onDone }: { onDone(ids: number[]): void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState<{ text: string; error: boolean } | null>(null)
  const beforeDictation = useRef<string | null>(null) // texte du champ avant la dictée (remis si elle est annulée)
  useRestartGuard(busy || !!text.trim()) // un rendez-vous tapé mais pas encore ajouté
  const submit = async (value = text) => {
    if (!value.trim() || busy) return
    setBusy(true)
    setReply(null)
    try {
      const res = await window.mdeko.calendar.quickAdd(value)
      setReply({ text: res.reply || (res.created.length ? 'C’est noté.' : 'Je n’ai rien ajouté.'), error: !res.created.length })
      if (res.created.length) setText('')
      onDone(res.created)
    } catch (e) {
      setReply({ text: cleanError(e), error: true })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="calendar-quick">
      <div className="calendar-quick-box">
        <Icon name="sparkle" size={16} />
        <input
          value={text}
          disabled={busy}
          readOnly={beforeDictation.current !== null}
          placeholder="Dites ou écrivez un rendez-vous : « Pose des rideaux chez Mme Durand jeudi à 14 h »"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit()
          }}
        />
        <DictationButton
          disabled={busy}
          onError={(m) => setReply(m ? { text: m, error: true } : null)}
          onLive={(t) => {
            if (beforeDictation.current === null) {
              if (t === null) return
              beforeDictation.current = text
            }
            setText(t ?? beforeDictation.current)
            if (t === null) beforeDictation.current = null
          }}
          onText={(t) => {
            beforeDictation.current = null
            setText(t)
            void submit(t)
          }}
        />
        <button type="button" className="button button-primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
          {busy ? 'Un instant…' : 'Ajouter'}
        </button>
      </div>
      {reply && <p className={`calendar-quick-reply${reply.error ? ' is-error' : ''}`}>{reply.text}</p>}
    </div>
  )
}

// --- Petit calendrier du mois ---

function MiniMonth({ cursor, events, onPick }: { cursor: Date; events: EventOccurrence[]; onPick(d: Date): void }) {
  const [month, setMonth] = useState(new Date(cursor.getFullYear(), cursor.getMonth(), 1))
  useEffect(() => setMonth(new Date(cursor.getFullYear(), cursor.getMonth(), 1)), [cursor])
  const days = Array.from({ length: 42 }, (_, i) => addDays(startOfWeek(month), i))
  const busy = new Set(events.map((e) => dayKey(occStart(e))))
  const today = new Date()
  return (
    <div className="mini-month">
      <div className="mini-month-head">
        <strong>{capital(month.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))}</strong>
        <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Mois précédent">
          <Icon name="chevronLeft" size={13} />
        </button>
        <button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Mois suivant">
          <Icon name="chevronRight" size={13} />
        </button>
      </div>
      <div className="mini-month-grid">
        {WEEKDAYS.map((w) => (
          <span key={w} className="mini-month-weekday">
            {w.charAt(0).toUpperCase()}
          </span>
        ))}
        {days.map((d) => (
          <button
            key={dayKey(d)}
            type="button"
            className={[
              d.getMonth() !== month.getMonth() && 'is-other',
              sameDay(d, today) && 'is-today',
              sameDay(d, cursor) && 'is-cursor',
              busy.has(dayKey(d)) && 'has-events'
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => onPick(d)}
          >
            {d.getDate()}
          </button>
        ))}
      </div>
    </div>
  )
}

function CalendarList({
  calendars,
  onToggle,
  onEdit,
  onSync
}: {
  calendars: CalendarInfo[]
  onToggle(c: CalendarInfo): void
  onEdit(c: CalendarInfo): void
  onSync(c: CalendarInfo): void
}) {
  const group = (title: string, list: CalendarInfo[]) =>
    list.length > 0 && (
      <div className="calendar-list">
        <h4>{title}</h4>
        {list.map((c) => (
          <div key={c.id} className="calendar-list-row">
            <label>
              <input type="checkbox" checked={c.visible} onChange={() => onToggle(c)} style={{ accentColor: c.color }} />
              <span className="calendar-list-name">{c.name}</span>
            </label>
            {c.source === 'subscription' && (
              <button type="button" className="assistant-icon" title="Mettre à jour maintenant" onClick={() => onSync(c)}>
                <Icon name="refresh" size={13} />
              </button>
            )}
            <button type="button" className="assistant-icon" title="Modifier" onClick={() => onEdit(c)}>
              <Icon name="pencil" size={13} />
            </button>
            {c.syncError && <p className="calendar-list-error">{c.syncError}</p>}
          </div>
        ))}
      </div>
    )
  return (
    <>
      {group('Mes calendriers', calendars.filter((c) => c.source === 'local'))}
      {group('Abonnements', calendars.filter((c) => c.source === 'subscription'))}
    </>
  )
}

// --- Mois ---

function MonthGrid({
  cursor,
  days,
  events,
  selected,
  colorOf,
  onSelect,
  onOpenDay,
  onCreate,
  onMove
}: {
  cursor: Date
  days: Date[]
  events: EventOccurrence[]
  selected: string | null
  colorOf(o: EventOccurrence): string
  onSelect(key: string | null): void
  onOpenDay(d: Date): void
  onCreate(d: Date): void
  onMove(o: EventOccurrence, d: Date): void
}) {
  const today = new Date()
  const [over, setOver] = useState<string | null>(null)
  const byDay = useMemo(() => {
    const map = new Map<string, EventOccurrence[]>()
    for (const e of events) {
      const s = startOfDay(occStart(e))
      // Fin exclue : un rendez-vous jusqu'à minuit pile ne déborde pas sur le lendemain.
      const end = startOfDay(new Date(occEnd(e).getTime() - 1))
      const last = end < s ? s : end
      for (let d = s; d <= last; d = addDays(d, 1)) {
        const k = dayKey(d)
        if (!map.has(k)) map.set(k, [])
        map.get(k)!.push(e)
      }
    }
    return map
  }, [events])

  return (
    <div className="month-grid">
      {WEEKDAYS.map((w) => (
        <div key={w} className="month-weekday">
          {w}
        </div>
      ))}
      {days.map((d) => {
        const list = byDay.get(dayKey(d)) ?? []
        const shown = list.slice(0, list.length > 4 ? 3 : 4)
        return (
          <div
            key={dayKey(d)}
            className={['month-day', d.getMonth() !== cursor.getMonth() && 'is-other', sameDay(d, today) && 'is-today', over === dayKey(d) && 'is-over'].filter(Boolean).join(' ')}
            onClick={(e) => e.target === e.currentTarget && onSelect(null)}
            onDoubleClick={(e) => e.target === e.currentTarget && onCreate(d)}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('text/x-mdeko-event')) return
              e.preventDefault()
              setOver(dayKey(d))
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              const key = e.dataTransfer.getData('text/x-mdeko-event')
              setOver(null)
              const o = events.find((x) => x.key === key)
              if (o) {
                e.preventDefault()
                e.stopPropagation()
                onMove(o, d)
              }
            }}
          >
            <button type="button" className="month-day-number" onClick={() => onOpenDay(d)}>
              {d.getDate() === 1 ? `${d.getDate()} ${d.toLocaleDateString('fr-FR', { month: 'short' })}` : d.getDate()}
            </button>
            {shown.map((o) => (
              <button
                key={o.key}
                type="button"
                draggable={!o.readOnly}
                onDragStart={(e) => e.dataTransfer.setData('text/x-mdeko-event', o.key)}
                className={`month-event${o.allDay ? ' is-all-day' : ''}${selected === o.key ? ' is-selected' : ''}`}
                style={{ ['--event' as string]: colorOf(o) }}
                onClick={() => onSelect(o.key)}
              >
                {!o.allDay && <span className="month-event-dot" />}
                {!o.allDay && <span className="month-event-time">{time(occStart(o))}</span>}
                <span className="month-event-title">{o.title || 'Nouvel évènement'}</span>
              </button>
            ))}
            {list.length > shown.length && (
              <button type="button" className="month-more" onClick={() => onOpenDay(d)}>
                {list.length - shown.length} de plus…
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

// --- Jour et semaine : grille horaire ---

interface Drag {
  kind: 'create' | 'move' | 'resize'
  event?: EventOccurrence
  dayIndex: number
  startMin: number // minutes depuis minuit, jour de départ
  grabOffset: number // déplacement : écart entre le pointeur et le début du rendez-vous
  current: { dayIndex: number; startMin: number; endMin: number }
  moved: boolean
}

function layoutDay(list: { o: EventOccurrence; s: number; e: number }[]) {
  // Rendez-vous qui se chevauchent : côte à côte, comme dans le Calendrier d'Apple.
  const sorted = [...list].sort((a, b) => a.s - b.s || b.e - a.e)
  const out: { o: EventOccurrence; s: number; e: number; col: number; cols: number }[] = []
  let cluster: typeof out = []
  let clusterEnd = -1
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((c) => c.col + 1))
    for (const c of cluster) c.cols = cols
    out.push(...cluster)
    cluster = []
  }
  for (const item of sorted) {
    if (item.s >= clusterEnd && cluster.length) flush()
    const used = new Set(cluster.filter((c) => c.e > item.s).map((c) => c.col))
    let col = 0
    while (used.has(col)) col++
    cluster.push({ ...item, col, cols: 1 })
    clusterEnd = Math.max(clusterEnd, item.e)
  }
  if (cluster.length) flush()
  return out
}

function TimeGrid({
  days,
  events,
  selected,
  colorOf,
  onSelect,
  onCreate,
  onChange,
  onOpenDay
}: {
  days: Date[]
  events: EventOccurrence[]
  selected: string | null
  colorOf(o: EventOccurrence): string
  onSelect(key: string | null): void
  onCreate(start: Date, end: Date, allDay: boolean): void
  onChange(o: EventOccurrence, start: Date, end: Date): void
  onOpenDay(d: Date): void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const columns = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [now, setNow] = useState(new Date())
  const today = new Date()

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])
  // Ouverture : la journée de travail visible (à partir de 7 h 30).
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7.5 * HOUR_H
  }, [])

  const allDay = events.filter((e) => e.allDay || occEnd(e).getTime() - occStart(e).getTime() >= DAY)
  const timed = events.filter((e) => !allDay.includes(e))

  const pointer = (e: { clientX: number; clientY: number }) => {
    const rect = columns.current!.getBoundingClientRect()
    const dayIndex = Math.max(0, Math.min(days.length - 1, Math.floor(((e.clientX - rect.left) / rect.width) * days.length)))
    const minutes = ((e.clientY - rect.top) / HOUR_H) * 60
    return { dayIndex, minutes: Math.max(0, Math.min(24 * 60, minutes)) }
  }
  const snap = (m: number) => Math.round(m / SNAP_MIN) * SNAP_MIN

  const begin = (e: ReactPointerEvent, kind: Drag['kind'], o?: EventOccurrence) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const p = pointer(e)
    let d: Drag
    if (o) {
      const s = occStart(o)
      const startMin = s.getHours() * 60 + s.getMinutes()
      const length = (occEnd(o).getTime() - s.getTime()) / 60_000
      const dayIndex = days.findIndex((x) => sameDay(x, s))
      d = { kind, event: o, dayIndex, startMin, grabOffset: p.minutes - startMin, current: { dayIndex, startMin, endMin: startMin + length }, moved: false }
    } else {
      const m = Math.floor(p.minutes / SNAP_MIN) * SNAP_MIN
      d = { kind, dayIndex: p.dayIndex, startMin: m, grabOffset: 0, current: { dayIndex: p.dayIndex, startMin: m, endMin: m + SNAP_MIN * 2 }, moved: false }
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setDrag(d)
  }

  const update = (e: ReactPointerEvent) => {
    if (!drag) return
    const p = pointer(e)
    const c = drag.current
    let next = c
    if (drag.kind === 'create') {
      const m = snap(p.minutes)
      next = m >= drag.startMin ? { dayIndex: drag.dayIndex, startMin: drag.startMin, endMin: Math.max(drag.startMin + SNAP_MIN, m) } : { dayIndex: drag.dayIndex, startMin: m, endMin: drag.startMin + SNAP_MIN }
    } else if (drag.kind === 'move') {
      const length = c.endMin - c.startMin
      const s = Math.max(0, Math.min(24 * 60 - SNAP_MIN, snap(p.minutes - drag.grabOffset)))
      next = { dayIndex: p.dayIndex, startMin: s, endMin: s + length }
    } else {
      next = { ...c, endMin: Math.max(c.startMin + SNAP_MIN, Math.min(24 * 60, snap(p.minutes))) }
    }
    if (next.dayIndex !== c.dayIndex || next.startMin !== c.startMin || next.endMin !== c.endMin) setDrag({ ...drag, current: next, moved: true })
  }

  const end = () => {
    if (!drag) return
    const d = drag
    setDrag(null)
    const at = (dayIndex: number, minutes: number) => new Date(days[dayIndex].getFullYear(), days[dayIndex].getMonth(), days[dayIndex].getDate(), 0, minutes)
    if (d.kind === 'create') {
      if (d.moved) onCreate(at(d.current.dayIndex, d.current.startMin), at(d.current.dayIndex, d.current.endMin), false)
      else onSelect(null)
      return
    }
    if (!d.event) return
    if (!d.moved) {
      onSelect(d.event.key)
      return
    }
    onSelect(d.event.key)
    onChange(d.event, at(d.current.dayIndex, d.current.startMin), at(d.current.dayIndex, d.current.endMin))
  }

  const hours = Array.from({ length: 24 }, (_, h) => h)
  const nowMin = now.getHours() * 60 + now.getMinutes()

  return (
    <div className={`time-grid${days.length === 1 ? ' is-day' : ''}`}>
      <div className="time-grid-head">
        <div className="time-gutter" />
        {days.map((d) => (
          <button key={dayKey(d)} type="button" className={`time-grid-day${sameDay(d, today) ? ' is-today' : ''}`} onClick={() => onOpenDay(d)}>
            <span>{d.toLocaleDateString('fr-FR', { weekday: 'short' })}</span>
            <strong>{d.getDate()}</strong>
          </button>
        ))}
      </div>
      <div className="time-grid-allday">
        <div className="time-gutter">journée</div>
        {days.map((d) => (
          <div
            key={dayKey(d)}
            className="time-grid-allday-cell"
            onDoubleClick={(e) => e.target === e.currentTarget && onCreate(d, d, true)}
            onClick={(e) => e.target === e.currentTarget && onSelect(null)}
          >
            {allDay
              .filter((o) => startOfDay(occStart(o)) <= d && occEnd(o) > d)
              .map((o) => (
                <button
                  key={o.key}
                  type="button"
                  className={`allday-event${selected === o.key ? ' is-selected' : ''}`}
                  style={{ ['--event' as string]: colorOf(o) }}
                  onClick={() => onSelect(o.key)}
                >
                  {o.title || 'Nouvel évènement'}
                </button>
              ))}
          </div>
        ))}
      </div>
      <div className="time-grid-scroll" ref={scroller}>
        <div className="time-grid-inner" style={{ height: 24 * HOUR_H }}>
          <div className="time-gutter">
            {hours.map((h) => (
              <span key={h} style={{ top: h * HOUR_H }}>
                {h === 0 ? '' : `${h}:00`}
              </span>
            ))}
          </div>
          <div className="time-columns" ref={columns} onPointerMove={update} onPointerUp={end} onPointerCancel={() => setDrag(null)}>
            {hours.map((h) => (
              <div key={h} className="time-line" style={{ top: h * HOUR_H }} />
            ))}
            {days.map((d, i) => {
              const dayStart = d.getTime()
              const dayEnd = addDays(d, 1).getTime()
              const items = layoutDay(
                timed
                  .filter((o) => occStart(o).getTime() < dayEnd && occEnd(o).getTime() > dayStart)
                  .filter((o) => !(drag?.event && drag.moved && drag.event.key === o.key))
                  .map((o) => ({
                    o,
                    s: Math.max(0, (occStart(o).getTime() - dayStart) / 60_000),
                    e: Math.min(24 * 60, Math.max((occEnd(o).getTime() - dayStart) / 60_000, (occStart(o).getTime() - dayStart) / 60_000 + 20))
                  }))
              )
              return (
                <div
                  key={dayKey(d)}
                  className={`time-column${sameDay(d, today) ? ' is-today' : ''}`}
                  style={{ left: `${(i / days.length) * 100}%`, width: `${100 / days.length}%` }}
                  onPointerDown={(e) => begin(e, 'create')}
                >
                  {items.map(({ o, s, e, col, cols }) => (
                    <div
                      key={o.key}
                      className={`time-event${selected === o.key ? ' is-selected' : ''}${o.readOnly ? ' is-readonly' : ''}`}
                      style={{
                        ['--event' as string]: colorOf(o),
                        top: (s / 60) * HOUR_H,
                        height: Math.max(18, ((e - s) / 60) * HOUR_H - 2),
                        left: `calc(${(col / cols) * 100}% + 1px)`,
                        width: `calc(${100 / cols}% - 3px)`
                      }}
                      onPointerDown={(ev) => (o.readOnly ? (ev.stopPropagation(), onSelect(o.key)) : begin(ev, 'move', o))}
                    >
                      <strong>{o.title || 'Nouvel évènement'}</strong>
                      {e - s >= 40 && (
                        <span>
                          {time(occStart(o))}
                          {o.location ? ` · ${o.location}` : ''}
                        </span>
                      )}
                      {!o.readOnly && <span className="time-event-resize" onPointerDown={(ev) => begin(ev, 'resize', o)} />}
                    </div>
                  ))}
                  {drag?.moved && drag.current.dayIndex === i && (
                    <div
                      className="time-event is-ghost"
                      style={{
                        ['--event' as string]: drag.event ? colorOf(drag.event) : 'var(--accent)',
                        top: (drag.current.startMin / 60) * HOUR_H,
                        height: Math.max(18, ((drag.current.endMin - drag.current.startMin) / 60) * HOUR_H - 2),
                        left: 1,
                        width: 'calc(100% - 3px)'
                      }}
                    >
                      <strong>{drag.event?.title || 'Nouvel évènement'}</strong>
                      <span>
                        {time(new Date(2000, 0, 1, 0, drag.current.startMin))} – {time(new Date(2000, 0, 1, 0, drag.current.endMin))}
                      </span>
                    </div>
                  )}
                  {sameDay(d, now) && <div className="time-now" style={{ top: (nowMin / 60) * HOUR_H }} />}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
