-- Live snapshot of the ESP8266 switch controller (single row id = 'main')
CREATE TABLE IF NOT EXISTS device_state (
  id TEXT PRIMARY KEY,
  availability TEXT NOT NULL DEFAULT 'unknown',
  power_state TEXT NOT NULL DEFAULT 'UNKNOWN',
  fsm_state TEXT NOT NULL DEFAULT 'UNKNOWN',
  auto_recovery INTEGER NOT NULL DEFAULT 1,
  manual_off_hold INTEGER NOT NULL DEFAULT 0,
  adc_raw INTEGER,
  pin_voltage REAL,
  source_voltage REAL,
  rssi INTEGER,
  boot_attempts INTEGER NOT NULL DEFAULT 0,
  uptime_sec INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT,
  updated_at TEXT NOT NULL
);

-- Persistent audit & power-outage event history
CREATE TABLE IF NOT EXISTS event_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  source TEXT NOT NULL,
  power_state TEXT,
  fsm_state TEXT,
  details TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_logs_created_at
  ON event_logs (created_at DESC, id DESC);

