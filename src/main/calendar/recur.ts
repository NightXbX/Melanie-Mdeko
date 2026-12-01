// Évènements répétés : dates d'une règle iCal (RRULE) comprises dans une période.
// Couvre ce que produisent le Calendrier d'Apple, Google et Outlook : FREQ, INTERVAL, COUNT, UNTIL, BYDAY
// (avec rang pour les mois : 2TU, -1FR), BYMONTHDAY, BYMONTH. Les heures restent celles de l'ordinateur
// (un rendez-vous à 10 h reste à 10 h après le changement d'heure).

import { dayKey, parseDay } from '@shared/calendar'

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const MAX_STEPS = 50_000

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  count: number | null
  until: number | null
  byDay: { day: number; nth: number }[]
  byMonthDay: number[]
  byMonth: number[]
}

export function parseRrule(rrule: string): Rule | null {
  const parts = Object.fromEntries(
    rrule
      .replace(/^RRULE:/i, '')
      .split(';')
      .map((p) => p.split('='))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k.toUpperCase(), v.toUpperCase()])
  )
  const freq = parts.FREQ
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null
  let until: number | null = null
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/.exec(parts.UNTIL)
    if (m) {
      const [, y, mo, d, h, mi, s, z] = m
      until =
        h === undefined
          ? new Date(+y, +mo - 1, +d, 23, 59, 59).getTime()
          : z
            ? Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)
            : new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime()
    }
  }
  const byDay = (parts.BYDAY ?? '')
    .split(',')
    .filter(Boolean)
    .flatMap((v: string) => {
      const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(v)
      const day = m ? WEEKDAYS.indexOf(m[2]) : -1
      return day < 0 ? [] : [{ day, nth: m![1] ? Number(m![1]) : 0 }]
    })
  const list = (v: string | undefined) => (v ?? '').split(',').filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n !== 0)
  return {
    freq: freq as Rule['freq'],
    interval: Math.max(1, Number(parts.INTERVAL) || 1),
    count: parts.COUNT ? Math.max(1, Number(parts.COUNT)) : null,
    until,
    byDay,
    byMonthDay: list(parts.BYMONTHDAY),
    byMonth: list(parts.BYMONTH)
  }
}

// Jours du mois (année, mois) qui correspondent à la règle, dans l'ordre.
function monthDays(rule: Rule, year: number, month: number, startDay: number): number[] {
  const last = new Date(year, month + 1, 0).getDate()
  let days: number[]
  if (rule.byMonthDay.length) {
    days = rule.byMonthDay.map((d) => (d > 0 ? d : last + 1 + d)).filter((d) => d >= 1 && d <= last)
  } else if (rule.byDay.length) {
    days = []
    for (const { day, nth } of rule.byDay) {
      const matches: number[] = []
      for (let d = 1; d <= last; d++) if (new Date(year, month, d).getDay() === day) matches.push(d)
      if (nth === 0) days.push(...matches)
      else {
        const pick = nth > 0 ? matches[nth - 1] : matches[matches.length + nth]
        if (pick) days.push(pick)
      }
    }
  } else {
    days = startDay <= last ? [startDay] : []
  }
  return [...new Set(days)].sort((a, b) => a - b)
}

// Débuts des occurrences (Date locales) qui commencent avant `to` et finissent après `from`.
export function expand(start: Date, durationMs: number, rrule: string, from: Date, to: Date): Date[] {
  const rule = parseRrule(rrule)
  if (!rule) return start.getTime() < to.getTime() && start.getTime() + durationMs > from.getTime() ? [start] : []
  const h = start.getHours()
  const mi = start.getMinutes()
  const s = start.getSeconds()
  const out: Date[] = []
  let produced = 0
  const at = (y: number, m: number, d: number) => new Date(y, m, d, h, mi, s)

  // Renvoie false quand il faut s'arrêter.
  const take = (date: Date): boolean => {
    if (date.getTime() < start.getTime()) return true
    if (rule.until !== null && date.getTime() > rule.until) return false
    if (rule.count !== null && produced >= rule.count) return false
    produced++
    if (date.getTime() >= to.getTime()) return false
    if (date.getTime() + durationMs > from.getTime()) out.push(date)
    return true
  }

  for (let step = 0; step < MAX_STEPS; step++) {
    let dates: Date[]
    if (rule.freq === 'DAILY') {
      dates = [at(start.getFullYear(), start.getMonth(), start.getDate() + step * rule.interval)]
    } else if (rule.freq === 'WEEKLY') {
      // Semaine commençant le lundi, comme en France.
      const monday = start.getDate() - ((start.getDay() + 6) % 7) + step * 7 * rule.interval
      const days = rule.byDay.length ? [...new Set(rule.byDay.map((b) => b.day))] : [start.getDay()]
      dates = days.map((d) => at(start.getFullYear(), start.getMonth(), monday + ((d + 6) % 7))).sort((a, b) => a.getTime() - b.getTime())
    } else if (rule.freq === 'MONTHLY') {
      const first = new Date(start.getFullYear(), start.getMonth() + step * rule.interval, 1)
      if (rule.byMonth.length && !rule.byMonth.includes(first.getMonth() + 1)) continue
      dates = monthDays(rule, first.getFullYear(), first.getMonth(), start.getDate()).map((d) => at(first.getFullYear(), first.getMonth(), d))
    } else {
      const year = start.getFullYear() + step * rule.interval
      const months = rule.byMonth.length ? rule.byMonth.map((m) => m - 1) : [start.getMonth()]
      dates = months.flatMap((m) =>
        rule.byDay.length || rule.byMonthDay.length
          ? monthDays(rule, year, m, start.getDate()).map((d) => at(year, m, d))
          : // 29 février : seulement les années bissextiles.
            new Date(year, m, start.getDate()).getMonth() === m
            ? [at(year, m, start.getDate())]
            : []
      )
    }
    for (const d of dates) if (!take(d)) return out
    // Sans fin ni nombre, on s'arrête une fois la période dépassée.
    if (dates.length && dates[0].getTime() >= to.getTime()) return out
  }
  return out
}

// Occurrences d'un évènement, avec leur début d'origine au même format que l'évènement (ISO ou jour).
export function occurrences(
  e: { start: string; end: string; allDay: boolean; rrule: string | null; exdates: string[] },
  from: Date,
  to: Date
): { start: string; end: string }[] {
  const start = e.allDay ? parseDay(e.start) : new Date(e.start)
  const end = e.allDay ? parseDay(e.end) : new Date(e.end)
  const duration = Math.max(0, end.getTime() - start.getTime())
  if (!e.rrule) return start.getTime() < to.getTime() && Math.max(end.getTime(), start.getTime() + 1) > from.getTime() ? [{ start: e.start, end: e.end }] : []
  const skip = new Set(e.exdates.map((x) => (e.allDay ? x.slice(0, 10) : new Date(x).getTime().toString())))
  return expand(start, duration, e.rrule, from, to).flatMap((d) => {
    if (e.allDay) {
      const days = Math.round(duration / 86_400_000)
      const key = dayKey(d)
      if (skip.has(key)) return []
      return [{ start: key, end: dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days)) }]
    }
    if (skip.has(d.getTime().toString())) return []
    return [{ start: d.toISOString(), end: new Date(d.getTime() + duration).toISOString() }]
  })
}
