'use strict';

const {
  handlePreflight,
  jsonResponse,
  getClientIp,
  checkRateLimit,
  parseJsonBody,
  createHttpError
} = require('./_lib/http');
const { getDb, verifyCaller, getCallerProfile } = require('./_lib/firebase-admin');
const { generateWithAiProviders } = require('./_lib/ai-provider');

exports.handler = async (event) => {
  const pre = handlePreflight(event);
  if (pre) return pre;

  if (event.httpMethod !== 'POST') {
    return jsonResponse(event, 405, { success: false, error: 'Method not allowed. Use POST.' });
  }

  const ip = getClientIp(event);
  if (!checkRateLimit(`${ip}:ai-coach`, 45, 60000)) {
    return jsonResponse(event, 429, { success: false, error: 'AI Coach rate limit reached. Wait 60 seconds.' });
  }

  try {
    const caller = await verifyCaller(event);
    const profile = await getCallerProfile(caller.uid);

    if (!profile || profile.status !== 'active' || profile.role !== 'student') {
      throw createHttpError('Unauthorized: AI Coach is restricted to active students.', 403);
    }

    const db = getDb();
    const instSnap = await db.collection('institutes').doc(profile.instituteId).get();
    if (!instSnap.exists || instSnap.data().status !== 'active') {
      throw createHttpError('Institute is inactive.', 403);
    }
    const institute = instSnap.data();

    const body = parseJsonBody(event);
    const mode = String(body.mode || 'ask_doubt').trim();
    const subject = String(body.subject || 'General').trim().slice(0, 60);
    const questionText = String(body.question || '').trim().slice(0, 4000);
    const studentAnswer = String(body.studentAnswer || '').trim().slice(0, 400);
    const correctAnswer = String(body.correctAnswer || '').trim().slice(0, 400);

    const resultsSnap = await db
      .collection('results')
      .where('studentId', '==', caller.uid)
      .where('instituteId', '==', profile.instituteId)
      .limit(15)
      .get();

    const weakTopicCounts = {};
    let totalTests = 0;
    let avgAccuracy = 0;

    resultsSnap.forEach((docSnap) => {
      const r = docSnap.data();
      if (r.resultReleased === false) return;
      totalTests += 1;
      avgAccuracy += Number(r.accuracy) || 0;
      (r.weakTopics || []).forEach((wt) => {
        weakTopicCounts[wt] = (weakTopicCounts[wt] || 0) + 1;
      });
    });

    if (totalTests > 0) {
      avgAccuracy = Math.round(avgAccuracy / totalTests);
    }

    const topWeakTopics = Object.entries(weakTopicCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([t]) => t);

    const allowedExams = (institute.enabledExams || ['CUET']).join(', ');

    const systemPrompt = `You are ASVIRO AI Academic Mentor for competitive entrance exams (${allowedExams}).
Provide clear, step-by-step educational explanations, conceptual clarity, and actionable revision tips.
Wrap mathematical formulas in \`$ ... $\` delimiters. Never ask for or output personal student information. Keep responses structured with bullet points and concise steps.`;

    let userPrompt = '';

    if (mode === 'explain_mistake') {
      if (!questionText) {
        throw createHttpError('Question text is required to explain a mistake.', 400);
      }
      userPrompt = `Subject: ${subject}
Question: ${questionText}
Student Selected: ${studentAnswer || 'Unanswered'}
Correct Answer: ${correctAnswer || 'Not provided'}

Explain step-by-step:
1. Why the correct answer is right.
2. What common trap or misconception leads to the wrong choice.
3. A 1-line memory hook to avoid this mistake next time.`;
    } else if (mode === 'study_plan') {
      userPrompt = `Target Exams: ${allowedExams}
Completed Released Tests: ${totalTests}
Average Accuracy: ${avgAccuracy}%
Detected Weak Topics: ${topWeakTopics.length > 0 ? topWeakTopics.join(', ') : 'None detected yet — build foundational speed & accuracy'}
Focus Subject: ${subject}

Create a practical 7-day targeted study & practice plan focusing on these weak topics, including daily NCERT/concept revision steps and CBT accuracy tips.`;
    } else {
      if (!questionText) {
        throw createHttpError('Please type your academic question or concept doubt.', 400);
      }
      userPrompt = `Exam Focus: ${allowedExams} | Subject: ${subject}
Student Doubt: ${questionText}

Give a clear, step-by-step conceptual explanation, key formulas/rules, and 1 quick practice check.`;
    }

    const aiRes = await generateWithAiProviders({
      systemPrompt,
      userPrompt,
      jsonMode: false,
      useCache: mode !== 'study_plan'
    });

    return jsonResponse(event, 200, {
      success: true,
      mode,
      reply: aiRes.text,
      analyticsSummary: {
        releasedTests: totalTests,
        averageAccuracy: avgAccuracy,
        weakTopics: topWeakTopics
      }
    });
  } catch (err) {
    return jsonResponse(event, err.statusCode || 400, {
      success: false,
      error: err.message || 'AI Coach failed to respond.'
    });
  }
};
