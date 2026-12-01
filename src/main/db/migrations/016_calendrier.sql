-- Calendrier : ses propres calendriers (modifiables) et les calendriers abonnés (Apple, Google, Outlook…,
-- lus par leur lien iCal et rafraîchis tout seuls, en lecture seule).
CREATE TABLE calendars (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local', -- local | subscription
  url TEXT, -- lien iCal d'un abonnement (https://… ou webcal://…)
  visible INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT,
  sync_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

-- Horaires en UTC (ISO 8601) ; journée entière : dates « AAAA-MM-JJ », fin exclue (comme le format iCal).
CREATE TABLE calendar_events (
  id INTEGER PRIMARY KEY,
  calendar_id INTEGER NOT NULL REFERENCES calendars(id),
  uid TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  color TEXT, -- couleur propre à l'évènement (sinon celle du calendrier)
  reminders TEXT, -- JSON : minutes avant le début, ex. [15, 1440]
  rrule TEXT, -- répétition (règle iCal RRULE)
  exdates TEXT, -- JSON : occurrences supprimées (début de l'occurrence)
  recurrence_id TEXT, -- occurrence modifiée d'un évènement répété (début d'origine)
  project_id INTEGER REFERENCES projects(id),
  mac_uid TEXT, -- identifiant de la copie dans le Calendrier du Mac
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);
CREATE INDEX calendar_events_range ON calendar_events (calendar_id, start_at);
CREATE INDEX calendar_events_uid ON calendar_events (uid);

INSERT INTO calendars (name, color, source, sort) VALUES ('Rendez-vous', '#BFB6A3', 'local', 0);
