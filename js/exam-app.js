import { requireRole, assertExamAccess } from '/services/auth-service.js';
import { getTestMetadata, autosaveAttemptProgress } from '/services/db-service.js';
import { workerPost } from '/services/worker-api.js';
import { showToast, setButtonLoading, escapeHtml } from '/components/ui-components.js';

const testId = new URLSearchParams(window.location.search).get('testId');

let currentProfile = null;
let currentInstitute = null;
let testMeta = null;
let questions = [];
let attemptId = null;
let expiresAtMs = 0;

let currentIndex = 0;
let answers = {};
let markedForReview = new Set();
let isDirty = false;
let isSubmitting = false;
let timerInterval = null;
let autosaveInterval = null;

requireRole(['student'], async ({ profile, institute }) => {
  currentProfile = profile;
  currentInstitute = institute;

  if (!testId) {
    showToast('Invalid test link.', 'error');
    window.location.href = '/student/index.html';
    return;
  }

  try {
    testMeta = await getTestMetadata(testId);
    if (!testMeta || testMeta.instituteId !== institute.id) {
      throw new Error('Examination not found in your institute.');
    }
    if (!assertExamAccess(institute, testMeta.examType)) {
      throw new Error(`Access Denied: ${testMeta.examType} is not enabled for your institute.`);
    }

    populateInstructionsScreen();
  } catch (err) {
    showToast(err.message, 'error');
    setTimeout(() => {
      window.location.href = '/student/index.html';
    }, 1800);
  }
});

function populateInstructionsScreen() {
  document.getElementById('instr-exam-badge').textContent = testMeta.examType;
  document.getElementById('instr-institute-name').textContent = currentInstitute.name;
  document.getElementById('instr-test-title').textContent = testMeta.title;
  document.getElementById('instr-subject-line').textContent = `Subject: ${testMeta.subject} • Pattern v${testMeta.patternVersion || '2026.1'}`;
  document.getElementById('instr-duration').textContent = `${testMeta.durationMinutes} Mins`;
  document.getElementById('instr-qcount').textContent = `${testMeta.totalQuestions} Questions`;
  document.getElementById('instr-marking').textContent = `+${testMeta.positiveMarks} / -${testMeta.negativeMarks}`;

  const cb = document.getElementById('accept-instructions-cb');
  const startBtn = document.getElementById('start-exam-btn');
  cb.addEventListener('change', () => {
    startBtn.disabled = !cb.checked;
  });

  startBtn.addEventListener('click', startOrResumeExam);
}

async function startOrResumeExam() {
  const startBtn = document.getElementById('start-exam-btn');
  setButtonLoading(startBtn, true, 'Syncing with Server...');

  try {
    const session = await workerPost('/api/start-attempt', { testId });
    attemptId = session.attemptId;
    expiresAtMs = Number(session.expiresAt);
    questions = session.questions || [];

    if (questions.length === 0) {
      throw new Error('This test has no questions configured yet.');
    }

    // Merge server-saved state with any fresher localStorage recovery buffer
    const serverAnswers = session.answers || {};
    const localBackup = readLocalBuffer(attemptId);
    answers = { ...serverAnswers, ...(localBackup?.answers || {}) };
    markedForReview = new Set([...(session.markedForReview || []), ...(localBackup?.markedForReview || [])]);
    currentIndex = Math.min(questions.length - 1, Math.max(0, Number(session.currentQuestionIndex) || 0));

    document.getElementById('instructions-screen').classList.add('hidden');
    document.getElementById('active-exam-screen').classList.remove('hidden');

    document.getElementById('cbt-exam-tag').textContent = testMeta.examType;
    document.getElementById('cbt-test-name').textContent = testMeta.title;

    bindExamControls();
    renderQuestion(currentIndex);
    renderPalette();
    startAuthoritativeTimer();
    startPeriodicAutosave();

    if (session.resumed) {
      showToast('Recovered your previous in-progress session.', 'info');
    }
  } catch (err) {
    showToast(err.message || 'Unable to start examination.', 'error');
    setButtonLoading(startBtn, false, 'Start Examination');
  }
}

function bindExamControls() {
  document.getElementById('prev-q-btn').addEventListener('click', () => {
    if (currentIndex > 0) renderQuestion(currentIndex - 1);
  });

  document.getElementById('next-q-btn').addEventListener('click', () => {
    flushAutosaveIfDirty();
    if (currentIndex < questions.length - 1) {
      renderQuestion(currentIndex + 1);
    } else {
      showToast('You are on the last question. Click Submit Test when ready.', 'info');
    }
  });

  document.getElementById('clear-resp-btn').addEventListener('click', () => {
    const q = questions[currentIndex];
    delete answers[q.qId];
    markDirtyAndBuffer();
    renderQuestion(currentIndex);
    renderPalette();
  });

  document.getElementById('mark-review-btn').addEventListener('click', () => {
    const q = questions[currentIndex];
    if (markedForReview.has(q.qId)) {
      markedForReview.delete(q.qId);
    } else {
      markedForReview.add(q.qId);
    }
    markDirtyAndBuffer();
    renderPalette();
    if (currentIndex < questions.length - 1) {
      renderQuestion(currentIndex + 1);
    }
  });

  // Mobile Palette Drawer
  const palettePane = document.getElementById('cbt-palette-pane');
  document.getElementById('toggle-palette-btn').addEventListener('click', () => {
    palettePane.classList.toggle('open');
  });
  document.getElementById('close-palette-btn').addEventListener('click', () => {
    palettePane.classList.remove('open');
  });

  // Submit Confirmation Modal
  const openSubmit = () => {
    const answeredCount = Object.keys(answers).length;
    const reviewCount = markedForReview.size;
    const unansweredCount = Math.max(0, questions.length - answeredCount);

    document.getElementById('submit-summary-stats').innerHTML = `
      <div><span class="small-text text-muted">Answered</span><strong class="text-green" style="display:block">${answeredCount}</strong></div>
      <div><span class="small-text text-muted">Review</span><strong class="text-warning" style="display:block">${reviewCount}</strong></div>
      <div><span class="small-text text-muted">Unanswered</span><strong style="display:block">${unansweredCount}</strong></div>
    `;
    document.getElementById('submit-confirm-modal').classList.remove('hidden');
  };

  document.getElementById('open-submit-modal-btn').addEventListener('click', openSubmit);
  document.getElementById('palette-submit-btn').addEventListener('click', openSubmit);
  document.getElementById('cancel-submit-btn').addEventListener('click', () => {
    document.getElementById('submit-confirm-modal').classList.add('hidden');
  });
  document.getElementById('close-submit-modal').addEventListener('click', () => {
    document.getElementById('submit-confirm-modal').classList.add('hidden');
  });

  document.getElementById('confirm-submit-btn').addEventListener('click', () => submitExamination(false));

  window.addEventListener('online', () => {
    setSaveStatus('saving', '● Syncing...');
    flushAutosaveIfDirty();
  });
  window.addEventListener('offline', () => {
    setSaveStatus('offline', '● Offline (Buffered)');
  });
}

function renderQuestion(index) {
  currentIndex = index;
  const q = questions[index];
  if (!q) return;

  document.getElementById('q-number-label').textContent = `Question ${index + 1} of ${questions.length}`;
  document.getElementById('q-topic-tag').textContent = q.topic || testMeta.subject;
  document.getElementById('q-marks-tag').textContent = `+${testMeta.positiveMarks} / -${testMeta.negativeMarks}`;
  document.getElementById('q-text-display').textContent = q.text;

  const imgWrap = document.getElementById('q-image-wrap');
  const imgEl = document.getElementById('q-image-el');
  if (q.imageUrl) {
    imgEl.src = q.imageUrl;
    imgWrap.classList.remove('hidden');
  } else {
    imgWrap.classList.add('hidden');
  }

  const optionsList = document.getElementById('q-options-list');
  const selectedOpt = answers[q.qId] || null;

  optionsList.innerHTML = (q.options || [])
    .map(
      (opt) => `
      <button type="button" class="option-card ${selectedOpt === opt.id ? 'selected' : ''}" data-opt-id="${escapeHtml(opt.id)}" role="radio" aria-checked="${selectedOpt === opt.id}">
        <span class="opt-key">${escapeHtml(opt.id)}</span>
        <span>${escapeHtml(opt.text)}</span>
      </button>
    `
    )
    .join('');

  optionsList.querySelectorAll('.option-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      answers[q.qId] = btn.dataset.optId;
      markDirtyAndBuffer();
      renderQuestion(currentIndex);
      renderPalette();
    });
  });

  renderPalette();
}

function renderPalette() {
  const grid = document.getElementById('question-palette-grid');
  let answered = 0;
  let review = 0;

  grid.innerHTML = questions
    .map((q, idx) => {
      const isAns = Boolean(answers[q.qId]);
      const isRev = markedForReview.has(q.qId);
      if (isAns) answered++;
      if (isRev) review++;

      let cls = 'pal-btn';
      if (isRev) cls += ' review';
      else if (isAns) cls += ' answered';
      if (idx === currentIndex) cls += ' current';

      return `<button type="button" class="${cls}" data-jump-idx="${idx}">${idx + 1}</button>`;
    })
    .join('');

  document.getElementById('count-answered').textContent = answered;
  document.getElementById('count-review').textContent = review;
  document.getElementById('count-left').textContent = Math.max(0, questions.length - answered);

  grid.querySelectorAll('[data-jump-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renderQuestion(Number(btn.dataset.jumpIdx));
      document.getElementById('cbt-palette-pane').classList.remove('open');
    });
  });
}

function markDirtyAndBuffer() {
  isDirty = true;
  setSaveStatus('saving', '● Unsaved...');
  try {
    localStorage.setItem(
      `asviro_attempt_${attemptId}`,
      JSON.stringify({
        answers,
        markedForReview: Array.from(markedForReview),
        updatedAt: Date.now()
      })
    );
  } catch (_) {}
}

function readLocalBuffer(id) {
  try {
    const raw = localStorage.getItem(`asviro_attempt_${id}`);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function clearLocalBuffer(id) {
  try {
    localStorage.removeItem(`asviro_attempt_${id}`);
  } catch (_) {}
}

function setSaveStatus(state, text) {
  const el = document.getElementById('autosave-indicator');
  if (!el) return;
  el.className = `save-badge ${state}`;
  el.textContent = text;
}

async function flushAutosaveIfDirty() {
  if (!isDirty || !attemptId || isSubmitting) return;
  if (!navigator.onLine) {
    setSaveStatus('offline', '● Offline (Buffered)');
    return;
  }

  try {
    isDirty = false;
    await autosaveAttemptProgress(attemptId, {
      answers,
      markedForReview: Array.from(markedForReview),
      currentQuestionIndex: currentIndex
    });
    setSaveStatus('saved', '● Saved');
  } catch (_) {
    isDirty = true;
    setSaveStatus('offline', '● Retry Pending');
  }
}

function startPeriodicAutosave() {
  // Throttled 25-second cloud sync protects Firestore Spark write quotas
  autosaveInterval = setInterval(flushAutosaveIfDirty, 25000);
}

function startAuthoritativeTimer() {
  const timerEl = document.getElementById('cbt-timer');

  const tick = () => {
    const remainingMs = expiresAtMs - Date.now();
    if (remainingMs <= 0) {
      timerEl.textContent = '00:00';
      clearInterval(timerInterval);
      submitExamination(true);
      return;
    }

    const totalSec = Math.floor(remainingMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;

    timerEl.textContent =
      hrs > 0
        ? `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

    if (totalSec <= 120) {
      timerEl.classList.add('urgent');
    }
  };

  tick();
  timerInterval = setInterval(tick, 1000);
}

async function submitExamination(isAutoTimeout = false) {
  if (isSubmitting) return;
  isSubmitting = true;

  clearInterval(timerInterval);
  clearInterval(autosaveInterval);

  const confirmBtn = document.getElementById('confirm-submit-btn');
  setButtonLoading(confirmBtn, true, isAutoTimeout ? 'Time Up — Submitting...' : 'Calculating Score...');

  try {
    const result = await workerPost('/api/submit-attempt', {
      attemptId,
      answers
    });

    clearLocalBuffer(attemptId);
    showToast(
      `Submitted! Score: ${result.score} / ${result.maxMarks} (${Math.round(result.accuracy)}% Accuracy)`,
      'success'
    );

    setTimeout(() => {
      window.location.href = `/student/index.html?exam=${encodeURIComponent(testMeta.examType)}`;
    }, 1500);
  } catch (err) {
    isSubmitting = false;
    setButtonLoading(confirmBtn, false, 'Yes, Submit Now');
    showToast(err.message || 'Submission failed. Retrying...', 'error');
  }
}
