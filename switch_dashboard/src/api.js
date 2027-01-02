const STORAGE_KEY_URL = 'echo_switch_api_url';
const STORAGE_KEY_TOKEN = 'echo_switch_token';

export function getSavedApiUrl() {
  return (
    localStorage.getItem(STORAGE_KEY_URL) ||
    import.meta.env.VITE_API_URL ||
    ''
  ).replace(/\/+$/g, '');
}

export function saveApiUrl(url) {
  localStorage.setItem(STORAGE_KEY_URL, url.replace(/\/+$/g, ''));
}

export function getSavedToken() {
  return localStorage.getItem(STORAGE_KEY_TOKEN) || '';
}

export function saveToken(token) {
  if (token) {
    localStorage.setItem(STORAGE_KEY_TOKEN, token);
  } else {
    localStorage.removeItem(STORAGE_KEY_TOKEN);
  }
}

async function apiFetch(baseUrl, path, { method = 'GET', token = '', body = null } = {}) {
  const headers = {};
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export function login(baseUrl, password) {
  return apiFetch(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { password },
  });
}

export function fetchStatus(baseUrl, token) {
  return apiFetch(baseUrl, '/api/status', { token });
}

export function fetchLogs(baseUrl, token, limit = 60) {
  return apiFetch(baseUrl, `/api/logs?limit=${limit}`, { token });
}

export function sendCommand(baseUrl, token, payload) {
  return apiFetch(baseUrl, '/api/command', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function clearLogs(baseUrl, token) {
  return apiFetch(baseUrl, '/api/logs', {
    method: 'DELETE',
    token,
  });
}

