import { getExamPattern } from '/config/exam-patterns.js';
import { requireRole, logoutUser, assertExamAccess } from '/services/auth-service.js';
import {
  listInstituteBatches,
  createTestWithProtectedKey,
  listTestsForInstitute,
  listResultsForInstitute,
  saveTeacherFeedbackOnResult
} from '/services/db-service.js';
import {
  showToast,
  setButtonLoading,
  applyInstituteBranding,
  renderEnabledExamBadges,
  initDashboardNavigation,
  escapeHtml,
  formatTimestamp
} from '/components/ui-components.js';

let currentInstitute = null;
let currentProfile = null;
let assignedBatches = [];
let questionCounter = 0;

requireRole(['teacher'], async ({ profile, institute }) => {
  currentProfile = profile;
  currentInstitute = institute;

  document.getElementById('teacher-name-display').textContent = profile.name || 'Teacher';
  document.getElementById('logout-btn').addEventListener('click', logoutUser);
  document.getElementById('mobile-logout-btn').addEventListener('click', logoutUser);

  applyInstituteBranding(institute);
  renderEnabledExamBadges(institute.enabledExams || []);

  initDashboardNavigation((view) => {
    if (view === 'results') loadStudentResults();
  });

  await initializeTeacherWorkspace();
});

async function initializeTeacherWorkspace() {
  const allBatches = await listInstituteBatches(currentInstitute.id);
  const myBatchIds = currentProfile.batchIds || [];

  // Teachers only see batches assigned to them (fallback to all institute batches if none explicitly mapped yet)
  assignedBatches =
    myBatchIds.length > 0
      ? allBatches.filter((b) => myBatchIds.includes(b.id) || (b.teacherIds || []).includes(currentProfile.uid))
      : allBatches;

  setupExamSelector();
  setupQuestionBuilder();
  await loadTeacherTests();
}

function setupExamSelector() {
  const examSelect = document.getElementById('test-exam-type');
  const subjectSelect = document.getElementById('test-subject');
  const batchSelect = document.getElementById('test-batch');

  const enabled = currentInstitute.enabledExams || [];
  examSelect.innerHTML = enabled
    .map((ex) => `<option value="${escapeHtml(ex)}">${escapeHtml(ex)}</option>`)
    .join('');

  const syncPatternDefaults = () => {
    const selectedExam = examSelect.value;
    const pattern = getExamPattern(selectedExam);

    subjectSelect.innerHTML = pattern.subjects
      .map((sub) => `<option value="${escapeHtml(sub)}">${escapeHtml(sub)}</option>`)
      .join('');

    document.getElementById('test-duration').value = pattern.defaultDurationMinutes;
    document.getElementById('test-pos-marks').value = pattern.defaultPositiveMarks;
    document.getElementById('test-neg-marks').value = pattern.defaultNegativeMarks;

    const matchingBatches = assignedBatches.filter((b) => b.examType === selectedExam);
    batchSelect.innerHTML =
      matchingBatches.length > 0
        ? matchingBatches.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('')
        : '<option value="">No batch for this exam (Ask Owner)</option>';
  };

  examSelect.addEventListener('change', syncPatternDefaults);
  if (enabled.length > 0) syncPatternDefaults();
}

function setupQuestionBuilder() {
  const container = document.getElementById('questions-builder-container');
  const addBtn = document.getElementById('add-question-btn');

  const addQuestionBlock = () => {
    questionCounter += 1;
    const idx = questionCounter;
    const block = document.createElement('div');
    block.className = 'glass-card question-editor-card';
    block.dataset.qIndex = idx;

    block.innerHTML = `
      <div class="card-header-row">
        <strong>Question #${idx}</strong>
        <button type="button" class="btn btn-danger btn-sm remove-q-btn">Remove</button>
      </div>
      <div class="grid-2 mt-md">
        <div class="form-group">
          <label>Topic Name *</label>
          <input type="text" class="input-field q-topic" placeholder="e.g., Electrostatics / Organic Chemistry" required />
        </div>
        <div class="form-group">
          <label>Difficulty</label>
          <select class="input-field q-difficulty">
            <option value="Easy">Easy</option>
            <option value="Medium" selected>Medium</option>
            <option value="Hard">Hard</option>
          </select>
        </div>
      </div>
      <div class="form-group mt-md">
        <label>Question Statement *</label>
        <textarea class="input-field q-text" rows="3" placeholder="Enter question text clearly..." required></textarea>
      </div>
      <div class="grid-2 mt-md">
        <input type="text" class="input-field q-opt-a" placeholder="Option A *" required />
        <input type="text" class="input-field q-opt-b" placeholder="Option B *" required />
        <input type="text" class="input-field q-opt-c" placeholder="Option C *" required />
        <input type="text" class="input-field q-opt-d" placeholder="Option D *" required />
      </div>
      <div class="grid-2 mt-md">
        <div class="form-group">
          <label class="text-cyan">Correct Option (Stored Securely on Server) *</label>
          <select class="input-field q-correct" required>
            <option value="A">Option A</option>
            <option value="B">Option B</option>
            <option value="C">Option C</option>
            <option value="D">Option D</option>
          </select>
        </div>
        <div class="form-group">
          <label>Solution Explanation (Shown only after submission)</label>
          <input type="text" class="input-field q-explanation" placeholder="Brief step-by-step hint" />
        </div>
      </div>
    `;

    block.querySelector('.remove-q-btn').addEventListener('click', () => {
      if (container.children.length <= 1) {
        showToast('At least one question is required.', 'warning');
        return;
      }
      block.remove();
    });

    container.appendChild(block);
  };

  addBtn.addEventListener('click', addQuestionBlock);
  addQuestionBlock(); // Start with Question #1 ready

  document.getElementById('create-test-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const examType = document.getElementById('test-exam-type').value;
    if (!assertExamAccess(currentInstitute, examType)) {
      showToast('Access Denied: Your institute is not licensed for this exam.', 'error');
      return;
    }

    const batchId = document.getElementById('test-batch').value;
    if (!batchId) {
      showToast('Please select a valid batch assigned to this exam.', 'warning');
      return;
    }

    const title = document.getElementById('test-title').value.trim();
    const subject = document.getElementById('test-subject').value;
    const durationMinutes = Number(document.getElementById('test-duration').value);
    const positiveMarks = Number(document.getElementById('test-pos-marks').value);
    const negativeMarks = Number(document.getElementById('test-neg-marks').value);
    const shuffleQuestions = document.getElementById('test-shuffle-q').checked;
    const shuffleOptions = document.getElementById('test-shuffle-opt').checked;

    const qCards = Array.from(container.querySelectorAll('.question-editor-card'));
    const questionsList = [];
    const answerKeyMap = {};

    qCards.forEach((card, index) => {
      const qId = `q_${index + 1}_${Math.random().toString(36).slice(2, 6)}`;
      const topic = card.querySelector('.q-topic').value.trim() || 'General';
      const difficulty = card.querySelector('.q-difficulty').value;
      const text = card.querySelector('.q-text').value.trim();
      const optA = card.querySelector('.q-opt-a').value.trim();
      const optB = card.querySelector('.q-opt-b').value.trim();
      const optC = card.querySelector('.q-opt-c').value.trim();
      const optD = card.querySelector('.q-opt-d').value.trim();
      const correctOption = card.querySelector('.q-correct').value;
      const explanation = card.querySelector('.q-explanation').value.trim();

      questionsList.push({
        qId,
        section: subject,
        subject,
        topic,
        difficulty,
        text,
        options: [
          { id: 'A', text: optA },
          { id: 'B', text: optB },
          { id: 'C', text: optC },
          { id: 'D', text: optD }
        ]
      });

      answerKeyMap[qId] = {
        correctOption,
        explanation,
        topic,
        subject
      };
    });

    const btn = document.getElementById('publish-test-btn');
    setButtonLoading(btn, true, 'Publishing & Locking Key...');

    try {
      const pattern = getExamPattern(examType);
      await createTestWithProtectedKey({
        instituteId: currentInstitute.id,
        createdBy: currentProfile.uid,
        meta: {
          examType,
          patternVersion: pattern.version,
          title,
          subject,
          durationMinutes,
          positiveMarks,
          negativeMarks,
          shuffleQuestions,
          shuffleOptions,
          batchId
        },
        questionsList,
        answerKeyMap
      });

      showToast('Test published with protected server answer key!', 'success');
      e.target.reset();
      container.innerHTML = '';
      questionCounter = 0;
      addQuestionBlock();
      await loadTeacherTests();
      document.querySelector('[data-view="tests"]').click();
    } catch (err) {
      showToast(err.message || 'Failed to publish test.', 'error');
    } finally {
      setButtonLoading(btn, false, 'Publish Test & Lock Answer Key');
    }
  });
}

async function loadTeacherTests() {
  const el = document.getElementById('teacher-tests-list');
  const tests = await listTestsForInstitute(currentInstitute.id);
  const allowedTests = tests.filter((t) => assertExamAccess(currentInstitute, t.examType));

  if (allowedTests.length === 0) {
    el.innerHTML = '<div class="empty-state">No tests created yet. Click "+ Create Test" to author your first CBT paper.</div>';
    return;
  }

  el.innerHTML = allowedTests
    .map(
      (t) => `
      <article class="glass-card">
        <div class="card-header-row">
          <span class="badge badge-cyan">${escapeHtml(t.examType)}</span>
          <span class="badge badge-green">${escapeHtml(t.status)}</span>
        </div>
        <h3 class="mt-md">${escapeHtml(t.title)}</h3>
        <p class="text-muted small-text">${escapeHtml(t.subject)} • ${t.totalQuestions} Qs • ${t.durationMinutes} Mins</p>
        <p class="small-text text-secondary mt-md">Marking: +${t.positiveMarks} / -${t.negativeMarks}</p>
      </article>
    `
    )
    .join('');
}

async function loadStudentResults() {
  const el = document.getElementById('teacher-results-list');
  el.innerHTML = '<div class="skeleton-box"></div>';
  const results = await listResultsForInstitute(currentInstitute.id, 30);

  if (results.length === 0) {
    el.innerHTML = '<div class="empty-state">No student results available yet.</div>';
    return;
  }

  el.innerHTML = results
    .map(
      (r) => `
      <div class="list-row-card">
        <div>
          <strong>${escapeHtml(r.studentName)}</strong>
          <span class="badge badge-cyan">${escapeHtml(r.examType)}</span>
          <div class="text-muted small-text">${escapeHtml(r.testTitle)} • ${formatTimestamp(r.submittedAt)}</div>
          <div class="small-text text-warning">Weak Topics: ${escapeHtml((r.weakTopics || []).join(', ') || 'None')}</div>
        </div>
        <div>
          <strong class="text-cyan">${r.score} / ${r.maxMarks}</strong>
          <button type="button" class="btn btn-secondary btn-sm" data-feedback-id="${r.id}">
            ${r.teacherFeedback ? 'Edit Note' : '+ Feedback'}
          </button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-feedback-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const note = prompt('Enter constructive performance feedback for this student:');
      if (!note) return;
      await saveTeacherFeedbackOnResult(btn.dataset.feedbackId, note.trim());
      showToast('Feedback saved to student result.', 'success');
      await loadStudentResults();
    });
  });
}
