javascript
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

/**
 * REQUIRED CONFIGURATION VALUES:
 * 1. Obtain firebaseConfig from: Firebase Console -> Project Settings -> Your Apps -> Web App
 * 2. Obtain WORKER_API_BASE_URL from: Cloudflare Dashboard -> Workers & Pages -> your worker URL
 */
export const FIREBASE_WEB_CONFIG = {
  apiKey: 'REPLACE_WITH_YOUR_FIREBASE_API_KEY',
  authDomain: 'REPLACE_WITH_YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'REPLACE_WITH_YOUR_PROJECT_ID',
  storageBucket: 'REPLACE_WITH_YOUR_PROJECT_ID.appspot.com',
  messagingSenderId: 'REPLACE_WITH_YOUR_MESSAGING_SENDER_ID',
  appId: 'REPLACE_WITH_YOUR_FIREBASE_APP_ID'
};

export const WORKER_API_BASE_URL = 'https://asviro-cbt-worker.REPLACE_WITH_YOUR_SUBDOMAIN.workers.dev';

export const isFirebaseConfigured = () => {
  return (
    FIREBASE_WEB_CONFIG.apiKey &&
    !FIREBASE_WEB_CONFIG.apiKey.startsWith('REPLACE_WITH_') &&
    !FIREBASE_WEB_CONFIG.projectId.startsWith('REPLACE_WITH_')
  );
};

const app = initializeApp(FIREBASE_WEB_CONFIG);
export const auth = getAuth(app);

// Multi-tab IndexedDB persistence reduces duplicate Firestore reads on mobile & desktop
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager()
  })
});
