import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  arrayUnion
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from '/config/firebase-config.js';

// ================= PLATFORM & SUPER ADMIN =================

export async function getPlatformSettings() {
  const snap = await getDoc(doc(db, 'platformSettings', 'global'));
  return snap.exists() ? snap.data() : { maintenanceMode: false, aiEnabled: false };
}

export async function savePlatformSettings(settings) {
  await setDoc(
    doc(db, 'platformSettings', 'global'),
    { ...settings, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

export async function listAllInstitutes() {
  const q = query(collection(db, 'institutes'), orderBy('createdAt', 'desc'), limit(100));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function updateInstituteDoc(instituteId, updates) {
  await updateDoc(doc(db, 'institutes', instituteId), {
    ...updates,
    updatedAt: serverTimestamp()
  });
}

export async function listRecentAuditLogs(maxItems = 30) {
  const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(maxItems));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// ================= INSTITUTE OWNER =================

export async function listInstituteBatches(instituteId) {
  const q = query(
    collection(db, 'batches'),
    where('instituteId', '==', instituteId),
    orderBy('createdAt', 'desc'),
    limit(50)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function createBatchDoc(instituteId, { name, examType }) {
  const batchRef = doc(collection(db, 'batches'));
  const payload = {
    instituteId,
    name,
    examType,
    teacherIds: [],
    studentCount: 0,
    createdAt: serverTimestamp()
  };
  await setDoc(batchRef, payload);
  return { id: batchRef.id, ...payload };
}

export async function listInstituteMembers(instituteId, roleFilter = 'all') {
  const constraints = [where('instituteId', '==', instituteId)];
  if (roleFilter !== 'all') {
    constraints.push(where('role', '==', roleFilter));
  }
  constraints.push(limit(150));
  const q = query(collection(db, 'users'), ...constraints);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}

export async function assignUserToBatch(uid, batchId, role) {
  await updateDoc(doc(db, 'users', uid), {
    batchIds: arrayUnion(batchId),
    updatedAt: serverTimestamp()
  });
  if (role === 'teacher') {
    await updateDoc(doc(db, 'batches', batchId), {
      teacherIds: arrayUnion(uid)
    });
  }
}

export async function listInstituteAccessCodes(instituteId) {
  const q = query(
    collection(db, 'accessCodes'),
    where('instituteId', '==', instituteId),
    orderBy('createdAt', 'desc'),
    limit(50)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function createAccessCodeDoc(instituteId, createdBy, { role, batchId, maxUses }) {
  const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
  const prefix = instituteId.slice(0, 4).toUpperCase();
  const code = `${prefix}-${role === 'teacher' ? 'FAC' : 'STU'}-${randomSuffix}`;

  const codeRef = doc(db, 'accessCodes', code);
  const payload = {
    code,
    instituteId,
    role,
    batchId: batchId || '',
    maxUses: Number(maxUses) || 50,
    usedCount: 0,
    active: true,
    createdBy,
    createdAt: serverTimestamp()
  };
  await setDoc(codeRef, payload);
  return payload;
}

export async function toggleAccessCodeStatus(codeId, active) {
  await updateDoc(doc(db, 'accessCodes', codeId), { active });
}

// ================= TESTS, QUESTIONS & PROTECTED ANSWER KEYS =================

export async function createTestWithProtectedKey({
  instituteId,
  createdBy,
  meta,
  questionsList,
  answerKeyMap
}) {
  const testRef = doc(collection(db, 'tests'));
  const testId = testRef.id;

  const totalQuestions = questionsList.length;
  const totalMarks = totalQuestions * Number(meta.positiveMarks);

  const testDoc = {
    instituteId,
    examType: meta.examType,
    patternVersion: meta.patternVersion || '2026.1',
    title: meta.title,
    subject: meta.subject,
    durationMinutes: Number(meta.durationMinutes),
    totalQuestions,
    totalMarks,
    positiveMarks: Number(meta.positiveMarks),
    negativeMarks: Number(meta.negativeMarks),
    shuffleQuestions: Boolean(meta.shuffleQuestions),
    shuffleOptions: Boolean(meta.shuffleOptions),
    batchIds: meta.batchId ? [meta.batchId] : [],
    status: 'published',
    createdBy,
    createdAt: serverTimestamp()
  };

  // Sanitized questions (NO correctOption or explanation stored here)
  const sanitizedQuestionsDoc = {
    instituteId,
    testId,
    items: questionsList.map((q) => ({
      qId: q.qId,
      section: q.section || meta.subject,
      subject: q.subject || meta.subject,
      topic: q.topic || 'General',
      difficulty: q.difficulty || 'Medium',
      text: q.text,
      imageUrl: q.imageUrl || '',
      options: q.options
    }))
  };

  // Protected Answer Key (Blocked from student reads in firestore.rules)
  const protectedKeyDoc = {
    instituteId,
    testId,
    createdBy,
    answers: answerKeyMap,
    updatedAt: serverTimestamp()
  };

  await setDoc(testRef, testDoc);
  await setDoc(doc(db, 'questions', testId), sanitizedQuestionsDoc);
  await setDoc(doc(db, 'answerKeys', testId), protectedKeyDoc);

  return { id: testId, ...testDoc };
}

export async function listTestsForInstitute(instituteId, examType = null) {
  const constraints = [where('instituteId', '==', instituteId)];
  if (examType) {
    constraints.push(where('examType', '==', examType));
  }
  constraints.push(orderBy('createdAt', 'desc'), limit(60));
  const q = query(collection(db, 'tests'), ...constraints);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function getTestMetadata(testId) {
  const snap = await getDoc(doc(db, 'tests', testId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function getSanitizedQuestions(testId) {
  const snap = await getDoc(doc(db, 'questions', testId));
  return snap.exists() ? snap.data().items || [] : [];
}

// ================= ATTEMPTS, RESULTS & ANALYTICS =================

export async function getAttemptById(attemptId) {
  const snap = await getDoc(doc(db, 'attempts', attemptId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function findActiveStudentAttempt(studentId, instituteId) {
  const q = query(
    collection(db, 'attempts'),
    where('instituteId', '==', instituteId),
    where('studentId', '==', studentId),
    where('status', '==', 'in_progress'),
    limit(1)
  );
  const snap = await getDocs(q);
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

export async function autosaveAttemptProgress(attemptId, payload) {
  await updateDoc(doc(db, 'attempts', attemptId), {
    answers: payload.answers,
    markedForReview: payload.markedForReview,
    currentQuestionIndex: payload.currentQuestionIndex,
    timeSpentMap: payload.timeSpentMap || {},
    lastSavedAt: serverTimestamp()
  });
}

export async function listResultsForInstitute(instituteId, maxItems = 40) {
  const q = query(
    collection(db, 'results'),
    where('instituteId', '==', instituteId),
    orderBy('submittedAt', 'desc'),
    limit(maxItems)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listStudentResults(studentId, instituteId, examType = null) {
  const constraints = [
    where('instituteId', '==', instituteId),
    where('studentId', '==', studentId)
  ];
  if (examType) {
    constraints.push(where('examType', '==', examType));
  }
  constraints.push(orderBy('submittedAt', 'desc'), limit(40));
  const q = query(collection(db, 'results'), ...constraints);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function getStudentExamAnalytics(uid, examType) {
  const snap = await getDoc(doc(db, 'studentAnalytics', `${uid}_${examType}`));
  return snap.exists() ? snap.data() : null;
}

export async function saveTeacherFeedbackOnResult(attemptId, feedbackText) {
  await updateDoc(doc(db, 'results', attemptId), {
    teacherFeedback: feedbackText
  });
}
