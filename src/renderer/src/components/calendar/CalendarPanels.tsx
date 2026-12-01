import { useEffect, useRef, useState } from 'react'
import {
  ALL_DAY_REMINDERS,
  dayKey,
  EVENT_COLORS,
  parseDay,
  reminderLabel,
  REPEATS,
  TIMED_REMINDERS,
  toLocal,
  type CalendarInfo,
  type EventInput,
  type EventOccurrence,
  type MacSyncState,
  type Repeat
} from '@shared/calendar'
import type { ProjectSummary } from '@shared/projects'
import { useApp } from '../../app-context'
import { Icon } from '../Icon'

const cleanError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const pad = (n: number) => String(n).padStart(2, '0')
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const at = (day: string, time: string) => {
  const [h, m] = time.split(':').map(Number)
  const d = parseDay(day)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h || 0, m || 0)
}
const nextDay = (day: string, n = 1) => {
  const d = parseDay(day)
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n))
}

// --- Panneau de droite : le rendez-vous choisi ---

export function EventInspector({
  event,
  calendars,
  allCalendars,
  projects,
  focusTitle,
  onSave,
  onDelete,
  onClose
}: {
  event: EventOccurrence
  calendars: CalendarInfo[]
  allCalendars: CalendarInfo[]
  projects: ProjectSummary[]
  focusTitle: number
  onSave(change: Partial<EventInput>, label?: string): Promise<void>
  onDelete(onlyThisDate: boolean): void
  onClose(): void
}) {
  const [title, setTitle] = useState(event.title)
  const [location, setLocation] = useState(event.location)
  const [notes, setNotes] = useState(event.notes)
  const titleInput = useRef<HTMLInputElement>(null)

  // Modifié ailleurs (par l'assistant, par un glisser) : le champ suit, sauf pendant la frappe.
  useEffect(() => {
    if (document.activeElement !== titleInput.current) setTitle(event.title)
  }, [event.title])
  useEffect(() => setLocation(event.location), [event.location])
  useEffect(() => setNotes(event.notes), [event.notes])
  useEffect(() => {
    if (focusTitle && !event.title) {
      titleInput.current?.focus()
      titleInput.current?.select()
    }
  }, [focusTitle, event.title])

  const start = toLocal(event.start, event.allDay)
  const end = toLocal(event.end, event.allDay)
  const calendar = allCalendars.find((c) => c.id === event.calendarId)
  const recurring = !!(event.repeat || event.repeatLabel)

  if (event.readOnly) {
    return (
      <aside className="event-inspector">
        <div className="event-inspector-head">
          <span className="event-inspector-color" style={{ background: event.color }} />
          <h3>{event.title || 'Sans titre'}</h3>
          <button type="button" className="assistant-icon" onClick={onClose} aria-label="Fermer">
            <Icon name="xmark" size={13} />
          </button>
        </div>
        <p className="event-inspector-when">{whenLabel(event)}</p>
        {event.location && <p className="event-inspector-text">{event.location}</p>}
        {event.notes && <p className="event-inspector-text is-notes">{event.notes}</p>}
        <p className="section-note">
          Ce rendez-vous vient du calendrier abonné « {calendar?.name} » : il se modifie dans son application d’origine (Calendrier d’Apple, Google Agenda…), puis se met à jour ici tout seul.
        </p>
      </aside>
    )
  }

  const saveText = (field: 'title' | 'location' | 'notes', value: string) => {
    if (value !== event[field]) void onSave({ [field]: value }, field === 'title' ? 'titre' : field === 'location' ? 'lieu' : 'notes')
  }

  const setStart = (day: string, time: string) => {
    if (event.allDay) {
      const length = Math.round((parseDay(event.end).getTime() - parseDay(event.start).getTime()) / 86_400_000)
      void onSave({ start: day, end: nextDay(day, Math.max(1, length)) }, 'date')
    } else {
      const s = at(day, time)
      void onSave({ start: s.toISOString(), end: new Date(s.getTime() + (end.getTime() - start.getTime())).toISOString() }, 'horaire')
    }
  }
  const setEnd = (day: string, time: string) => {
    if (event.allDay) {
      const e = nextDay(day)
      if (e > event.start) void onSave({ end: e }, 'date')
    } else {
      const e = at(day, time)
      if (e > start) void onSave({ end: e.toISOString() }, 'horaire')
    }
  }
  const lastDay = event.allDay ? nextDay(event.end, -1) : dayKey(end)
  const reminderChoices = event.allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS

  return (
    <aside className="event-inspector">
      <div className="event-inspector-head">
        <span className="event-inspector-color" style={{ background: event.color }} />
        <input
          ref={titleInput}
          className="event-inspector-title"
          value={title}
          placeholder="Nouvel évènement"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => saveText('title', title)}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
        <button type="button" className="assistant-icon" onClick={onClose} aria-label="Fermer">
          <Icon name="xmark" size={13} />
        </button>
      </div>

      <label className="field">
        <span>Lieu</span>
        <input
          value={location}
          placeholder="Adresse ou lieu"
          onChange={(e) => setLocation(e.target.value)}
          onBlur={() => saveText('location', location)}
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
      </label>

      <label className="event-check">
        <input
          type="checkbox"
          checked={event.allDay}
          onChange={(e) => {
            const day = dayKey(start)
            if (e.target.checked) void onSave({ allDay: true, start: day, end: nextDay(day), reminders: [] }, 'journée entière')
            else {
              const s = at(day, '09:00')
              void onSave({ allDay: false, start: s.toISOString(), end: new Date(s.getTime() + 3_600_000).toISOString(), reminders: [60] }, 'journée entière')
            }
          }}
        />
        Journée entière
      </label>

      <div className={`event-times${event.allDay ? ' is-all-day' : ''}`}>
        <span>Début</span>
        <input type="date" value={dayKey(start)} onChange={(e) => e.target.value && setStart(e.target.value, hhmm(start))} />
        {!event.allDay && <input type="time" step={300} value={hhmm(start)} onChange={(e) => e.target.value && setStart(dayKey(start), e.target.value)} />}
        <span>Fin</span>
        <input type="date" value={lastDay} onChange={(e) => e.target.value && setEnd(e.target.value, hhmm(end))} />
        {!event.allDay && <input type="time" step={300} value={hhmm(end)} onChange={(e) => e.target.value && setEnd(lastDay, e.target.value)} />}
      </div>

      <label className="field">
        <span>Répéter</span>
        <select
          value={event.repeat ?? (event.repeatLabel ? 'custom' : '')}
          onChange={(e) => e.target.value !== 'custom' && void onSave({ repeat: (e.target.value || null) as Repeat | null }, 'répétition')}
        >
          <option value="">Jamais</option>
          {REPEATS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
          {event.repeatLabel && (
            <option value="custom" disabled>
              {event.repeatLabel}
            </option>
          )}
        </select>
      </label>

      <div className="field">
        <span>Rappels</span>
        {event.reminders.map((m, i) => (
          <div key={`${m}-${i}`} className="event-reminder">
            <Icon name="calendar" size={13} />
            <select
              value={m}
              onChange={(e) => void onSave({ reminders: event.reminders.map((x, j) => (j === i ? Number(e.target.value) : x)) }, 'rappel')}
            >
              {!reminderChoices.some((r) => r.minutes === m) && <option value={m}>{reminderLabel(m, event.allDay)}</option>}
              {reminderChoices.map((r) => (
                <option key={r.minutes} value={r.minutes}>
                  {r.label}
                </option>
              ))}
            </select>
            <button type="button" className="assistant-icon" aria-label="Retirer ce rappel" onClick={() => void onSave({ reminders: event.reminders.filter((_, j) => j !== i) }, 'rappel')}>
              <Icon name="xmark" size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="button button-plain event-add-reminder"
          onClick={() => {
            const next = reminderChoices.find((r) => !event.reminders.includes(r.minutes) && r.minutes >= (event.allDay ? 1440 : 15)) ?? reminderChoices[0]
            void onSave({ reminders: [...event.reminders, next.minutes] }, 'rappel')
          }}
        >
          <Icon name="plus" size={12} />
          Ajouter un rappel
        </button>
      </div>

      <div className="field">
        <span>Couleur</span>
        <div className="event-colors">
          <button
            type="button"
            className={`event-color is-calendar${event.ownColor === null ? ' is-selected' : ''}`}
            style={{ ['--swatch' as string]: calendar?.color ?? EVENT_COLORS[0].hex }}
            onClick={() => void onSave({ color: null }, 'couleur')}
          >
            Celle du calendrier
          </button>
          {EVENT_COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              className={`event-color${event.ownColor?.toUpperCase() === c.hex.toUpperCase() ? ' is-selected' : ''}`}
              style={{ ['--swatch' as string]: c.hex }}
              aria-label={c.name}
              onClick={() => void onSave({ color: c.hex }, 'couleur')}
            />
          ))}
        </div>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Calendrier</span>
          <select value={event.calendarId} onChange={(e) => void onSave({ calendarId: Number(e.target.value) }, 'calendrier')}>
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Projet</span>
          <select value={event.projectId ?? ''} onChange={(e) => void onSave({ projectId: e.target.value ? Number(e.target.value) : null }, 'projet')}>
            <option value="">Aucun</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="field">
        <span>Notes</span>
        <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => saveText('notes', notes)} />
      </label>

      <div className="event-inspector-delete">
        {recurring ? (
          <>
            <button type="button" className="button button-danger" onClick={() => onDelete(true)}>
              Supprimer ce jour-là
            </button>
            <button type="button" className="button button-danger" onClick={() => onDelete(false)}>
              Supprimer toutes les dates
            </button>
          </>
        ) : (
          <button type="button" className="button button-danger" onClick={() => onDelete(false)}>
            <Icon name="trash" size={13} />
            Supprimer le rendez-vous
          </button>
        )}
      </div>
    </aside>
  )
}

function whenLabel(o: EventOccurrence): string {
  const s = toLocal(o.start, o.allDay)
  const e = toLocal(o.end, o.allDay)
  const day = (d: Date) => d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  if (o.allDay) {
    const last = new Date(e.getFullYear(), e.getMonth(), e.getDate() - 1)
    return dayKey(last) === dayKey(s) ? `${day(s)}, journée entière` : `Du ${day(s)} au ${day(last)}`
  }
  const t = (d: Date) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  return dayKey(s) === dayKey(e) ? `${day(s)}, de ${t(s)} à ${t(e)}` : `Du ${day(s)} à ${t(s)} au ${day(e)} à ${t(e)}`
}

// --- Couleurs ---

function ColorPicker({ value, onChange }: { value: string; onChange(hex: string): void }) {
  return (
    <div className="event-colors">
      {EVENT_COLORS.map((c) => (
        <button
          key={c.hex}
          type="button"
          className={`event-color${value.toUpperCase() === c.hex.toUpperCase() ? ' is-selected' : ''}`}
          style={{ ['--swatch' as string]: c.hex }}
          aria-label={c.name}
          onClick={() => onChange(c.hex)}
        />
      ))}
    </div>
  )
}

// --- Calendrier : nom, couleur, suppression ---

export function CalendarSheet({
  calendar,
  onClose,
  onDeleted,
  onDone
}: {
  calendar: CalendarInfo | null
  onClose(): void
  onDeleted(c: CalendarInfo): void
  onDone(): void
}) {
  const [name, setName] = useState(calendar?.name ?? '')
  const [color, setColor] = useState(calendar?.color ?? EVENT_COLORS[5].hex)
  const save = async () => {
    await window.mdeko.calendar.saveCalendar({ id: calendar?.id, name: name.trim() || 'Sans nom', color })
    onDone()
    onClose()
  }
  const remove = async () => {
    if (!calendar) return
    const sub = calendar.source === 'subscription'
    const ok = await window.mdeko.confirm(
      sub ? `Se désabonner de « ${calendar.name} » ?` : `Supprimer le calendrier « ${calendar.name} » ?`,
      sub ? 'Ses rendez-vous ne seront plus montrés ici ; ils restent dans leur application d’origine.' : 'Tous ses rendez-vous seront retirés du Calendrier.',
      sub ? 'Se désabonner' : 'Supprimer'
    )
    if (!ok) return
    await window.mdeko.calendar.deleteCalendar(calendar.id)
    onDeleted(calendar)
    onDone()
    onClose()
  }
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet">
        <h2>{calendar ? (calendar.source === 'subscription' ? 'Calendrier abonné' : 'Calendrier') : 'Nouveau calendrier'}</h2>
        <label className="field">
          <span>Nom</span>
          <input autoFocus value={name} placeholder="Ex. : Chantiers, Personnel…" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
        </label>
        <div className="field">
          <span>Couleur</span>
          <ColorPicker value={color} onChange={setColor} />
        </div>
        {calendar?.source === 'subscription' && (
          <p className="section-note">
            Mis à jour tout seul toutes les 15 minutes
            {calendar.syncedAt ? ` (dernière fois à ${new Date(calendar.syncedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })})` : ''}.
          </p>
        )}
        <div className="sheet-actions">
          {calendar && (
            <button type="button" className="button button-danger" style={{ marginRight: 'auto' }} onClick={() => void remove()}>
              {calendar.source === 'subscription' ? 'Se désabonner' : 'Supprimer'}
            </button>
          )}
          <button type="button" className="button" onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="button button-primary" onClick={() => void save()}>
            {calendar ? 'Enregistrer' : 'Créer'}
          </button>
        </div>
      </div>
    </div>
  )
}

// --- Abonnement à un calendrier Apple, Google, Outlook ---

export function SubscribeSheet({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const { notify } = useApp()
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [color, setColor] = useState(EVENT_COLORS[5].hex)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [help, setHelp] = useState<'apple' | 'google' | 'outlook'>('apple')

  const subscribe = async () => {
    setBusy(true)
    setError(null)
    try {
      const c = await window.mdeko.calendar.subscribe(url, name, color)
      notify(`Calendrier « ${c.name} » ajouté`)
      onDone()
      onClose()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="sheet subscribe-sheet">
        <h2>Ajouter un calendrier Apple, Google ou Outlook</h2>
        <p className="section-note">
          Collez le lien de partage de votre calendrier. Ses rendez-vous apparaissent ici et se mettent à jour tout seuls toutes les 15 minutes. On continue de les modifier dans
          l’application d’origine.
        </p>
        <div className="calendar-modes subscribe-tabs">
          <button type="button" className={help === 'apple' ? 'is-active' : ''} onClick={() => setHelp('apple')}>
            Apple (iPhone, Mac)
          </button>
          <button type="button" className={help === 'google' ? 'is-active' : ''} onClick={() => setHelp('google')}>
            Google Agenda
          </button>
          <button type="button" className={help === 'outlook' ? 'is-active' : ''} onClick={() => setHelp('outlook')}>
            Outlook
          </button>
        </div>
        <ol className="subscribe-help">
          {help === 'apple' && (
            <>
              <li>Sur le Mac, ouvrez l’app Calendrier.</li>
              <li>Dans la liste de gauche, faites un clic droit sur le calendrier (iCloud), puis « Partager le calendrier… ».</li>
              <li>Cochez « Calendrier public », puis copiez le lien qui commence par webcal://.</li>
            </>
          )}
          {help === 'google' && (
            <>
              <li>Sur calendar.google.com, cliquez sur la roue dentée › Paramètres.</li>
              <li>À gauche, choisissez votre agenda, puis descendez jusqu’à « Adresse secrète au format iCal ».</li>
              <li>Copiez ce lien (il se termine par .ics).</li>
            </>
          )}
          {help === 'outlook' && (
            <>
              <li>Sur outlook.com, ouvrez Paramètres › Calendrier › Calendriers partagés.</li>
              <li>Dans « Publier un calendrier », choisissez le calendrier et « Peut afficher tous les détails », puis « Publier ».</li>
              <li>Copiez le lien ICS.</li>
            </>
          )}
        </ol>
        <label className="field">
          <span>Lien du calendrier</span>
          <input autoFocus value={url} placeholder="webcal://… ou https://….ics" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">
          <span>Nom affiché</span>
          <input value={name} placeholder="Ex. : Personnel, Agenda Google…" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="field">
          <span>Couleur</span>
          <ColorPicker value={color} onChange={setColor} />
        </div>
        {error && <p className="editor-error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="button button-primary" disabled={busy || !url.trim()} onClick={() => void subscribe()}>
            {busy ? 'Lecture du calendrier…' : 'Ajouter'}
          </button>
        </div>
      </div>
    </div>
  )
}

// --- Vers l'iPhone : copie dans le Calendrier du Mac, ou fichier .ics ---

export function PhoneSheet({ calendars, onClose }: { calendars: CalendarInfo[]; onClose(): void }) {
  const { notify } = useApp()
  const [state, setState] = useState<MacSyncState | null>(null)
  const [choices, setChoices] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.mdeko.calendar.macState().then(setState)
  }, [])

  const loadChoices = async () => {
    setBusy(true)
    setError(null)
    try {
      setChoices(await window.mdeko.calendar.macCalendars())
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const choose = async (name: string | null) => {
    if (name === null && state?.calendar) {
      const ok = await window.mdeko.confirm(
        'Arrêter la copie vers l’iPhone ?',
        `Les rendez-vous copiés seront retirés du calendrier « ${state.calendar} » du Mac et de l’iPhone. Ils restent dans Mdeko.`,
        'Arrêter la copie'
      )
      if (!ok) return
    }
    setState(await window.mdeko.calendar.setMacCalendar(name))
    setChoices(null)
    if (name) notify(`Vos rendez-vous sont copiés dans « ${name} »`)
  }

  const exportFile = async () => {
    setError(null)
    try {
      const path = await window.mdeko.calendar.exportFile(calendars.filter((c) => c.source === 'local').map((c) => c.id))
      if (path) notify('Calendrier exporté')
    } catch (e) {
      setError(cleanError(e))
    }
  }

  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet phone-sheet">
        <h2>Vos rendez-vous sur l’iPhone</h2>
        {state?.available ? (
          <>
            <p className="section-note">
              Mdeko copie vos rendez-vous, avec leurs rappels, dans un calendrier de l’app Calendrier du Mac. Si c’est un calendrier iCloud, ils arrivent tout seuls sur
              l’iPhone. Chaque ajout ou modification suit automatiquement.
            </p>
            {state.calendar ? (
              <div className="phone-status">
                <Icon name="phone" />
                <div>
                  <strong>Copie active vers « {state.calendar} »</strong>
                  <small>
                    {state.error
                      ? state.error
                      : state.lastAt
                        ? `Dernière copie à ${new Date(state.lastAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
                        : 'Copie en cours…'}
                  </small>
                </div>
              </div>
            ) : (
              <p className="phone-status is-off">La copie vers l’iPhone n’est pas encore activée.</p>
            )}
            {choices ? (
              <div className="phone-choices">
                {choices.map((c) => (
                  <button key={c} type="button" className={`button${c === state.calendar ? ' is-active' : ''}`} onClick={() => void choose(c)}>
                    {c}
                  </button>
                ))}
                {!choices.length && <p className="section-note">Aucun calendrier modifiable dans l’app Calendrier.</p>}
              </div>
            ) : (
              <div className="sheet-actions" style={{ justifyContent: 'flex-start' }}>
                <button type="button" className="button button-primary" disabled={busy} onClick={() => void loadChoices()}>
                  {busy ? 'Lecture des calendriers du Mac…' : state.calendar ? 'Changer de calendrier…' : 'Choisir le calendrier du Mac…'}
                </button>
                {state.calendar && (
                  <button type="button" className="button" onClick={() => void choose(null)}>
                    Arrêter la copie
                  </button>
                )}
              </div>
            )}
            <p className="section-note">La première fois, le Mac demande si Mdeko peut utiliser Calendrier : répondez « Autoriser ».</p>
          </>
        ) : (
          <p className="section-note">La copie automatique vers l’iPhone passe par l’app Calendrier du Mac : elle fonctionne sur le Mac de Mélanie.</p>
        )}

        <div className="phone-export">
          <strong>Ou bien : un fichier de calendrier</strong>
          <p className="section-note">Un fichier .ics de tous vos rendez-vous, à envoyer par AirDrop ou par mail : il s’ouvre dans n’importe quel agenda (iPhone, Google, Outlook).</p>
          <button type="button" className="button" onClick={() => void exportFile()}>
            Exporter un fichier…
          </button>
        </div>
        {error && <p className="editor-error">{error}</p>}
        <div className="sheet-actions">
          <button type="button" className="button button-primary" onClick={onClose}>
            Terminé
          </button>
        </div>
      </div>
    </div>
  )
}
