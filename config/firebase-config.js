import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

/**
 * ASVIRO CBT MODE — Production Configuration
 * Connected to Firebase Project ('as-cbt') & Live Cloudflare Worker
 */
export const FIREBASE_WEB_CONFIG = {
  apiKey: 'AIzaSyCC0NeAmO-LG2EKpP5LEdhTM2H-k4CkRec',
  authDomain: 'as-cbt.firebaseapp.com',
  projectId: 'as-cbt',
  storageBucket: 'as-cbt.firebasestorage.app',
  messagingSenderId: '350548396491',
  appId: '1:350548396491:web:293b999a999ddd466bce4e'
};

export const WORKER_API_BASE_URL = 'https://round-surf-4e95asviro-cbt-worker.jboss56545.workers.dev';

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
