// Copie des rendez-vous dans le Calendrier du Mac, par AppleScript. Mélanie choisit un de ses calendriers
// (iCloud, Google…) : le Mac le synchronise ensuite avec son iPhone. macOS demande une seule fois
// l'autorisation « Automatisation » (comme pour Mail).

import { execFile } from 'node:child_process'
import { dayKey, parseDay } from '@shared/calendar'

export interface MacEvent {
  macUid: string | null
  title: string
  location: string
  notes: string
  start: string
  end: string
  allDay: boolean
  reminders: number[]
  rrule: string | null
}

function osascript(script: string, args: string[], timeout = 60_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('osascript', ['-e', script, ...args], { timeout }, (error, out, stderr) => {
      if (!error) return resolve(out.trim())
      if (/-1743|not authori[sz]ed/i.test(stderr)) {
        reject(new Error('Mdeko n’a pas l’autorisation d’utiliser Calendrier. Autorisez-la dans Réglages Système › Confidentialité et sécurité › Automatisation.'))
      } else if (/-1728|Can’t get calendar|Can't get calendar/i.test(stderr)) {
        reject(new Error('Le calendrier choisi n’existe plus dans Calendrier : choisissez-en un autre.'))
      } else reject(new Error('Calendrier n’a pas pu enregistrer le rendez-vous.'))
    })
  )
}

// Calendriers du Mac où l'on peut écrire.
export async function macCalendars(): Promise<string[]> {
  const out = await osascript(
    `tell application "Calendar"
  set theNames to {}
  repeat with c in calendars
    if writable of c then set end of theNames to (name of c)
  end repeat
  set AppleScript's text item delimiters to linefeed
  return theNames as text
end tell`,
    []
  )
  return [...new Set(out.split('\n').map((s) => s.trim()).filter(Boolean))]
}

// Date AppleScript construite pièce par pièce (indépendante de la langue du Mac).
const DATE_HANDLER = `
on mkdate(y, m, d, hh, mm)
  set theDate to current date
  set day of theDate to 1
  set year of theDate to (y as integer)
  set month of theDate to (m as integer)
  set day of theDate to (d as integer)
  set hours of theDate to (hh as integer)
  set minutes of theDate to (mm as integer)
  set seconds of theDate to 0
  return theDate
end mkdate`

const UPSERT = `${DATE_HANDLER}
on run argv
  set calName to item 1 of argv
  set theUid to item 2 of argv
  set theStart to my mkdate(item 3 of argv, item 4 of argv, item 5 of argv, item 6 of argv, item 7 of argv)
  set theEnd to my mkdate(item 8 of argv, item 9 of argv, item 10 of argv, item 11 of argv, item 12 of argv)
  set isAllDay to (item 13 of argv) is "1"
  set theTitle to item 14 of argv
  set theLocation to item 15 of argv
  set theNotes to item 16 of argv
  set theRule to item 17 of argv
  set AppleScript's text item delimiters to ","
  set theAlarms to text items of (item 18 of argv)
  set AppleScript's text item delimiters to ""
  tell application "Calendar"
    set theCal to calendar calName
    set theEvent to missing value
    if theUid is not "" then
      set found to (every event of theCal whose uid is theUid)
      if (count of found) > 0 then set theEvent to item 1 of found
    end if
    if theEvent is missing value then
      set theEvent to make new event at end of events of theCal with properties {summary:theTitle, start date:theStart, end date:theEnd}
    end if
    tell theEvent
      set summary to theTitle
      set start date to theStart
      set end date to theEnd
      set allday event to isAllDay
      set location to theLocation
      set description to theNotes
      set recurrence to theRule
      delete every display alarm
      repeat with a in theAlarms
        if (a as text) is not "" then make new display alarm at end of display alarms with properties {trigger interval:(a as integer)}
      end repeat
    end tell
    return uid of theEvent
  end tell
end run`

const DELETE = `
on run argv
  tell application "Calendar"
    set theCal to calendar (item 1 of argv)
    delete (every event of theCal whose uid is (item 2 of argv))
  end tell
end run`

const parts = (s: string, allDay: boolean) => {
  const d = allDay ? parseDay(s) : new Date(s)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].map(String)
}

// Crée ou met à jour l'évènement ; renvoie son identifiant dans Calendrier.
export async function upsertMacEvent(calendar: string, e: MacEvent): Promise<string> {
  // Calendrier compte les alarmes en minutes depuis le début (négatif = avant) ; journée entière : depuis minuit.
  const alarms = e.reminders.map((m) => (e.allDay ? 9 * 60 - m : -m))
  // Journée entière : Calendrier attend comme fin le dernier jour (chez nous, le lendemain).
  const last = parseDay(e.end)
  last.setDate(last.getDate() - 1)
  const end = e.allDay ? dayKey(last) : e.end
  return osascript(UPSERT, [
    calendar,
    e.macUid ?? '',
    ...parts(e.start, e.allDay),
    ...parts(end, e.allDay),
    e.allDay ? '1' : '0',
    e.title || 'Sans titre',
    e.location,
    e.notes,
    e.rrule ?? '',
    alarms.join(',')
  ])
}

export async function deleteMacEvent(calendar: string, macUid: string): Promise<void> {
  await osascript(DELETE, [calendar, macUid])
}
