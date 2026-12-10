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
const { getAiConfig, generateWithAiProviders } = require('./_lib/ai-provider');

const MAX_TEXT_CHARS = 55000;
const MAX_IMAGES = 8;
const MAX_IMAGE_B64 = 6 * 1024 * 1024;

exports.handler = async (event) => {
  const pre = handlePreflight(event);
  if (pre) return pre;

  if (event.httpMethod !== 'POST') {
    return jsonResponse(event, 405, { success: false, error: 'Method not allowed. Use POST.' });
  }

  const ip = getClientIp(event);
  const path = getNormalizedPath(event);
  if (!checkRateLimit(`${ip}:ai-creator`, 40, 60000)) {
    return jsonResponse(event, 429, { success: false, error: 'AI rate limit reached. Please wait 60 seconds.' });
  }

  try {
    const caller = await verifyCaller(event);
    const profile = await getCallerProfile(caller.uid);
    if (!profile || profile.status !== 'active') {
      throw createHttpError('Unauthorized user profile.', 403);
    }

    const body = parseJsonBody(event);
    const action = body.action || path;

    if (action.endsWith('init-resumable-upload')) {
      return await handleInitResumableUpload(event, profile, body);
    }
    if (action.endsWith('process-file-uri')) {
      return await handleProcessFileUri(event, profile, body);
    }
    if (action.endsWith('regenerate-question')) {
      return await handleRegenerateQuestion(event, profile, body);
    }
    return await handleProcessContent(event, profile, body);
  } catch (err) {
    return jsonResponse(event, err.statusCode || 400, {
      success: false,
      error: err.message || 'AI Exam Creator failed.'
    });
  }
};

async function resolvePermissions(profile, requestedExam, requestedSubject) {
  const db = getDb();
  const instSnap = await db.collection('institutes').doc(profile.instituteId).get();
  if (!instSnap.exists || instSnap.data().status !== 'active') {
    throw createHttpError('Your institute is inactive or suspended.', 403);
  }
  const institute = instSnap.data();

  let allowedExams =
    Array.isArray(institute.enabledExams) && institute.enabledExams.length > 0
      ? institute.enabledExams
      : ['CUET'];

  if (profile.role === 'student' && Array.isArray(profile.batchIds) && profile.batchIds.length > 0) {
    const batchExams = [];
    for (const bId of profile.batchIds.slice(0, 10)) {
      const bSnap = await db.collection('batches').doc(bId).get();
      if (bSnap.exists && bSnap.data().examType && allowedExams.includes(bSnap.data().examType)) {
        batchExams.push(bSnap.data().examType);
      }
    }
    if (batchExams.length > 0) {
      allowedExams = [...new Set(batchExams)];
    }
  }

  const reqExamUpper = String(requestedExam || '').trim().toUpperCase();
  const finalExam = allowedExams.includes(reqExamUpper) ? reqExamUpper : allowedExams[0];

  let finalSubject = String(requestedSubject || 'Physics').trim();
  if (profile.role === 'teacher' && profile.assignedSubject && profile.assignedSubject !== 'ALL') {
    finalSubject = profile.assignedSubject;
  }

  return { institute, allowedExams, finalExam, finalSubject };
}

async function handleInitResumableUpload(event, profile, body) {
  const aiCfg = getAiConfig();
  if (!aiCfg.geminiKey) {
    throw createHttpError('GEMINI_API_KEY is missing in Netlify Environment Variables.', 503);
  }
  if (aiCfg.isVertexExpress) {
    throw createHttpError(
      'Your GEMINI_API_KEY starts with "AQ." (Vertex AI Express). Large PDF File Upload requires a free Google AI Studio key (AIzaSy...) in GEMINI_API_KEY, or use Photo/Notes/Topic mode.',
      400
    );
  }

  const fileName = String(body.fileName || 'document.pdf').slice(0, 140);
  const mimeType = String(body.mimeType || 'application/pdf');
  const fileSize = Number(body.fileSize) || 0;

  if (fileSize <= 0 || fileSize > 850 * 1024 * 1024) {
    throw createHttpError('PDF file size must be between 1 KB and 850 MB.', 400);
  }

  const initRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(aiCfg.geminiKey)}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(fileSize),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ file: { display_name: fileName } })
    }
  );

  const uploadUrl =
    initRes.headers.get('X-Goog-Upload-URL') || initRes.headers.get('x-goog-upload-url');
  if (!initRes.ok || !uploadUrl) {
    throw createHttpError('Failed to initialize Gemini resumable PDF stream.', 502);
  }

  const db = getDb();
  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  await db.collection('documentJobs').doc(jobId).set({
    jobId,
    instituteId: profile.instituteId,
    createdBy: profile.uid,
    creatorRole: profile.role,
    fileName,
    mimeType,
    fileSize,
    status: 'uploading',
    progress: 10,
    createdAt: new Date().toISOString()
  });

  return jsonResponse(event, 200, { success: true, jobId, uploadUrl });
}

async function waitForGeminiFileActive(fileUri, apiKey) {
  const match = fileUri.match(/files\/([a-zA-Z0-9_-]+)/);
  if (!match) return;
  const fileId = match[1];
  for (let i = 0; i < 8; i++) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/files/${fileId}?key=${encodeURIComponent(apiKey)}`
    );
    const meta = await res.json().catch(() => ({}));
    if (meta.state === 'ACTIVE') return;
    if (meta.state === 'FAILED') {
      throw createHttpError('Gemini could not process this PDF file.', 502);
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
}

async function handleProcessFileUri(event, profile, body) {
  const aiCfg = getAiConfig();
  const { finalExam, finalSubject } = await resolvePermissions(profile, body.examType, body.subject);

  const jobId = String(body.jobId || '').trim();
  const fileUri = String(body.fileUri || '').trim();
  const mimeType = String(body.mimeType || 'application/pdf');
  const sourceDocument = String(body.fileName || 'Uploaded PDF').slice(0, 120);
  const mode = body.mode === 'extract' ? 'extract' : 'generate';
  const count = Math.min(40, Math.max(1, Number(body.count) || 15));
  const pageRange = String(body.pageRange || 'all').trim();

  if (!fileUri) throw createHttpError('Missing uploaded fileUri.', 400);

  await waitForGeminiFileActive(fileUri, aiCfg.geminiKey);

  const batchTargets =
    count > 15
      ? [Math.ceil(count / 2), Math.floor(count / 2)]
      : [count];

  const batchPromises = batchTargets.map((batchCount, idx) => {
    const batchHint =
      batchTargets.length > 1
        ? `Batch ${idx + 1} of ${batchTargets.length} (focus on ${idx === 0 ? 'earlier' : 'later'} pages in range: ${pageRange})`
        : `Pages: ${pageRange}`;

    const systemPrompt = buildPaperSetterPrompt(mode, finalExam, finalSubject, batchCount, batchHint);
    const userPrompt =
      mode === 'extract'
        ? `Extract existing ${finalExam} (${finalSubject}) MCQs from the attached PDF (${batchHint}).`
        : `Read the attached PDF (${batchHint}) and generate ${batchCount} high-yield ${finalExam} MCQs for ${finalSubject}.`;

    return generateWithAiProviders({
      systemPrompt,
      userPrompt,
      filePart: { file_data: { mime_type: mimeType, file_uri: fileUri } },
      jsonMode: true,
      useCache: false
    });
  });

  const batchResults = await Promise.all(batchPromises);
  let mergedRaw = [];
  batchResults.forEach((r) => {
    mergedRaw.push(...parseJsonArraySafe(r.text));
  });

  const saved = await persistStructuredQuestions({
    rawList: mergedRaw,
    profile,
    examType: finalExam,
    subject: finalSubject,
    sourceType: 'pdf',
    sourceDocument,
    generationMode: mode,
    jobId
  });

  if (jobId) {
    const db = getDb();
    await db
      .collection('documentJobs')
      .doc(jobId)
      .set(
        {
          status: 'completed',
          progress: 100,
          extractedCount: saved.length,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
  }

  return jsonResponse(event, 200, {
    success: true,
    count: saved.length,
    questions: saved
  });
}

async function handleProcessContent(event, profile, body) {
  const { finalExam, finalSubject } = await resolvePermissions(profile, body.examType, body.subject);

  const sourceType = String(body.sourceType || 'topic');
  const sourceDocument = String(body.sourceDocument || sourceType.toUpperCase()).slice(0, 120);
  const mode = body.mode === 'extract' ? 'extract' : 'generate';
  const topic = String(body.topic || '').trim();
  const rawText = String(body.text || '').slice(0, MAX_TEXT_CHARS);
  const count = Math.min(35, Math.max(1, Number(body.count) || 10));
  const rawImages = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];

  const inlineImageParts = [];
  rawImages.forEach((img) => {
    const b64 = String(img.base64 || img.data || '')
      .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
      .trim();
    const mime = String(img.mimeType || img.mime || 'image/jpeg')
      .toLowerCase()
      .replace(/^image\/jpg$/, 'image/jpeg');
    if (b64 && b64.length <= MAX_IMAGE_B64) {
      inlineImageParts.push({ inline_data: { mime_type: mime, data: b64 } });
    }
  });

  const systemPrompt = buildPaperSetterPrompt(mode, finalExam, finalSubject, count, '1');
  let userPrompt = '';

  if (sourceType === 'photo' && inlineImageParts.length > 0) {
    userPrompt =
      mode === 'extract'
        ? `Extract EVERY existing MCQ from these ${inlineImageParts.length} page image(s) for ${finalExam} (${finalSubject}).`
        : `Read these ${inlineImageParts.length} study note / textbook page image(s) and generate ${count} ${finalExam}-standard MCQs for ${finalSubject}.`;
  } else if (sourceType === 'notes' && rawText.length >= 15) {
    const compactNotes = rawText.replace(/\s+/g, ' ').trim();
    userPrompt =
      mode === 'extract'
        ? `Extract existing MCQs verbatim from the following document text:\n\n${compactNotes}`
        : `Generate ${count} high-yield ${finalExam} MCQs for ${finalSubject} strictly from these study notes:\n\n${compactNotes}`;
  } else {
    if (!topic) {
      throw createHttpError('Please enter a chapter/topic name, paste study notes, or upload photos.', 400);
    }
    userPrompt = `Generate ${count} authentic ${finalExam}-level MCQs on Subject: ${finalSubject}, Chapter/Topic: "${topic}".`;
  }

  const aiRes = await generateWithAiProviders({
    systemPrompt,
    userPrompt,
    inlineImageParts,
    jsonMode: true,
    useCache: sourceType === 'topic' || sourceType === 'notes'
  });

  const parsed = parseJsonArraySafe(aiRes.text);
  const saved = await persistStructuredQuestions({
    rawList: parsed,
    profile,
    examType: finalExam,
    subject: finalSubject,
    sourceType,
    sourceDocument,
    generationMode: mode,
    jobId: ''
  });

  return jsonResponse(event, 200, {
    success: true,
    provider: aiRes.provider,
    model: aiRes.model,
    count: saved.length,
    questions: saved
  });
}

async function handleRegenerateQuestion(event, profile, body) {
  const { finalExam, finalSubject } = await resolvePermissions(profile, body.examType, body.subject);
  const originalQuestion = String(body.question || '').trim();
  const topic = String(body.topic || 'Core Concepts').trim();

  if (!originalQuestion) {
    throw createHttpError('Original question text is required for regeneration.', 400);
  }

  const systemPrompt = buildPaperSetterPrompt('generate', finalExam, finalSubject, 1, '1');
  const userPrompt = `Create 1 improved, fresh ${finalExam}-standard MCQ on Subject: ${finalSubject}, Topic: "${topic}" that tests the same concept as this draft without duplicating its exact wording:\n"${originalQuestion}"`;

  const aiRes = await generateWithAiProviders({
    systemPrompt,
    userPrompt,
    jsonMode: true,
    useCache: false
  });

  const parsed = parseJsonArraySafe(aiRes.text);
  if (parsed.length === 0) {
    throw createHttpError('Could not regenerate question. Please try again.', 502);
  }

  const normalized = normalizeAndShuffleQuestion(parsed[0], 0, {
    profile,
    examType: finalExam,
    subject: finalSubject,
    sourceType: 'regenerated',
    sourceDocument: 'AI Regeneration',
    generationMode: 'generate',
    jobId: ''
  });

  return jsonResponse(event, 200, {
    success: true,
    question: normalized
  });
}

function buildPaperSetterPrompt(mode, examType, subject, count, pageInfo) {
  const blueprints = {
    JEE: 'JEE MAIN NTA STANDARD: Multi-concept numerical & analytical problems with realistic distractor traps and calculus/algebraic rigor.',
    NEET: 'NEET UG NTA STANDARD: Strict NCERT line-by-line conceptual MCQs including Assertion-Reason and Statement I/II patterns.',
    CUET: 'CUET UG NTA STANDARD: NCERT Class 12 domain-specific conceptual, case-based, and General Test analytical MCQs.',
    NDA: 'UPSC NDA STANDARD: Conceptual speed-accuracy questions matching UPSC NDA syllabus.',
    CTET: 'CTET STANDARD: Child pedagogy & subject methodology application MCQs.',
    PTET: 'PTET STANDARD: Teaching aptitude, reasoning, and general awareness MCQs.',
    UPSC: 'UPSC PRELIMS STANDARD: Multi-statement analytical MCQs ("How many of the above statements are correct?").',
    SCHOOL: 'CBSE/BOARD STANDARD: Competency-based conceptual MCQs.'
  };

  const examGuide = blueprints[examType] || blueprints.CUET;

  return `You are a Senior Paper Setter for ${examType}.
${examGuide}
Mode: ${
    mode === 'extract'
      ? 'EXTRACT EXISTING QUESTIONS VERBATIM (strip old numbering like Q.1 or (a), preserve exact meaning and options)'
      : 'GENERATE NEW EXAM-GRADE MCQs'
  }.
Subject: ${subject}. Target Count: up to ${count} questions (${pageInfo}).
RULES:
1. Eliminate duplicate questions and ensure all 4 options (A, B, C, D) are distinct.
2. Wrap mathematical expressions in \`$ ... $\` delimiters. Escape backslashes properly inside JSON (\`\\\\frac\`).
3. Provide a clear, concise step-by-step solution in "explanation" (max 30 words).
4. Put the CORRECT answer at "A" (our backend shuffles options randomly).
5. Do NOT fabricate page numbers; use integer sourcePage only if known from document context, else null. Set "uncertain": true if the source text was ambiguous or lacked an answer key.

Return ONLY a valid JSON array:
[{"question":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"correctOption":"A","explanation":"...","subject":"${subject}","chapter":"...","topic":"...","difficulty":"medium","sourcePage":null,"uncertain":false}]`;
}

function isJsonComplete(text) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return depth === 0;
}

function parseJsonArraySafe(rawText) {
  let cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .trim();
  const fb = cleaned.indexOf('[');
  const lb = cleaned.lastIndexOf(']');
  if (fb >= 0 && lb > fb) cleaned = cleaned.slice(fb, lb + 1);
  if (!isJsonComplete(cleaned)) return [];
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.questions)) return parsed.questions;
  } catch (_) {}
  return [];
}

function normalizeAndShuffleQuestion(raw, idx, meta) {
  const qText = String(raw.question || '').trim();
  const opts = raw.options || {};
  const rawEntries = ['A', 'B', 'C', 'D'].map((k) => ({
    text: String(opts[k] || '').trim(),
    isCorrect: k === (['A', 'B', 'C', 'D'].includes(String(raw.correctOption || '').toUpperCase())
      ? String(raw.correctOption).toUpperCase()
      : 'A')
  }));

  if (!qText || rawEntries.some((e) => !e.text)) return null;

  for (let i = rawEntries.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rawEntries[i], rawEntries[j]] = [rawEntries[j], rawEntries[i]];
  }

  const keys = ['A', 'B', 'C', 'D'];
  const shuffledOptions = {};
  let finalCorrect = 'A';
  rawEntries.forEach((entry, i) => {
    shuffledOptions[keys[i]] = entry.text;
    if (entry.isCorrect) finalCorrect = keys[i];
  });

  const uncertain = Boolean(raw.uncertain);
  const reviewStatus = uncertain ? 'needs_review' : 'pending';
  const questionId = `qb_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;

  return {
    questionId,
    instituteId: meta.profile.instituteId,
    createdBy: meta.profile.uid,
    creatorRole: meta.profile.role,
    examType: meta.examType,
    subject: meta.subject,
    chapter: String(raw.chapter || 'General').trim(),
    topic: String(raw.topic || 'Core Concepts').trim(),
    difficulty: ['easy', 'medium', 'hard'].includes(raw.difficulty) ? raw.difficulty : 'medium',
    question: qText,
    options: shuffledOptions,
    correctOption: finalCorrect,
    explanation: String(raw.explanation || '').trim(),
    sourceType: meta.sourceType,
    sourceDocument: meta.sourceDocument,
    sourcePage: typeof raw.sourcePage === 'number' && raw.sourcePage > 0 ? raw.sourcePage : null,
    generationMode: meta.generationMode,
    reviewStatus: meta.profile.role === 'student' ? 'student_practice' : reviewStatus,
    uncertain,
    jobId: meta.jobId || '',
    createdAt: new Date().toISOString()
  };
}

async function persistStructuredQuestions({
  rawList,
  profile,
  examType,
  subject,
  sourceType,
  sourceDocument,
  generationMode,
  jobId
}) {
  const db = getDb();
  const seenQuestions = new Set();
  const saved = [];

  const batchWriter = db.batch();
  let writeCount = 0;

  for (let i = 0; i < rawList.length; i++) {
    const docObj = normalizeAndShuffleQuestion(rawList[i] || {}, i, {
      profile,
      examType,
      subject,
      sourceType,
      sourceDocument,
      generationMode,
      jobId
    });
    if (!docObj) continue;

    const fingerprint = docObj.question.toLowerCase().replace(/\s+/g, ' ').slice(0, 140);
    if (seenQuestions.has(fingerprint)) continue;
    seenQuestions.add(fingerprint);

    if (profile.role === 'teacher' || profile.role === 'institute_owner') {
      const ref = db.collection('questionBank').doc(docObj.questionId);
      batchWriter.set(ref, docObj);
      writeCount += 1;
    }
    saved.push(docObj);
  }

  if (writeCount > 0) {
    await batchWriter.commit();
  }

  return saved;
}
