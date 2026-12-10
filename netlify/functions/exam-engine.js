'use strict';

const {
  handlePreflight,
  jsonResponse,
  getClientIp,
  checkRateLimit,
  parseJsonBody,
  getNormalizedPath,
  createHttpError
} = require('./_lib/http');
const { getDb, verifyCaller, getCallerProfile } = require('./_lib/firebase-admin');

exports.handler = async (event) => {
  const pre = handlePreflight(event);
  if (pre) return pre;

  if (event.httpMethod !== 'POST') {
    return jsonResponse(event, 405, { success: false, error: 'Method not allowed. Use POST.' });
  }

  const ip = getClientIp(event);
  const path = getNormalizedPath(event);
  if (!checkRateLimit(`${ip}:${path}`, 90, 60000)) {
    return jsonResponse(event, 429, { success: false, error: 'Rate limit exceeded. Please wait a moment.' });
  }

  try {
    const caller = await verifyCaller(event);
    const body = parseJsonBody(event);
    const action = body.action || path;

    if (action.endsWith('start-attempt')) {
      return await handleStartAttempt(event, caller, body);
    }
    if (action.endsWith('submit-attempt')) {
      return await handleSubmitAttempt(event, caller, body);
    }

    return jsonResponse(event, 404, { success: false, error: `Unknown exam route: ${path}` });
  } catch (err) {
    return jsonResponse(event, err.statusCode || 400, {
      success: false,
      error: err.message || 'Examination request failed.'
    });
  }
};

async function handleStartAttempt(event, student, body) {
  const testId = String(body.testId || '').trim();
  if (!testId) throw createHttpError('testId is required.', 400);

  const db = getDb();

  const settingsSnap = await db.collection('platformSettings').doc('global').get();
  if (settingsSnap.exists && settingsSnap.data().maintenanceMode === true) {
    throw createHttpError('Platform is temporarily in maintenance mode. New exams are paused.', 503);
  }

  const profile = await getCallerProfile(student.uid);
  if (!profile || profile.role !== 'student' || profile.status !== 'active') {
    throw createHttpError('Unauthorized: Only active students can start examinations.', 403);
  }

  const instSnap = await db.collection('institutes').doc(profile.instituteId).get();
  if (!instSnap.exists || instSnap.data().status !== 'active') {
    throw createHttpError('Your institute is currently inactive.', 403);
  }

  const testSnap = await db.collection('tests').doc(testId).get();
  if (!testSnap.exists) {
    throw createHttpError('Examination not found.', 404);
  }
  const test = testSnap.data();

  if (test.instituteId !== profile.instituteId || test.status !== 'published') {
    throw createHttpError('This examination is not available for your institute.', 403);
  }

  const studentBatches = Array.isArray(profile.batchIds) ? profile.batchIds : [];
  if (test.batchId && test.batchId !== 'general' && !studentBatches.includes(test.batchId)) {
    throw createHttpError('This test is assigned to a different batch.', 403);
  }

  const questionsSnap = await db.collection('questions').doc(testId).get();
  let questions = questionsSnap.exists ? questionsSnap.data().items || [] : [];

  questions = questions.map((q) => ({
    id: q.id,
    number: q.number,
    subject: q.subject || test.subject || 'General',
    topic: q.topic || 'General',
    text: q.text,
    options: q.options
  }));

  const attemptId = `${student.uid}_${testId}`;
  const attemptRef = db.collection('attempts').doc(attemptId);
  const existingSnap = await attemptRef.get();

  if (existingSnap.exists) {
    const existing = existingSnap.data();
    if (existing.status === 'submitted') {
      throw createHttpError('You have already submitted this examination.', 409);
    }
    if (existing.status === 'in_progress') {
      const orderedQuestions = applyQuestionOrder(questions, existing.questionOrder);
      return jsonResponse(event, 200, {
        success: true,
        attemptId,
        resumed: true,
        expiresAt: existing.expiresAt,
        answers: existing.answers || {},
        markedForReview: existing.markedForReview || [],
        currentQuestionIndex: existing.currentQuestionIndex || 0,
        questions: orderedQuestions
      });
    }
  }

  let questionOrder = questions.map((q) => q.id);
  if (test.randomizeQuestions === true) {
    for (let i = questionOrder.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [questionOrder[i], questionOrder[j]] = [questionOrder[j], questionOrder[i]];
    }
  }

  const orderedQuestions = applyQuestionOrder(questions, questionOrder);
  const startedAt = Date.now();
  const durationMins = Math.min(300, Math.max(1, Number(test.durationMinutes) || 45));
  const expiresAt = startedAt + durationMins * 60 * 1000;

  await attemptRef.set({
    attemptId,
    instituteId: profile.instituteId,
    testId,
    teacherId: test.createdBy || '',
    batchId: test.batchId || 'general',
    examType: test.examType,
    studentId: student.uid,
    status: 'in_progress',
    startedAt,
    expiresAt,
    questionOrder,
    answers: {},
    markedForReview: [],
    currentQuestionIndex: 0
  });

  return jsonResponse(event, 200, {
    success: true,
    attemptId,
    resumed: false,
    expiresAt,
    answers: {},
    markedForReview: [],
    currentQuestionIndex: 0,
    questions: orderedQuestions
  });
}

function applyQuestionOrder(questions, orderIds) {
  if (!Array.isArray(orderIds) || orderIds.length === 0) return questions;
  const map = new Map(questions.map((q) => [q.id, q]));
  const ordered = [];
  orderIds.forEach((id) => {
    if (map.has(id)) {
      ordered.push(map.get(id));
      map.delete(id);
    }
  });
  map.forEach((q) => ordered.push(q));
  return ordered.map((q, idx) => ({ ...q, number: idx + 1 }));
}

async function handleSubmitAttempt(event, student, body) {
  const attemptId = String(body.attemptId || '').trim();
  if (!attemptId) throw createHttpError('attemptId is required.', 400);

  const submittedAnswers = body.answers && typeof body.answers === 'object' ? body.answers : {};
  const db = getDb();

  const attemptRef = db.collection('attempts').doc(attemptId);
  const resultRef = db.collection('results').doc(attemptId);

  const existingResultSnap = await resultRef.get();
  if (existingResultSnap.exists) {
    const existingRes = existingResultSnap.data();
    if (existingRes.studentId !== student.uid) {
      throw createHttpError('Unauthorized attempt access.', 403);
    }
    return jsonResponse(event, 200, {
      success: true,
      idempotentReplay: true,
      ...existingRes
    });
  }

  const attemptSnap = await attemptRef.get();
  if (!attemptSnap.exists) {
    throw createHttpError('Examination attempt not found.', 404);
  }
  const attempt = attemptSnap.data();

  if (attempt.studentId !== student.uid) {
    throw createHttpError('Unauthorized attempt submission.', 403);
  }

  const [testSnap, keySnap, profile] = await Promise.all([
    db.collection('tests').doc(attempt.testId).get(),
    db.collection('answerKeys').doc(attempt.testId).get(),
    getCallerProfile(student.uid)
  ]);

  if (!testSnap.exists || !keySnap.exists) {
    throw createHttpError('Examination configuration or answer key is missing.', 404);
  }

  const test = testSnap.data();
  const keyMap = keySnap.data().answers || {};
  const posMarks = Number(test.positiveMarks) || 4;
  const negMarks = Number(test.negativeMarks) || 0;

  let score = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  const subjectBreakdown = {};
  const topicBreakdown = {};

  Object.entries(keyMap).forEach(([qId, meta]) => {
    const rawChoice = submittedAnswers[qId];
    const userChoice = ['A', 'B', 'C', 'D'].includes(String(rawChoice || '').toUpperCase())
      ? String(rawChoice).toUpperCase()
      : '';
    const subject = meta.subject || test.subject || 'General';
    const topic = meta.topic || 'General';

    if (!subjectBreakdown[subject]) {
      subjectBreakdown[subject] = { correct: 0, attempted: 0, total: 0 };
    }
    if (!topicBreakdown[topic]) {
      topicBreakdown[topic] = { correct: 0, attempted: 0, total: 0, subject };
    }

    subjectBreakdown[subject].total += 1;
    topicBreakdown[topic].total += 1;

    if (!userChoice) {
      unansweredCount += 1;
    } else {
      subjectBreakdown[subject].attempted += 1;
      topicBreakdown[topic].attempted += 1;

      if (userChoice === meta.correctOption) {
        score += posMarks;
        correctCount += 1;
        subjectBreakdown[subject].correct += 1;
        topicBreakdown[topic].correct += 1;
      } else {
        score -= negMarks;
        incorrectCount += 1;
      }
    }
  });

  const totalQuestions = Object.keys(keyMap).length;
  const maxMarks = totalQuestions * posMarks;
  const attemptedTotal = correctCount + incorrectCount;
  const accuracy = attemptedTotal > 0 ? Number(((correctCount / attemptedTotal) * 100).toFixed(1)) : 0;
  const percentage = maxMarks > 0 ? Number(Math.max(0, (score / maxMarks) * 100).toFixed(1)) : 0;
  const timeTakenSeconds = Math.max(
    1,
    Math.round((Date.now() - (Number(attempt.startedAt) || Date.now())) / 1000)
  );

  const weakTopics = [];
  const strongTopics = [];
  Object.entries(topicBreakdown).forEach(([topic, st]) => {
    if (st.attempted === 0) return;
    const acc = (st.correct / st.attempted) * 100;
    if (acc < 60) weakTopics.push(topic);
    else if (acc >= 75) strongTopics.push(topic);
  });

  const submittedAt = new Date().toISOString();
  const resultReleased = test.releaseResults !== false;

  const resultDoc = {
    attemptId,
    instituteId: attempt.instituteId,
    testId: attempt.testId,
    teacherId: test.createdBy || attempt.teacherId || '',
    batchId: test.batchId || attempt.batchId || 'general',
    testTitle: test.title,
    examType: attempt.examType,
    studentId: student.uid,
    studentName: profile?.name || 'Student',
    studentEmail: profile?.email || student.email || '',
    score,
    maxMarks,
    percentage,
    accuracy,
    correctCount,
    incorrectCount,
    unansweredCount,
    timeTakenSeconds,
    subjectBreakdown,
    topicBreakdown,
    weakTopics,
    strongTopics,
    resultReleased,
    submittedAt
  };

  await db.runTransaction(async (tx) => {
    const freshRes = await tx.get(resultRef);
    if (freshRes.exists) return;
    tx.set(resultRef, resultDoc);
    tx.update(attemptRef, {
      status: 'submitted',
      answers: submittedAnswers,
      submittedAt
    });
  });

  if (!resultReleased) {
    return jsonResponse(event, 200, {
      success: true,
      resultReleased: false,
      message: 'Examination submitted! Results will be visible once your teacher releases them.'
    });
  }

  return jsonResponse(event, 200, {
    success: true,
    ...resultDoc
  });
}
