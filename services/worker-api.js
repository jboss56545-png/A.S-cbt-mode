import { auth, WORKER_API_BASE_URL } from '/config/firebase-config.js';

export async function workerPost(endpoint, body = {}) {
  if (!WORKER_API_BASE_URL || WORKER_API_BASE_URL.includes('REPLACE_WITH_')) {
    throw new Error('Cloudflare Worker URL is not configured in config/firebase-config.js.');
  }

  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication session expired. Please sign in again.');
  }

  const idToken = await user.getIdToken();
  const url = `${WORKER_API_BASE_URL.replace(/\/$/, '')}${endpoint}`;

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
  } catch (networkErr) {
    throw new Error('Network unreachable. Check your internet connection and retry.');
  }

  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }

  if (!response.ok) {
    throw new Error(data.error || `Server error (${response.status})`);
  }

  return data;
}
