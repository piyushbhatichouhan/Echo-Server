const axios = require("axios");

const getRouterBaseUrls = () => {
  const port = process.env.ROUTER_PORT || 8080;
  const candidates = [
    process.env.ROUTER_URL,
    `http://echo-router:${port}`,
    `http://router:${port}`,
    `http://127.0.0.1:${port}`,
  ]
    .filter(Boolean)
    .map((url) => String(url).trim().replace(/\/+$/, ""));

  return [...new Set(candidates)];
};

/**
 * Invalidates Echo Router's in-memory cache for one or more hostnames.
 * Tries configured/container/localhost router endpoints and returns true if any succeeded.
 */
const invalidateCache = async (hostnames = null) => {
  const list = Array.isArray(hostnames)
    ? hostnames.filter(Boolean)
    : hostnames
      ? [hostnames]
      : [];

  const urls = getRouterBaseUrls();

  if (list.length === 0) {
    for (const baseUrl of urls) {
      try {
        await axios.post(`${baseUrl}/_cache/clear`, {}, { timeout: 1500, proxy: false });
        return true;
      } catch (_) {}
    }
    return false;
  }

  let anySucceeded = false;
  for (const hostname of list) {
    const cleanHost = String(hostname).trim().toLowerCase();
    if (!cleanHost) continue;

    for (const baseUrl of urls) {
      try {
        await axios.post(
          `${baseUrl}/_cache/invalidate`,
          { hostname: cleanHost },
          { timeout: 1500, proxy: false },
        );
        anySucceeded = true;
        break;
      } catch (_) {}
    }
  }

  return anySucceeded;
};

/**
 * Checks whether Echo Router is reachable and healthy.
 */
const checkHealth = async () => {
  const urls = getRouterBaseUrls();
  for (const baseUrl of urls) {
    try {
      const res = await axios.get(`${baseUrl}/_health`, { timeout: 2000, proxy: false });
      if (res.status === 200 && res.data?.status === "healthy") {
        return true;
      }
    } catch (_) {}
  }
  return false;
};

module.exports = {
  getRouterBaseUrls,
  invalidateCache,
  checkHealth,
};
