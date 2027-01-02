/**
 * Publish a non-retained command message to EMQX Cloud Serverless via its HTTP API.
 */
export async function publishEmqxCommand(env, topic, payloadObject, fetchImpl = fetch) {
  const baseUrl = (env.EMQX_API_URL || '').replace(/\/+$/g, '');
  if (!baseUrl || !env.EMQX_APP_ID || !env.EMQX_APP_SECRET) {
    throw new Error('EMQX API credentials are not configured on the Worker.');
  }

  const authHeader = `Basic ${btoa(`${env.EMQX_APP_ID}:${env.EMQX_APP_SECRET}`)}`;
  const endpoint = baseUrl.endsWith('/publish') ? baseUrl : `${baseUrl}/publish`;

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },

    
    body: JSON.stringify({
      topic,
      qos: 1,
      retain: false,
      payload: JSON.stringify(payloadObject),
    }),
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }

  if (!response.ok) {
    throw new Error(`EMQX publish failed (${response.status}): ${text}`);
  }

  return {
    httpStatus: response.status,
    deliveredToSubscriber: response.status === 200,
    emqxResponse: parsed,
  };
}

