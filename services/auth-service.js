import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { auth, db, isFirebaseConfigured } from '/config/firebase-config.js';

export function getRedirectPathForRole(role) {
  switch (role) {
    case 'super_admin':
      return '/admin/index.html';
    case 'institute_owner':
      return '/institute/index.html';
    case 'teacher':
      return '/teacher/index.html';
    case 'student':
      return '/student/index.html';
    default:
      return '/login.html';
  }
}

export async function loginWithEmail(email, password) {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase is not configured yet. Update config/firebase-config.js first.');
  }
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const profile = await fetchUserProfile(cred.user.uid);
  return { user: cred.user, profile };
}

export async function registerWithEmail(email, password, displayName) {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase is not configured yet. Update config/firebase-config.js first.');
  }
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName) {
    await updateProfile(cred.user, { displayName });
  }
  return cred.user;
}

export async function sendPasswordReset(email) {
  return sendPasswordResetEmail(auth, email);
}

export async function logoutUser() {
  await signOut(auth);
  window.location.href = '/login.html';
}

export async function refreshSessionClaims() {
  if (!auth.currentUser) return null;
  await auth.currentUser.getIdToken(true);
  return fetchUserProfile(auth.currentUser.uid);
}

export async function fetchUserProfile(uid) {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    return { uid: snap.id, ...snap.data() };
  } catch (err) {
    console.error('Failed to fetch user profile:', err);
    return null;
  }
}

export async function fetchInstitute(instituteId) {
  if (!instituteId) return null;
  const snap = await getDoc(doc(db, 'institutes', instituteId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

export function observeAuthState(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      callback(null, null);
      return;
    }
    const profile = await fetchUserProfile(user.uid);
    callback(user, profile);
  });
}

/**
 * Enforces role, active account status, and active institute membership before rendering a dashboard.
 */
export function requireRole(allowedRoles, onAuthorized) {
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      window.location.href = '/login.html';
      return;
    }

    const profile = await fetchUserProfile(user.uid);
    if (!profile || !allowedRoles.includes(profile.role)) {
      window.location.href = profile?.role ? getRedirectPathForRole(profile.role) : '/login.html';
      return;
    }

    if (profile.status === 'suspended') {
      await signOut(auth);
      alert('Your account has been suspended. Contact your administrator.');
      window.location.href = '/login.html';
      return;
    }

    let institute = null;
    if (profile.role !== 'super_admin') {
      institute = await fetchInstitute(profile.instituteId);
      if (!institute || institute.status !== 'active') {
        await signOut(auth);
        alert('Your institute subscription is currently suspended or inactive.');
        window.location.href = '/login.html';
        return;
      }
    }

    onAuthorized({ user, profile, institute });
  });
}

/**
 * Verifies if an institute has permission for a specific exam category (CUET, NEET, JEE).
 */
export function assertExamAccess(institute, examType) {
  if (!institute || !Array.isArray(institute.enabledExams)) return false;
  return institute.enabledExams.includes(examType);
}
