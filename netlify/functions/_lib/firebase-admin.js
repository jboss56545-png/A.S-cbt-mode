'use strict';

const admin = require('firebase-admin');
const { cleanSecret, createHttpError } = require('./http');

let initialized = false;

function ensureFirebaseAdmin() {
  if (initialized || admin.apps.length > 0) {
    initialized = true;
    return admin;
  }

  const projectId = cleanSecret(process.env.FIREBASE_PROJECT_ID) || 'as-cbt';
  const clientEmail = cleanSecret(process.env.FIREBASE_CLIENT_EMAIL);
  const rawPrivateKey = cleanSecret(process.env.FIREBASE_PRIVATE_KEY);

  if (!clientEmail || !rawPrivateKey) {
    throw createHttpError(
      'Server configuration error: FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY is missing in Netlify Environment Variables.',
      500
    );
  }

  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');

  admin.initializeApp({
    credential: admin.credential.cert({
      projectId,
      clientEmail,
      privateKey
    })
  });

  initialized = true;
  return admin;
}

function getDb() {
  ensureFirebaseAdmin();
  return admin.firestore();
}

function getAuthAdmin() {
  ensureFirebaseAdmin();
  return admin.auth();
}

async function verifyCaller(event) {
  const headers = event?.headers || {};
  const authHeader = headers.authorization || headers.Authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    throw createHttpError('Missing Authorization Bearer token.', 401);
  }

  try {
    const auth = getAuthAdmin();
    const decoded = await auth.verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || ''
    };
  } catch (err) {
    throw createHttpError('Invalid or expired authentication session. Please sign in again.', 401);
  }
}

async function getCallerProfile(uid) {
  const db = getDb();
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) return null;
  return { uid: snap.id, ...snap.data() };
}

async function writeAuditLog(entry) {
  try {
    const db = getDb();
    await db.collection('auditLogs').add({
      ...entry,
      timestamp: new Date().toISOString()
    });
  } catch (_) {}
}

module.exports = {
  admin,
  ensureFirebaseAdmin,
  getDb,
  getAuthAdmin,
  verifyCaller,
  getCallerProfile,
  writeAuditLog
};
