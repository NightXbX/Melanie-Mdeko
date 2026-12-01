// Calendrier : ses calendriers (modifiables), les calendriers abonnés (Apple, Google, Outlook… en lecture
// seule, rafraîchis tout seuls) et la copie de ses rendez-vous dans le Calendrier du Mac (donc sur l'iPhone).

export interface CalendarInfo {
  id: number
  name: string
  color: string
  source: 'local' | 'subscription'
  url: string | null
  visible: boolean
  syncedAt: string | null
  syncError: string | null
}

export type Repeat = 'daily' | 'weekly' | 'monthly' | 'yearly'

// Une occurrence affichée : un évènement simple, ou une date d'un évènement répété.
export interface EventOccurrence {
  key: string // unique dans l'affichage : `${id}@${occurrence}`
  id: number
  calendarId: number
  title: string
  location: string
  notes: string
  // Horaires : ISO en UTC ; journée entière : « AAAA-MM-JJ », fin exclue.
  start: string
  end: string
  allDay: boolean
  color: string // couleur affichée
  ownColor: string | null // couleur choisie pour cet évènement
  reminders: number[]
  repeat: Repeat | null
  repeatLabel: string | null // répétition importée qu'on ne sait pas modifier (« personnalisée »)
  occurrence: string // début d'origine de cette occurrence (pour supprimer une seule date d'une série)
  readOnly: boolean
  projectId: number | null
  projectLabel: string | null
}

export interface EventInput {
  calendarId: number
  title: string
  location: string
  notes: string
  start: string
  end: string
  allDay: boolean
  color: string | null
  reminders: number[]
  repeat: Repeat | null
  projectId: number | null
}

// Copie complète d'un évènement, pour annuler une modification ou une suppression (⌘Z).
export interface EventSnapshot extends EventInput {
  id: number
  rrule: string | null
  exdates: string[]
}

export interface MacSyncState {
  available: boolean // sur Mac seulement
  calendar: string | null // calendrier du Mac qui reçoit les rendez-vous (null : copie désactivée)
  error: string | null
  lastAt: string | null
}

export interface CalendarApi {
  calendars(): Promise<CalendarInfo[]>
  saveCalendar(calendar: { id?: number; name: string; color: string; visible?: boolean }): Promise<CalendarInfo>
  deleteCalendar(id: number): Promise<void>
  restoreCalendar(id: number): Promise<void>
  // Abonnement par lien iCal (Apple, Google, Outlook…) : vérifié et lu tout de suite.
  subscribe(url: string, name: string, color: string): Promise<CalendarInfo>
  sync(id?: number): Promise<void>
  events(from: string, to: string): Promise<EventOccurrence[]>
  createEvent(input: EventInput): Promise<number>
  updateEvent(id: number, input: EventInput): Promise<void>
  snapshot(id: number): Promise<EventSnapshot | null>
  restoreSnapshot(snapshot: EventSnapshot): Promise<void>
  deleteEvent(id: number): Promise<void>
  restoreEvent(id: number): Promise<void>
  // Supprime une seule date d'un évènement répété (ou la remet).
  skipOccurrence(id: number, occurrence: string, skip: boolean): Promise<void>
  // Fichier .ics : importé dans un calendrier (nouveau si null) ; exporté là où elle veut.
  // Sans chemin : la fenêtre « Ouvrir » du Mac. null : annulé.
  importFile(path: string | null, calendarId: number | null): Promise<{ count: number; calendarId: number } | null>
  exportFile(calendarIds: number[] | null): Promise<string | null>
  macState(): Promise<MacSyncState>
  macCalendars(): Promise<string[]>
  setMacCalendar(name: string | null): Promise<MacSyncState>
  // Phrase libre (« RDV chez Mme Durand jeudi à 14 h ») : l'assistant crée le ou les évènements.
  quickAdd(text: string): Promise<{ created: number[]; reply: string }>
}

export const CALENDAR_METHODS = [
  'calendars', 'saveCalendar', 'deleteCalendar', 'restoreCalendar', 'subscribe', 'sync', 'events', 'createEvent', 'updateEvent',
  'snapshot', 'restoreSnapshot', 'deleteEvent', 'restoreEvent', 'skipOccurrence', 'importFile', 'exportFile', 'macState',
  'macCalendars', 'setMacCalendar', 'quickAdd'
] as const satisfies readonly (keyof CalendarApi)[]

// Couleurs proposées, celles du Calendrier d'Apple plus le taupe de m·deko.
export const EVENT_COLORS: { name: string; hex: string }[] = [
  { name: 'Taupe', hex: '#BFB6A3' },
  { name: 'Rouge', hex: '#FF3B30' },
  { name: 'Orange', hex: '#FF9500' },
  { name: 'Jaune', hex: '#FFCC00' },
  { name: 'Vert', hex: '#34C759' },
  { name: 'Bleu', hex: '#007AFF' },
  { name: 'Violet', hex: '#AF52DE' },
  { name: 'Marron', hex: '#A2845E' },
  { name: 'Gris', hex: '#8E8E93' }
]

export const colorByName = (name: string | undefined | null): string | null => {
  if (!name) return null
  const n = name.trim().toLowerCase()
  return EVENT_COLORS.find((c) => c.name.toLowerCase() === n || c.hex.toLowerCase() === n)?.hex ?? null
}

// Rappels, en minutes avant le début. Journée entière : comptés depuis 9 h le jour même.
export const TIMED_REMINDERS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'Au début' },
  { minutes: 5, label: '5 minutes avant' },
  { minutes: 15, label: '15 minutes avant' },
  { minutes: 30, label: '30 minutes avant' },
  { minutes: 60, label: '1 heure avant' },
  { minutes: 120, label: '2 heures avant' },
  { minutes: 1440, label: 'La veille' },
  { minutes: 2880, label: '2 jours avant' },
  { minutes: 10080, label: '1 semaine avant' }
]
export const ALL_DAY_REMINDERS: { minutes: number; label: string }[] = [
  { minutes: 0, label: 'Le jour même à 9 h' },
  { minutes: 1440, label: 'La veille à 9 h' },
  { minutes: 2880, label: '2 jours avant à 9 h' },
  { minutes: 10080, label: '1 semaine avant à 9 h' }
]
export const ALL_DAY_REMINDER_HOUR = 9

export const reminderLabel = (minutes: number, allDay: boolean): string => {
  const known = (allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS).find((r) => r.minutes === minutes)
  if (known) return known.label
  if (minutes % 1440 === 0) return `${minutes / 1440} jours avant`
  if (minutes % 60 === 0) return `${minutes / 60} heures avant`
  return `${minutes} minutes avant`
}

export const REPEATS: { value: Repeat; label: string; rrule: string }[] = [
  { value: 'daily', label: 'Chaque jour', rrule: 'FREQ=DAILY' },
  { value: 'weekly', label: 'Chaque semaine', rrule: 'FREQ=WEEKLY' },
  { value: 'monthly', label: 'Chaque mois', rrule: 'FREQ=MONTHLY' },
  { value: 'yearly', label: 'Chaque année', rrule: 'FREQ=YEARLY' }
]

export const repeatFromRrule = (rrule: string | null): Repeat | null => REPEATS.find((r) => r.rrule === rrule)?.value ?? null
export const rruleFromRepeat = (repeat: Repeat | null): string | null => REPEATS.find((r) => r.value === repeat)?.rrule ?? null

// Dates « AAAA-MM-JJ » dans le fuseau de l'ordinateur.
export const pad2 = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
export const parseDay = (s: string): Date => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d)
}
// Début d'une occurrence en date locale (journée entière : minuit).
export const toLocal = (s: string, allDay: boolean): Date => (allDay ? parseDay(s) : new Date(s))
