import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clearLogs,
  fetchLogs,
  fetchStatus,
  getSavedApiUrl,
  getSavedToken,
  login,
  saveApiUrl,
  saveToken,
  sendCommand,
} from './api.js';

function formatDuration(sec) {
  if (typeof sec !== 'number' || Number.isNaN(sec)) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function classifyEventBadge(eventType) {
  if (!eventType) return 'blue';
  if (eventType.includes('OFFLINE') || eventType.includes('LOST') || eventType.includes('LOCKOUT') || eventType.includes('FAILED') || eventType.includes('FORCE_OFF')) {
    return 'red';
  }
  if (eventType.includes('ON') || eventType.includes('CONFIRMED') || eventType.includes('ONLINE')) {
    return 'green';
  }
  if (eventType.includes('AUTO_BOOT') || eventType.includes('OFF')) {
    return 'amber';
  }
  return 'blue';
}

export default function App() {
  const [apiUrl, setApiUrl] = useState(getSavedApiUrl);
  const [token, setToken] = useState(getSavedToken);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [device, setDevice] = useState(null);
  const [logs, setLogs] = useState([]);
  const [filter, setFilter] = useState('ALL');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [busyCmd, setBusyCmd] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [confirmForceOff, setConfirmForceOff] = useState(false);

  const handleLogout = useCallback(() => {
    saveToken('');
    setToken('');
    setDevice(null);
    setLogs([]);
  }, []);

  const refreshAll = useCallback(async () => {
    if (!apiUrl || !token) return;
    try {
      const [statusRes, logsRes] = await Promise.all([
        fetchStatus(apiUrl, token),
        fetchLogs(apiUrl, token, 80),
      ]);
      setDevice(statusRes.device);
      setLogs(logsRes.logs || []);
    } catch (err) {
      if (err.status === 401) {
        handleLogout();
        setAuthError('Session expired. Please sign in again.');
      } else {
        setFeedback({ type: 'red', text: err.message });
      }
    }
  }, [apiUrl, token, handleLogout]);

  useEffect(() => {
    if (!token || !apiUrl) return;
    refreshAll();
    if (!autoRefresh) return;
    const timer = setInterval(refreshAll, 5000);
    return () => clearInterval(timer);
  }, [token, apiUrl, autoRefresh, refreshAll]);

  async function onLoginSubmit(e) {
    e.preventDefault();
    const cleanedUrl = apiUrl.trim().replace(/\/+$/g, '');
    if (!cleanedUrl) {
      setAuthError('Enter your Cloudflare Worker API URL.');
      return;
    }
    setAuthLoading(true);
    setAuthError('');
    try {
      const res = await login(cleanedUrl, password);
      saveApiUrl(cleanedUrl);
      saveToken(res.token);
      setApiUrl(cleanedUrl);
      setToken(res.token);
      setPassword('');
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setAuthLoading(false);
    }
  }

  async function runCommand(cmd, extra = {}) {
    setBusyCmd(cmd);
    setFeedback(null);
    try {
      const res = await sendCommand(apiUrl, token, { cmd, ...extra });
      setFeedback({
        type: res.deliveredToSubscriber ? 'blue' : 'amber',
        text: res.deliveredToSubscriber
          ? `Sent ${cmd} to ESP8266.`
          : `Published ${cmd}, but ESP8266 appears offline.`,
      });
      await refreshAll();
    } catch (err) {
      setFeedback({ type: 'red', text: err.message });
    } finally {
      setBusyCmd('');
    }
  }

  async function onClearLogs() {
    if (!window.confirm('Clear all stored event logs in D1?')) return;
    try {
      await clearLogs(apiUrl, token);
      setLogs([]);
      setFeedback({ type: 'blue', text: 'Event logs cleared.' });
    } catch (err) {
      setFeedback({ type: 'red', text: err.message });
    }
  }

  const filteredLogs = useMemo(() => {
    if (filter === 'ALL') return logs;
    if (filter === 'POWER') {
      return logs.filter(
        (l) =>
          l.event_type.includes('POWER') ||
          l.event_type.includes('BOOT') ||
          l.event_type.includes('OFF') ||
          l.event_type.includes('LOCKOUT'),
      );
    }
    if (filter === 'ESP') {
      return logs.filter((l) => l.event_type.startsWith('ESP_'));
    }
    if (filter === 'CMD') {
      return logs.filter(
        (l) => l.event_type.startsWith('DASHBOARD_') || l.event_type.startsWith('CMD_'),
      );
    }
    return logs;
  }, [logs, filter]);

  if (!token) {
    return (
      <div className="login-shell">
        <form className="card login-card" onSubmit={onLoginSubmit}>
          <h2 style={{ marginTop: 0 }}>Echo Server Switch</h2>
          <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginBottom: 18 }}>
            Remote PC power control and 24/7 outage log viewer.
          </p>

          <div className="field">
            <label htmlFor="api-url">Worker Backend URL</label>
            <input
              id="api-url"
              type="url"
              placeholder="https://echo-switch-backend.xxx.workers.dev"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="dash-pass">Dashboard Password</label>
            <input
              id="dash-pass"
              type="password"
              placeholder="Enter dashboard password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {authError && <div className="banner red">{authError}</div>}

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 14 }}
            disabled={authLoading}
          >
            {authLoading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    );
  }

  const powerState = device?.powerState || 'UNKNOWN';
  const availability = device?.availability || 'unknown';
  const isEspOnline = availability === 'online' && !device?.stale;
  const powerClass = powerState === 'ON' ? 'on' : powerState === 'OFF' ? 'off' : 'unknown';

  return (
    <div className="container">
      <header className="header">
        <div className="title-group">
          <h1>Echo Server Power Switch</h1>
          <p>ESP8266 PWR_LED Monitor &amp; Remote Relay Control</p>
        </div>
        <div className="header-actions">
          <button
            className="btn btn-sm"
            onClick={() => setAutoRefresh((v) => !v)}
            title="Toggle 5s polling"
          >
            Auto-Refresh: {autoRefresh ? 'ON' : 'OFF'}
          </button>
          <button className="btn btn-sm" onClick={refreshAll}>
            Refresh
          </button>
          <button className="btn btn-sm" onClick={handleLogout}>
            Sign Out
          </button>
        </div>
      </header>

      <div className="grid">
        {/* Live Telemetry */}
        <section className="card span-7">
          <div className="card-title">
            <span>Live PC &amp; ESP8266 Status</span>
            <span className={`pill ${isEspOnline ? 'green' : 'red'}`}>
              ESP {isEspOnline ? 'ONLINE' : device?.stale ? 'STALE' : availability.toUpperCase()}
            </span>
          </div>

          <div className="power-hero">
            <div className="power-state-wrap">
              <span className={`power-dot ${powerClass}`} />
              <div>
                <div className="power-label">PC is {powerState}</div>
                <div className="power-sub">
                  FSM: <code>{device?.fsmState || 'WAITING_FOR_DATA'}</code>
                </div>
              </div>
            </div>

            {device?.manualOffHold && (
              <span className="pill amber">Manual Shutdown Hold Active</span>
            )}
          </div>

          <div className="metrics-grid">
            <div className="metric">
              <div className="metric-label">PWR_LED Voltage</div>
              <div className="metric-value">
                {typeof device?.sourceVoltage === 'number'
                  ? `${device.sourceVoltage.toFixed(2)} V`
                  : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">Raw ADC (0–1023)</div>
              <div className="metric-value">{device?.adcRaw ?? '—'}</div>
            </div>
            <div className="metric">
              <div className="metric-label">Wi-Fi RSSI</div>
              <div className="metric-value">
                {typeof device?.rssi === 'number' && device.rssi !== 0 ? `${device.rssi} dBm` : '—'}
              </div>
            </div>
            <div className="metric">
              <div className="metric-label">ESP Uptime</div>
              <div className="metric-value">{formatDuration(device?.uptimeSec)}</div>
            </div>
          </div>

          <div style={{ marginTop: 12, fontSize: '0.8rem', color: 'var(--muted)' }}>
            Last update: {formatTime(device?.updatedAt)}
            {typeof device?.ageSec === 'number' ? ` (${device.ageSec}s ago)` : ''}
          </div>

          {device?.fsmState === 'LOCKOUT' && (
            <div className="banner red">
              <strong>Boot Lockout Active:</strong> Max automatic boot attempts reached. Check the
              server hardware or clear lockout manually.
            </div>
          )}
        </section>

        {/* Remote Controls */}
        <section className="card span-5">
          <div className="card-title">
            <span>Power Controls</span>
          </div>

          <div className="btn-stack">
            <button
              className="btn btn-primary"
              disabled={busyCmd !== '' || powerState === 'ON'}
              onClick={() => runCommand('POWER_ON')}
            >
              {busyCmd === 'POWER_ON' ? 'Sending...' : 'Turn PC On (500ms Pulse)'}
            </button>

            <button
              className="btn btn-warn"
              disabled={busyCmd !== '' || powerState === 'OFF'}
              onClick={() => runCommand('GRACEFUL_OFF')}
            >
              {busyCmd === 'GRACEFUL_OFF' ? 'Sending...' : 'Graceful Shutdown (500ms Pulse)'}
            </button>

            <button
              className="btn btn-danger"
              disabled={busyCmd !== '' || powerState === 'OFF'}
              onClick={() => setConfirmForceOff(true)}
            >
              {busyCmd === 'FORCE_OFF' ? 'Sending...' : 'Force Power Off (5.5s Hold)'}
            </button>

            {device?.fsmState === 'LOCKOUT' && (
              <button
                className="btn"
                disabled={busyCmd !== ''}
                onClick={() => runCommand('CLEAR_LOCKOUT')}
              >
                Clear Boot Lockout
              </button>
            )}

            <button
              className="btn btn-sm"
              disabled={busyCmd !== ''}
              onClick={() => runCommand('REQUEST_STATUS')}
            >
              Ping ESP for Immediate Status
            </button>
          </div>

          <div className="toggle-row">
            <div>
              <div className="toggle-title">Auto-Recovery on Power Loss</div>
              <div className="toggle-desc">
                Automatically boot PC if PWR_LED drops unexpectedly
              </div>
            </div>
            <button
              className={`btn btn-sm ${device?.autoRecovery ? 'btn-primary' : ''}`}
              disabled={busyCmd !== '' || !device}
              onClick={() =>
                runCommand('SET_AUTO_RECOVERY', { value: !(device?.autoRecovery ?? true) })
              }
            >
              {device?.autoRecovery ? 'ENABLED' : 'DISABLED'}
            </button>
          </div>

          {feedback && <div className={`banner ${feedback.type}`}>{feedback.text}</div>}
        </section>

        {/* Persistent Event Logs */}
        <section className="card span-12">
          <div className="logs-toolbar">
            <div className="card-title" style={{ margin: 0 }}>
              <span>24/7 Event Log ({filteredLogs.length})</span>
            </div>

            <div className="filter-pills">
              {[
                ['ALL', 'All'],
                ['POWER', 'Power / Outages'],
                ['ESP', 'ESP Online/Offline'],
                ['CMD', 'Commands'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  className={`btn btn-sm ${filter === key ? 'btn-primary' : ''}`}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
              <button className="btn btn-sm btn-danger" onClick={onClearLogs}>
                Clear Logs
              </button>
            </div>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Source</th>
                  <th>PC Power</th>
                  <th>FSM</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ color: 'var(--muted)', textAlign: 'center', padding: 24 }}>
                      No events recorded yet.
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((log) => (
                    <tr key={log.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatTime(log.created_at)}</td>
                      <td>
                        <span className={`pill ${classifyEventBadge(log.event_type)}`}>
                          {log.event_type}
                        </span>
                      </td>
                      <td><code>{log.source}</code></td>
                      <td>{log.power_state || '—'}</td>
                      <td><code>{log.fsm_state || '—'}</code></td>
                      <td>{log.details || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {confirmForceOff && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal">
            <h3>Confirm Hard Force Power Off</h3>
            <p>
              This holds the motherboard power switch closed for <strong>5.5 seconds</strong>,
              cutting power immediately without an OS shutdown. Only use this if the server is
              frozen.
            </p>
            <div className="modal-actions">
              <button className="btn" onClick={() => setConfirmForceOff(false)}>
                Cancel
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  setConfirmForceOff(false);
                  runCommand('FORCE_OFF');
                }}
              >
                Confirm Force Off
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

