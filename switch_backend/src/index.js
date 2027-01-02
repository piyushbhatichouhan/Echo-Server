import { constantTimeEqual, signToken, verifyToken } from './auth.js';
import { publishEmqxCommand } from './emqx.js';

const VALID_COMMANDS = new Set([
  'POWER_ON',
  'GRACEFUL_OFF',
  'FORCE_OFF',
  'SET_AUTO_RECOVERY',
  'CLEAR_LOCKOUT',
  'REQUEST_STATUS',
]);





function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(env),
    },
  });
}

function getSigningSecret(env) {
  return env.AUTH_SECRET || env.DASHBOARD_PASSWORD;
}

function parseWebhookPayload(raw) {
  if (raw === null || raw === undefined) {
    return { text: '', json: null };
  }
  if (typeof raw === 'object') {
    return { text: JSON.stringify(raw), json: raw };
  }
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { text: trimmed, json: JSON.parse(trimmed) };
    } catch {
      return { text: trimmed, json: null };
    }
  }
  return { text: trimmed, json: null };
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function requireAuth(request, env) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return verifyToken(token, getSigningSecret(env));
}

async function getCurrentDeviceRow(db) {
  return db.prepare('SELECT * FROM device_state WHERE id = ?').bind('main').first();
}

async function insertEventLog(db, { eventType, source, powerState, fsmState, details, payloadJson, nowIso }) {
  await db
    .prepare(
      `INSERT INTO event_logs
         (event_type, source, power_state, fsm_state, details, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      eventType,
      source,
      powerState ?? null,
      fsmState ?? null,
      details ?? null,
      payloadJson ?? null,
      nowIso,
    )
    .run();
}

async function handleWebhook(request, env) {
  const providedSecret =
    request.headers.get('X-Webhook-Secret') ||
    new URL(request.url).searchParams.get('secret') ||
    '';

  if (!env.WEBHOOK_SECRET || !constantTimeEqual(providedSecret, env.WEBHOOK_SECRET)) {
    return jsonResponse(env, { error: 'Unauthorized webhook request' }, 401);
  }

  const body = await readJsonBody(request);
  if (!body || typeof body.topic !== 'string') {
    return jsonResponse(env, { error: 'Expected JSON body with topic and payload' }, 400);
  }

  const prefix = (env.MQTT_TOPIC_PREFIX || 'echo/switch').replace(/\/+$/g, '');
  const topic = body.topic;
  const nowIso = new Date().toISOString();
  const { text: rawText, json: parsed } = parseWebhookPayload(body.payload);

  if (topic === `${prefix}/availability`) {
    const availability = rawText.toLowerCase() === 'online' ? 'online' : 'offline';
    const existing = await getCurrentDeviceRow(env.DB);
    const prevAvailability = existing?.availability || 'unknown';

    await env.DB.prepare(
      `INSERT INTO device_state (id, availability, updated_at)
       VALUES ('main', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         availability = excluded.availability,
         updated_at = excluded.updated_at`,
    )
      .bind(availability, nowIso)
      .run();

    if (prevAvailability !== availability) {
      await insertEventLog(env.DB, {
        eventType: availability === 'online' ? 'ESP_ONLINE' : 'ESP_OFFLINE',
        source: 'mqtt_lwt',
        powerState: existing?.power_state ?? null,
        fsmState: existing?.fsm_state ?? null,
        details: availability === 'online' ? 'ESP8266 connected to MQTT' : 'ESP8266 disconnected (LWT)',
        payloadJson: JSON.stringify({ availability, clientid: body.clientid || null }),
        nowIso,
      });
    }

    return jsonResponse(env, { ok: true, handled: 'availability', availability });
  }

  if (topic === `${prefix}/status` && parsed) {
    await env.DB.prepare(
      `INSERT INTO device_state (
         id, availability, power_state, fsm_state, auto_recovery, manual_off_hold,
         adc_raw, pin_voltage, source_voltage, rssi, boot_attempts, uptime_sec, raw_json, updated_at
       ) VALUES ('main', 'online', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         availability = 'online',
         power_state = excluded.power_state,
         fsm_state = excluded.fsm_state,
         auto_recovery = excluded.auto_recovery,
         manual_off_hold = excluded.manual_off_hold,
         adc_raw = excluded.adc_raw,
         pin_voltage = excluded.pin_voltage,
         source_voltage = excluded.source_voltage,
         rssi = excluded.rssi,
         boot_attempts = excluded.boot_attempts,
         uptime_sec = excluded.uptime_sec,
         raw_json = excluded.raw_json,
         updated_at = excluded.updated_at`,
    )
      .bind(
        String(parsed.power || 'UNKNOWN'),
        String(parsed.fsm || 'UNKNOWN'),
        parsed.autoRecovery === false ? 0 : 1,
        parsed.manualOffHold === true ? 1 : 0,
        Number.isFinite(parsed.adc) ? Math.trunc(parsed.adc) : null,
        typeof parsed.pinV === 'number' ? parsed.pinV : null,
        typeof parsed.srcV === 'number' ? parsed.srcV : null,
        Number.isFinite(parsed.rssi) ? Math.trunc(parsed.rssi) : null,
        Number.isFinite(parsed.attempts) ? Math.trunc(parsed.attempts) : 0,
        Number.isFinite(parsed.uptimeSec) ? Math.trunc(parsed.uptimeSec) : 0,
        rawText,
        nowIso,
      )
      .run();

    return jsonResponse(env, { ok: true, handled: 'status' });
  }

  if (topic === `${prefix}/event` && parsed) {
    const eventType = String(parsed.event || 'ESP_EVENT');
    await insertEventLog(env.DB, {
      eventType,
      source: 'esp8266',
      powerState: parsed.power ? String(parsed.power) : null,
      fsmState: parsed.fsm ? String(parsed.fsm) : null,
      details: parsed.details ? String(parsed.details) : null,
      payloadJson: rawText,
      nowIso,
    });

    return jsonResponse(env, { ok: true, handled: 'event', eventType });
  }

  return jsonResponse(env, { ok: true, ignored: true, topic });
}

async function handleLogin(request, env) {
  const body = await readJsonBody(request);
  const password = body?.password || '';
  if (!env.DASHBOARD_PASSWORD) {
    return jsonResponse(env, { error: 'DASHBOARD_PASSWORD is not configured' }, 500);
  }
  if (!constantTimeEqual(String(password), env.DASHBOARD_PASSWORD)) {
    return jsonResponse(env, { error: 'Invalid password' }, 401);
  }
  const token = await signToken({ role: 'admin' }, getSigningSecret(env));
  return jsonResponse(env, { ok: true, token, expiresInSec: 7 * 24 * 3600 });
}

async function handleGetStatus(env) {
  const row = await getCurrentDeviceRow(env.DB);
  const nowMs = Date.now();
  const updatedMs = row?.updated_at ? Date.parse(row.updated_at) : 0;
  const ageSec = updatedMs ? Math.max(0, Math.floor((nowMs - updatedMs) / 1000)) : null;

  return jsonResponse(env, {
    ok: true,
    serverTime: new Date(nowMs).toISOString(),
    device: row
      ? {
          availability: row.availability,
          powerState: row.power_state,
          fsmState: row.fsm_state,
          autoRecovery: row.auto_recovery === 1,
          manualOffHold: row.manual_off_hold === 1,
          adcRaw: row.adc_raw,
          pinVoltage: row.pin_voltage,
          sourceVoltage: row.source_voltage,
          rssi: row.rssi,
          bootAttempts: row.boot_attempts,
          uptimeSec: row.uptime_sec,
          updatedAt: row.updated_at,
          stale: row.availability === 'online' && ageSec !== null && ageSec > 90,
          ageSec,
        }
      : null,
  });
}

async function handleGetLogs(request, env) {
  const url = new URL(request.url);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
  const eventType = url.searchParams.get('type');

  let result;
  if (eventType) {
    result = await env.DB.prepare(
      `SELECT id, event_type, source, power_state, fsm_state, details, payload_json, created_at
       FROM event_logs
       WHERE event_type = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(eventType, limit, offset)
      .all();
  } else {
    result = await env.DB.prepare(
      `SELECT id, event_type, source, power_state, fsm_state, details, payload_json, created_at
       FROM event_logs
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(limit, offset)
      .all();
  }

  return jsonResponse(env, {
    ok: true,
    logs: result.results || [],
    limit,
    offset,
  });
}

async function handleCommand(request, env, fetchImpl) {
  const body = await readJsonBody(request);
  const cmd = String(body?.cmd || '').toUpperCase();

  if (!VALID_COMMANDS.has(cmd)) {
    return jsonResponse(env, { error: `Unsupported command: ${cmd}` }, 400);
  }

  const device = await getCurrentDeviceRow(env.DB);
  const force = body?.force === true;

  if (!force && device) {
    if (cmd === 'POWER_ON' && device.power_state === 'ON') {
      return jsonResponse(env, { error: 'PC is already ON' }, 409);
    }
    if ((cmd === 'GRACEFUL_OFF' || cmd === 'FORCE_OFF') && device.power_state === 'OFF') {
      return jsonResponse(env, { error: 'PC is already OFF' }, 409);
    }
  }

  const mqttPayload = { cmd };
  if (cmd === 'SET_AUTO_RECOVERY') {
    if (typeof body?.value !== 'boolean') {
      return jsonResponse(env, { error: 'SET_AUTO_RECOVERY requires boolean value' }, 400);
    }
    mqttPayload.value = body.value;
  }

  const prefix = (env.MQTT_TOPIC_PREFIX || 'echo/switch').replace(/\/+$/g, '');
  const publishResult = await publishEmqxCommand(env, `${prefix}/command`, mqttPayload, fetchImpl);

  const nowIso = new Date().toISOString();
  await insertEventLog(env.DB, {
    eventType: `DASHBOARD_${cmd}`,
    source: 'dashboard',
    powerState: device?.power_state ?? null,
    fsmState: device?.fsm_state ?? null,
    details: publishResult.deliveredToSubscriber
      ? 'Command delivered to MQTT subscriber'
      : 'Command published (ESP offline / no subscriber)',
    payloadJson: JSON.stringify({ ...mqttPayload, ...publishResult }),
    nowIso,
  });

  return jsonResponse(env, {
    ok: true,
    cmd,
    ...publishResult,
  });
}

async function handleDeleteLogs(env) {
  await env.DB.prepare('DELETE FROM event_logs').run();
  return jsonResponse(env, { ok: true });
}

export function createApp({ fetchImpl = fetch } = {}) {
  return {
    async fetch(request, env) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders(env) });
      }

      const url = new URL(request.url);
      const path = url.pathname;

      try {
        if (request.method === 'GET' && path === '/api/health') {
          return jsonResponse(env, { ok: true, service: 'echo-switch-backend' });
        }

        if (request.method === 'POST' && path === '/api/webhook') {
          return await handleWebhook(request, env);
        }

        if (request.method === 'POST' && path === '/api/auth/login') {
          return await handleLogin(request, env);
        }

        if (path.startsWith('/api/')) {
          const auth = await requireAuth(request, env);
          if (!auth) {
            return jsonResponse(env, { error: 'Unauthorized' }, 401);
          }

          if (request.method === 'GET' && path === '/api/status') {
            return await handleGetStatus(env);
          }
          if (request.method === 'GET' && path === '/api/logs') {
            return await handleGetLogs(request, env);
          }
          if (request.method === 'DELETE' && path === '/api/logs') {
            return await handleDeleteLogs(env);
          }
          if (request.method === 'POST' && path === '/api/command') {
            return await handleCommand(request, env, fetchImpl);
          }
        }

        return jsonResponse(env, { error: 'Not found' }, 404);
      } catch (err) {
        return jsonResponse(env, { error: err?.message || 'Internal server error' }, 500);
      }
    },
  };
}

export default createApp();

