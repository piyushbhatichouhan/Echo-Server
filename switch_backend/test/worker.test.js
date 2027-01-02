import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.js';

function createMockD1() {
  let deviceRow = null;
  const eventRows = [];
  let nextId = 1;

  return {
    deviceRow: () => deviceRow,
    eventRows: () => eventRows,
    prepare(sql) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      return {
        bind(...args) {
          return {
            async first() {
              if (normalized.startsWith('SELECT * FROM device_state WHERE id = ?')) {
                return deviceRow && deviceRow.id === args[0] ? { ...deviceRow } : null;
              }
              return null;
            },
            async run() {
              if (normalized.startsWith('INSERT INTO device_state (id, availability, updated_at)')) {
                const [availability, updatedAt] = args;
                deviceRow = {
                  ...(deviceRow || {
                    id: 'main',
                    power_state: 'UNKNOWN',
                    fsm_state: 'UNKNOWN',
                    auto_recovery: 1,
                    manual_off_hold: 0,
                    boot_attempts: 0,
                    uptime_sec: 0,
                  }),
                  id: 'main',
                  availability,
                  updated_at: updatedAt,
                };
              } else if (normalized.startsWith('INSERT INTO device_state (')) {
                const [
                  power_state,
                  fsm_state,
                  auto_recovery,
                  manual_off_hold,
                  adc_raw,
                  pin_voltage,
                  source_voltage,
                  rssi,
                  boot_attempts,
                  uptime_sec,
                  raw_json,
                  updated_at,
                ] = args;
                deviceRow = {
                  id: 'main',
                  availability: 'online',
                  power_state,
                  fsm_state,
                  auto_recovery,
                  manual_off_hold,
                  adc_raw,
                  pin_voltage,
                  source_voltage,
                  rssi,
                  boot_attempts,
                  uptime_sec,
                  raw_json,
                  updated_at,
                };
              } else if (normalized.startsWith('INSERT INTO event_logs')) {
                const [event_type, source, power_state, fsm_state, details, payload_json, created_at] = args;
                eventRows.push({
                  id: nextId++,
                  event_type,
                  source,
                  power_state,
                  fsm_state,
                  details,
                  payload_json,
                  created_at,
                });
              } else if (normalized === 'DELETE FROM event_logs') {
                eventRows.length = 0;
              }
              return { success: true };
            },
            async all() {
              if (normalized.includes('FROM event_logs')) {
                const sorted = [...eventRows].sort((a, b) => b.id - a.id);
                if (normalized.includes('WHERE event_type = ?')) {
                  const [type, limit, offset] = args;
                  return {
                    results: sorted.filter((r) => r.event_type === type).slice(offset, offset + limit),
                  };
                }
                const [limit, offset] = args;
                return { results: sorted.slice(offset, offset + limit) };
              }
              return { results: [] };
            },
          };
        },
        async run() {
          if (normalized === 'DELETE FROM event_logs') {
            eventRows.length = 0;
          }
          return { success: true };
        },
      };
    },
  };
}

function makeEnv(db) {
  return {
    DB: db,
    WEBHOOK_SECRET: 'hook-secret',
    DASHBOARD_PASSWORD: 'admin-password',
    AUTH_SECRET: 'jwt-signing-secret',
    EMQX_API_URL: 'https://broker.emqx.test:8443/api/v5',
    EMQX_APP_ID: 'app123',
    EMQX_APP_SECRET: 'sec456',
    MQTT_TOPIC_PREFIX: 'echo/switch',
    ALLOWED_ORIGIN: '*',
  };
}

test('webhook ingests status, event, and LWT availability transitions', async () => {
  const db = createMockD1();
  const env = makeEnv(db);
  const app = createApp();

  // Unauthorized webhook rejected
  const badRes = await app.fetch(
    new Request('https://worker.test/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'wrong' },
      body: JSON.stringify({ topic: 'echo/switch/status', payload: '{}' }),
    }),
    env,
  );
  assert.equal(badRes.status, 401);

  // Status update
  const statusRes = await app.fetch(
    new Request('https://worker.test/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook-secret' },
      body: JSON.stringify({
        topic: 'echo/switch/status',
        payload: JSON.stringify({
          power: 'ON',
          fsm: 'PC_RUNNING',
          autoRecovery: true,
          manualOffHold: false,
          adc: 472,
          pinV: 1.52,
          srcV: 3.04,
          rssi: -55,
          attempts: 0,
          uptimeSec: 600,
        }),
      }),
    }),
    env,
  );
  assert.equal(statusRes.status, 200);
  assert.equal(db.deviceRow().power_state, 'ON');
  assert.equal(db.deviceRow().adc_raw, 472);

  // Event ingestion
  const eventRes = await app.fetch(
    new Request('https://worker.test/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook-secret' },
      body: JSON.stringify({
        topic: 'echo/switch/event',
        payload: { event: 'PC_BOOT_CONFIRMED', power: 'ON', fsm: 'PC_RUNNING', details: 'PWR_LED active' },
      }),
    }),
    env,
  );
  assert.equal(eventRes.status, 200);
  assert.equal(db.eventRows().length, 1);
  assert.equal(db.eventRows()[0].event_type, 'PC_BOOT_CONFIRMED');

  // Availability LWT offline creates event log once
  await app.fetch(
    new Request('https://worker.test/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook-secret' },
      body: JSON.stringify({ topic: 'echo/switch/availability', payload: 'offline' }),
    }),
    env,
  );
  assert.equal(db.deviceRow().availability, 'offline');
  assert.equal(db.eventRows().length, 2);
  assert.equal(db.eventRows()[1].event_type, 'ESP_OFFLINE');
});

test('auth protects status, logs, and command guards', async () => {
  const db = createMockD1();
  const env = makeEnv(db);
  const published = [];
  const app = createApp({
    fetchImpl: async (url, init) => {
      published.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ id: 'msg-1' }), { status: 200 });
    },
  });

  // Unauthenticated /api/status denied
  const unauthRes = await app.fetch(new Request('https://worker.test/api/status'), env);
  assert.equal(unauthRes.status, 401);

  // Login
  const loginRes = await app.fetch(
    new Request('https://worker.test/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'admin-password' }),
    }),
    env,
  );
  assert.equal(loginRes.status, 200);
  const { token } = await loginRes.json();
  assert.ok(token);

  // Seed PC ON status
  await app.fetch(
    new Request('https://worker.test/api/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook-secret' },
      body: JSON.stringify({
        topic: 'echo/switch/status',
        payload: { power: 'ON', fsm: 'PC_RUNNING', autoRecovery: true, manualOffHold: false },
      }),
    }),
    env,
  );

  // POWER_ON blocked when already ON
  const dupOnRes = await app.fetch(
    new Request('https://worker.test/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ cmd: 'POWER_ON' }),
    }),
    env,
  );
  assert.equal(dupOnRes.status, 409);

  // GRACEFUL_OFF succeeds and calls EMQX /publish
  const offRes = await app.fetch(
    new Request('https://worker.test/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ cmd: 'GRACEFUL_OFF' }),
    }),
    env,
  );
  assert.equal(offRes.status, 200);
  assert.equal(published.length, 1);
  assert.equal(published[0].url, 'https://broker.emqx.test:8443/api/v5/publish');
  assert.equal(published[0].body.topic, 'echo/switch/command');
  assert.equal(published[0].body.retain, false);
  assert.deepEqual(JSON.parse(published[0].body.payload), { cmd: 'GRACEFUL_OFF' });

  // Logs API returns dashboard command log
  const logsRes = await app.fetch(
    new Request('https://worker.test/api/logs', {
      headers: { Authorization: `Bearer ${token}` },
    }),
    env,
  );
  assert.equal(logsRes.status, 200);
  const logsBody = await logsRes.json();
  assert.equal(logsBody.logs[0].event_type, 'DASHBOARD_GRACEFUL_OFF');
});

