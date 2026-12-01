import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { app, BrowserWindow, dialog, ipcMain, net, Notification } from 'electron'
import { IPC } from '@shared/api'
import { ALL_DAY_REMINDER_HOUR, CALENDAR_METHODS, dayKey, EVENT_COLORS, parseDay, type CalendarApi, type MacSyncState } from '@shared/calendar'
import { fetchJson, requireOpenRouterKey } from '../ai'
import { chatCompletion, type ChatMessage } from '../ai/openrouter'
import { checkCap, getAiSettings, recordUsage } from '../ai/versions'
import { parseIcs, writeIcs } from './ics'
import { deleteMacEvent, macCalendars, upsertMacEvent } from './mac'
import * as store from './store'

const MINUTE = 60_000
const DAY = 86_400_000
const SYNC_EVERY = 15 * MINUTE
const isMac = process.platform === 'darwin'

// Prévenu à chaque changement (par l'écran, l'assistant ou un abonnement) : copie vers le Mac et
// rafraîchissement de l'écran Calendrier.
let changed: (ids: number[]) => void = () => {}
export const calendarChanged = (ids: number[] = []) => changed(ids)

export const nowLine = () => {
  const d = new Date()
  return `Nous sommes le ${d.toLocaleDateString('fr-FR', { dateStyle: 'full' })}, il est ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.`
}

const setting = (db: DatabaseSync, key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null
const setSetting = (db: DatabaseSync, key: string, value: string | null) => {
  if (value === null) db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

const broadcast = (channel: string, ...args: unknown[]) => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, ...args)
}

// Lien d'abonnement : webcal:// est un lien https:// (Apple, Google, Outlook).
const subscriptionUrl = (url: string) => {
  const u = url.trim().replace(/^webcals?:\/\//i, 'https://')
  if (!/^https?:\/\/[^\s]+$/i.test(u)) throw new Error('Ce lien n’est pas valide : il commence par « https:// » ou « webcal:// ».')
  return u
}

async function download(url: string): Promise<string> {
  let res: Response
  try {
    res = await net.fetch(subscriptionUrl(url), { signal: AbortSignal.timeout(30_000), headers: { Accept: 'text/calendar, */*' } })
  } catch {
    throw new Error('Le calendrier n’a pas pu être lu : vérifiez la connexion à Internet.')
  }
  if (res.status === 404 || res.status === 403 || res.status === 401) throw new Error('Ce lien ne donne plus accès au calendrier (partage arrêté ?).')
  if (!res.ok) throw new Error(`Le site du calendrier ne répond pas (erreur ${res.status}).`)
  const text = await res.text()
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('Ce lien n’est pas un calendrier. Copiez l’adresse au format iCal (voir les explications).')
  return text
}

export function registerCalendarIpc(db: DatabaseSync): void {
  // --- Copie dans le Calendrier du Mac, une à la fois ---
  let queue = Promise.resolve()
  const pending = new Set<number>()
  const macTarget = () => (isMac ? setting(db, 'calendar_mac_target') : null)
  const macState = (): MacSyncState => ({
    available: isMac,
    calendar: macTarget(),
    error: setting(db, 'calendar_mac_error'),
    lastAt: setting(db, 'calendar_mac_last')
  })
  const pushOne = async (id: number) => {
    const target = macTarget()
    const row = store.getEventRow(db, id)
    if (!target || !row || row.recurrence_id) return
    const cal = store.getCalendar(db, row.calendar_id)
    if (cal?.source === 'subscription') return
    if (row.deleted_at || !cal) {
      if (row.mac_uid) await deleteMacEvent(target, row.mac_uid)
      db.prepare('UPDATE calendar_events SET mac_uid = NULL WHERE id = ?').run(id)
      return
    }
    const uid = await upsertMacEvent(target, {
      macUid: row.mac_uid,
      title: row.title,
      location: row.location,
      notes: row.notes,
      start: row.start_at,
      end: row.end_at,
      allDay: row.all_day === 1,
      reminders: JSON.parse(row.reminders ?? '[]') as number[],
      rrule: row.rrule
    })
    if (uid) db.prepare('UPDATE calendar_events SET mac_uid = ? WHERE id = ?').run(uid, id)
  }
  const pushToMac = (ids: number[]) => {
    if (!macTarget()) return
    for (const id of ids) {
      if (pending.has(id)) continue
      pending.add(id)
      queue = queue.then(async () => {
        pending.delete(id)
        try {
          await pushOne(id)
          setSetting(db, 'calendar_mac_error', null)
          setSetting(db, 'calendar_mac_last', new Date().toISOString())
        } catch (e) {
          setSetting(db, 'calendar_mac_error', (e as Error).message)
        }
        broadcast(IPC.calendarChanged)
      })
    }
  }
  changed = (ids) => {
    pushToMac(ids)
    broadcast(IPC.calendarChanged)
  }
  // Rendez-vous à copier quand la copie est activée : ceux à venir (et le mois passé), et les répétés.
  const pushAll = () => {
    const since = new Date(Date.now() - 31 * DAY).toISOString()
    const ids = (
      db
        .prepare(
          `SELECT e.id FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id
           WHERE e.deleted_at IS NULL AND c.deleted_at IS NULL AND c.source = 'local' AND e.recurrence_id IS NULL
             AND (e.rrule IS NOT NULL OR e.end_at >= ?) ORDER BY e.start_at LIMIT 500`
        )
        .all(since) as { id: number }[]
    ).map((r) => r.id)
    pushToMac(ids)
    return ids.length
  }

  // --- Abonnements : relus au démarrage puis toutes les 15 minutes ---
  const syncOne = async (id: number) => {
    const cal = store.getCalendar(db, id)
    if (!cal || cal.source !== 'subscription' || !cal.url) return
    try {
      store.replaceSubscription(db, id, parseIcs(await download(cal.url)).events)
    } catch (e) {
      db.prepare('UPDATE calendars SET sync_error = ? WHERE id = ?').run((e as Error).message, id)
    }
  }
  const syncAll = async () => {
    for (const c of store.listCalendars(db)) if (c.source === 'subscription') await syncOne(c.id)
    broadcast(IPC.calendarChanged)
  }
  setTimeout(() => void syncAll(), 10_000)
  setInterval(() => void syncAll(), SYNC_EVERY)

  // --- Rappels : notification du Mac à l'heure dite, quand l'appli est ouverte ---
  // Les rendez-vous copiés dans le Calendrier du Mac y ont déjà leurs alarmes (sur le Mac et l'iPhone) :
  // pas de second rappel. Les abonnements ont les leurs dans leur application.
  let lastTick = Date.now()
  setInterval(() => {
    const nowMs = Date.now()
    const copied = new Set((db.prepare('SELECT id FROM calendar_events WHERE mac_uid IS NOT NULL').all() as { id: number }[]).map((r) => r.id))
    try {
      for (const o of store.eventsBetween(db, new Date(nowMs - DAY).toISOString(), new Date(nowMs + 8 * DAY).toISOString(), { all: true })) {
        if (o.readOnly || copied.has(o.id)) continue
        for (const m of o.reminders) {
          const start = o.allDay ? parseDay(o.start).setHours(ALL_DAY_REMINDER_HOUR) : new Date(o.start).getTime()
          const fire = start - m * MINUTE
          if (fire <= lastTick || fire > nowMs) continue
          if (!Notification.isSupported()) continue
          const when = o.allDay
            ? parseDay(o.start).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
            : new Date(o.start).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
          const n = new Notification({ title: o.title || 'Rendez-vous', body: [when, o.location].filter(Boolean).join(' · ') })
          n.on('click', () => {
            const w = BrowserWindow.getAllWindows()[0]
            if (!w) return
            if (w.isMinimized()) w.restore()
            w.show()
            w.focus()
            w.webContents.send(IPC.calendarOpen, o.allDay ? o.start : dayKey(new Date(o.start)))
          })
          n.show()
        }
      }
    } finally {
      lastTick = nowMs
    }
  }, 20_000)

  const lastFolder = () => setting(db, 'last_export_dir') ?? app.getPath('documents')
  const nextColor = () => EVENT_COLORS[(store.listCalendars(db).length + 2) % EVENT_COLORS.length].hex

  const api: { [K in keyof CalendarApi]: (w: BrowserWindow | null, ...args: Parameters<CalendarApi[K]>) => ReturnType<CalendarApi[K]> | Awaited<ReturnType<CalendarApi[K]>> } = {
    calendars: () => store.listCalendars(db),
    saveCalendar: (_w, c) => {
      const saved = store.saveCalendar(db, c)
      broadcast(IPC.calendarChanged)
      return saved
    },
    deleteCalendar: (_w, id) => {
      store.setCalendarDeleted(db, id, true)
      changed(eventIds(id))
    },
    restoreCalendar: (_w, id) => {
      store.setCalendarDeleted(db, id, false)
      changed(eventIds(id))
    },
    subscribe: async (_w, url, name, color) => {
      const text = await download(url)
      const parsed = parseIcs(text)
      const cal = store.saveCalendar(db, { name: name.trim() || parsed.name || 'Calendrier abonné', color }, { source: 'subscription', url: subscriptionUrl(url) })
      store.replaceSubscription(db, cal.id, parsed.events)
      broadcast(IPC.calendarChanged)
      return store.getCalendar(db, cal.id)!
    },
    sync: async (_w, id) => {
      if (id === undefined) await syncAll()
      else {
        await syncOne(id)
        broadcast(IPC.calendarChanged)
      }
    },
    events: (_w, from, to) => store.eventsBetween(db, from, to),
    createEvent: (_w, input) => {
      const id = store.createEvent(db, input)
      changed([id])
      return id
    },
    updateEvent: (_w, id, input) => {
      store.updateEvent(db, id, input)
      changed([id])
    },
    snapshot: (_w, id) => store.eventSnapshot(db, id),
    restoreSnapshot: (_w, s) => {
      store.restoreSnapshot(db, s)
      changed([s.id])
    },
    deleteEvent: (_w, id) => {
      store.setEventDeleted(db, id, true)
      changed([id])
    },
    restoreEvent: (_w, id) => {
      store.setEventDeleted(db, id, false)
      changed([id])
    },
    skipOccurrence: (_w, id, occurrence, skip) => {
      store.skipOccurrence(db, id, occurrence, skip)
      changed([id])
    },
    importFile: async (w, path, calendarId) => {
      let file = path
      if (!file) {
        const options = { title: 'Importer un calendrier', defaultPath: lastFolder(), filters: [{ name: 'Calendrier', extensions: ['ics'] }], properties: ['openFile' as const] }
        const res = w ? await dialog.showOpenDialog(w, options) : await dialog.showOpenDialog(options)
        if (res.canceled || !res.filePaths[0]) return null
        file = res.filePaths[0]
      }
      if (!/\.ics$/i.test(file)) throw new Error('Ce fichier n’est pas un calendrier (.ics).')
      const parsed = parseIcs(readFileSync(file, 'utf8'))
      if (!parsed.events.length) throw new Error('Aucun rendez-vous dans ce fichier.')
      const target = calendarId ?? store.saveCalendar(db, { name: parsed.name ?? basename(file).replace(/\.ics$/i, ''), color: nextColor() }).id
      const count = store.importEvents(db, target, parsed.events)
      changed(eventIds(target))
      return { count, calendarId: target }
    },
    exportFile: async (w, ids) => {
      const name = ids?.length === 1 ? (store.getCalendar(db, ids[0])?.name ?? 'Calendrier') : 'Calendrier m·deko'
      const options = { title: 'Exporter le calendrier', defaultPath: join(lastFolder(), `${name.replace(/[/\\:*?"<>|]/g, '-')}.ics`), filters: [{ name: 'Calendrier', extensions: ['ics'] }] }
      const res = w ? await dialog.showSaveDialog(w, options) : await dialog.showSaveDialog(options)
      if (res.canceled || !res.filePath) return null
      writeFileSync(res.filePath, writeIcs(name, store.exportEvents(db, ids)), 'utf8')
      return res.filePath
    },
    macState: () => macState(),
    macCalendars: async () => (isMac ? macCalendars() : []),
    setMacCalendar: async (_w, name) => {
      if (!isMac) return macState()
      const old = macTarget()
      if (old && old !== name) {
        // Les copies déjà faites quittent l'ancien calendrier.
        const rows = db.prepare('SELECT id, mac_uid FROM calendar_events WHERE mac_uid IS NOT NULL').all() as { id: number; mac_uid: string }[]
        queue = queue.then(async () => {
          for (const r of rows) await deleteMacEvent(old, r.mac_uid).catch(() => undefined)
        })
        db.prepare('UPDATE calendar_events SET mac_uid = NULL').run()
      }
      setSetting(db, 'calendar_mac_target', name)
      setSetting(db, 'calendar_mac_error', null)
      if (name) pushAll()
      return macState()
    },
    quickAdd: async (_w, text) => {
      const key = requireOpenRouterKey(db)
      checkCap(db, 1)
      const { chatModel } = getAiSettings(db)
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content:
            `Tu tiens le calendrier de Mélanie, décoratrice d'intérieur. ${nowLine()} ` +
            'Ajoute les rendez-vous qu’elle décrit avec add_event (ou modifie-les avec list_events puis update_event). ' +
            'Un jour de la semaine ou une date sans année désigne la prochaine fois à venir. Sans heure de fin : 1 heure. ' +
            'Écris le titre comme dans un agenda (« RDV Mme Durand – métré salon »), et le lieu à part. ' +
            'Si la demande n’est pas assez précise (pas de jour), n’ajoute rien et dis en une phrase ce qui manque. ' +
            'Après coup, réponds en une phrase courte, sans formule de politesse.'
        },
        { role: 'user', content: text }
      ]
      const created: number[] = []
      let reply = ''
      let cost = 0
      let model = chatModel
      try {
        for (let round = 0; round < 4; round++) {
          const out = await chatCompletion(key, fetchJson, { model: chatModel, messages, tools: store.CALENDAR_TOOLS }, AbortSignal.timeout(90_000))
          cost += out.costCents
          model = out.model
          reply = out.text
          if (!out.toolCalls.length) break
          messages.push({ role: 'assistant', content: out.text || null, tool_calls: out.toolCalls })
          for (const call of out.toolCalls) {
            let result: string
            try {
              const r = store.runCalendarTool(db, call.function.name, JSON.parse(call.function.arguments || '{}') as Record<string, unknown>, null)
              result = r?.result ?? 'Outil inconnu.'
              if (r?.changed.length) {
                created.push(...r.changed)
                changed(r.changed)
              }
            } catch (e) {
              result = `Erreur : ${(e as Error).message}`
            }
            messages.push({ role: 'tool', tool_call_id: call.id, content: result })
          }
        }
      } finally {
        recordUsage(db, 'chat', model, cost)
      }
      return { created, reply: reply.trim() }
    }
  }

  const eventIds = (calendarId: number) =>
    (db.prepare('SELECT id FROM calendar_events WHERE calendar_id = ?').all(calendarId) as { id: number }[]).map((r) => r.id)

  ipcMain.handle(IPC.calendar, (e, method: string, ...args: unknown[]) => {
    if (!(CALENDAR_METHODS as readonly string[]).includes(method)) throw new Error(`Méthode inconnue : ${method}`)
    const fn = api[method as keyof CalendarApi] as (w: BrowserWindow | null, ...a: unknown[]) => unknown
    return fn(BrowserWindow.fromWebContents(e.sender), ...args)
  })
}
