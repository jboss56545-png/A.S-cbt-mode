import { auth, API_BASE_URL } from '/config/firebase-config.js';

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      regs.forEach((r) => r.unregister());
    })
    .catch(() => {});
}

export async function apiPost(endpoint, body = {}) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication session expired. Please sign in again.');
  }

  const idToken = await user.getIdToken(true);
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${API_BASE_URL}${cleanEndpoint}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify(body)
    });
  } catch (_) {
    throw new Error('Network unreachable. Check your internet connection and retry.');
  }

  const contentType = response.headers.get('content-type') || '';
  const rawText = await response.text();

  if (!contentType.includes('application/json')) {
    throw new Error(
      `Backend returned non-JSON response (HTTP ${response.status}). Verify Netlify Functions deployment.`
    );
  }

  let data = {};
  try {
    data = JSON.parse(rawText);
  } catch (_) {
    throw new Error(`Malformed JSON response from server (HTTP ${response.status}).`);
  }

  if (!response.ok || data.success === false) {
    throw new Error(data.error || `Server error (HTTP ${response.status})`);
  }

  return data;
}

export const workerPost = apiPost;
