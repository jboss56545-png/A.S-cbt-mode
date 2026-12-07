import { requireRole, logoutUser, assertExamAccess } from '/services/auth-service.js';
import {
  listTestsForInstitute,
  findActiveStudentAttempt,
  listStudentResults,
  getStudentExamAnalytics
} from '/services/db-service.js';
import {
  showToast,
  applyInstituteBranding,
  initDashboardNavigation,
  renderScoreTrendChart,
  escapeHtml,
  formatTimestamp
} from '/components/ui-components.js';

let currentInstitute = null;
let currentProfile = null;
let activeExamType = null;
let allTestsCache = [];
let resultsCache = [];

requireRole(['student'], async ({ profile, institute }) => {
  currentProfile = profile;
  currentInstitute = institute;

  document.getElementById('student-name-display').textContent = profile.name || 'Student';
  document.getElementById('logout-btn').addEventListener('click', logoutUser);
  document.getElementById('mobile-logout-btn').addEventListener('click', logoutUser);

  applyInstituteBranding(institute);

  const enabledExams = institute.enabledExams || [];
  if (enabledExams.length === 0) {
    showToast('No examinations are currently enabled for your institute.', 'warning');
    return;
  }

  // Check URL param ?exam= but strictly validate against institute.enabledExams
  const requestedExam = new URLSearchParams(window.location.search).get('exam');
  if (requestedExam && !assertExamAccess(institute, requestedExam)) {
    showToast(`Access Denied: ${requestedExam} is not enabled for ${institute.name}.`, 'error');
  }
  activeExamType = requestedExam && assertExamAccess(institute, requestedExam) ? requestedExam : enabledExams[0];

  renderExamSwitcher(enabledExams);
  initDashboardNavigation((view) => {
    if (view === 'analytics') loadExamAnalytics();
    if (view === 'history') loadExamHistory();
  });

  await checkActiveAttemptRecovery();
  await loadAssignedTests();
  setupResultModal();
});

function renderExamSwitcher(enabledExams) {
  const container = document.getElementById('student-exam-switcher');
  container.innerHTML = enabledExams
    .map(
      (ex) => `
      <button type="button" class="exam-pill-btn ${ex === activeExamType ? 'active' : ''}" data-switch-exam="${escapeHtml(ex)}">
        ${escapeHtml(ex)}
      </button>
    `
    )
    .join('');

  container.querySelectorAll('[data-switch-exam]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextExam = btn.dataset.switchExam;
      if (!assertExamAccess(currentInstitute, nextExam)) {
        showToast('Unauthorized examination category.', 'error');
        return;
      }
      activeExamType = nextExam;
      renderExamSwitcher(enabledExams);
      document.querySelectorAll('.active-exam-label').forEach((el) => (el.textContent = activeExamType));
      await Promise.all([loadAssignedTests(), loadExamAnalytics(), loadExamHistory()]);
    });
  });

  document.querySelectorAll('.active-exam-label').forEach((el) => (el.textContent = activeExamType));
}

async function checkActiveAttemptRecovery() {
  const activeAttempt = await findActiveStudentAttempt(currentProfile.uid, currentInstitute.id);
  const banner = document.getElementById('active-attempt-banner');
  if (activeAttempt && assertExamAccess(currentInstitute, activeAttempt.examType)) {
    banner.classList.remove('hidden');
    document.getElementById('resume-attempt-link').href = `/exam/index.html?testId=${encodeURIComponent(activeAttempt.testId)}`;
  } else {
    banner.classList.add('hidden');
  }
}

async function loadAssignedTests() {
  const el = document.getElementById('student-tests-list');
  el.innerHTML = '<div class="skeleton-box"></div>';

  allTestsCache = await listTestsForInstitute(currentInstitute.id, activeExamType);
  const studentBatches = currentProfile.batchIds || [];

  const visibleTests = allTestsCache.filter((t) => {
    if (t.status !== 'published') return false;
    if (!assertExamAccess(currentInstitute, t.examType)) return false;
    if (!t.batchIds || t.batchIds.length === 0) return true;
    return t.batchIds.some((bid) => studentBatches.includes(bid));
  });

  if (visibleTests.length === 0) {
    el.innerHTML = `<div class="empty-state">No ${escapeHtml(activeExamType)} tests assigned to your batch right now.</div>`;
    return;
  }

  el.innerHTML = visibleTests
    .map(
      (t) => `
      <article class="glass-card">
        <div class="card-header-row">
          <span class="badge badge-cyan">${escapeHtml(t.examType)}</span>
          <span class="text-muted small-text">${t.durationMinutes} Mins</span>
        </div>
        <h3 class="mt-md">${escapeHtml(t.title)}</h3>
        <p class="text-muted small-text">${escapeHtml(t.subject)} • ${t.totalQuestions} Questions • ${t.totalMarks} Marks</p>
        <div class="mt-md">
          <a href="/exam/index.html?testId=${encodeURIComponent(t.id)}" class="btn btn-primary btn-block">
            Launch CBT Exam →
          </a>
        </div>
      </article>
    `
    )
    .join('');
}

async function loadExamAnalytics() {
  const analytics = await getStudentExamAnalytics(currentProfile.uid, activeExamType);
  const assignedCount = allTestsCache.length;

  document.getElementById('ana-available-count').textContent = `${assignedCount} Assigned`;

  if (!analytics || !analytics.testsAttempted) {
    document.getElementById('ana-tests-count').textContent = '0';
    document.getElementById('ana-avg-score').textContent = '0%';
    document.getElementById('ana-accuracy').textContent = '0%';
    document.getElementById('ana-top-weak').textContent = 'Attempt a test first';
    renderScoreTrendChart(document.getElementById('score-trend-chart'), []);
    document.getElementById('subject-breakdown-list').innerHTML =
      '<div class="empty-state">No subject telemetry available yet.</div>';
    document.getElementById('strong-topics-list').innerHTML = '<span class="text-muted small-text">No data yet</span>';
    document.getElementById('weak-topics-list').innerHTML = '<span class="text-muted small-text">No data yet</span>';
    return;
  }

  document.getElementById('ana-tests-count').textContent = analytics.testsAttempted;
  document.getElementById('ana-avg-score').textContent = `${Math.round(analytics.averagePercentage || 0)}%`;
  document.getElementById('ana-accuracy').textContent = `${Math.round(analytics.overallAccuracy || 0)}%`;

  renderScoreTrendChart(document.getElementById('score-trend-chart'), analytics.recentScores || []);

  // Subject breakdown bars
  const subStats = analytics.subjectStats || {};
  const subKeys = Object.keys(subStats);
  document.getElementById('subject-breakdown-list').innerHTML =
    subKeys.length === 0
      ? '<div class="empty-state">No subject breakdown recorded.</div>'
      : subKeys
          .map((sub) => {
            const s = subStats[sub];
            const acc = s.attempted > 0 ? Math.round((s.correct / s.attempted) * 100) : 0;
            return `
              <div class="bar-row-item">
                <div class="card-header-row small-text">
                  <strong>${escapeHtml(sub)}</strong>
                  <span class="text-cyan">${acc}% (${s.correct}/${s.attempted})</span>
                </div>
                <div class="bar-track"><div class="bar-fill" style="width:${acc}%"></div></div>
              </div>
            `;
          })
          .join('');

  // Accumulated Topic-level classification (meaningful sample: >= 2 attempts)
  const topicStats = analytics.topicStats || {};
  const strong = [];
  const weak = [];

  Object.entries(topicStats).forEach(([topic, st]) => {
    if (!st || st.attempted < 1) return;
    const acc = (st.correct / st.attempted) * 100;
    if (acc >= 75) strong.push({ topic, acc: Math.round(acc) });
    else if (acc < 60) weak.push({ topic, acc: Math.round(acc) });
  });

  weak.sort((a, b) => a.acc - b.acc);
  strong.sort((a, b) => b.acc - a.acc);

  document.getElementById('ana-top-weak').textContent = weak.length > 0 ? weak[0].topic : 'All topics on track';

  document.getElementById('strong-topics-list').innerHTML =
    strong.length > 0
      ? strong.map((t) => `<span class="badge badge-green">${escapeHtml(t.topic)} (${t.acc}%)</span>`).join('')
      : '<span class="text-muted small-text">Keep practicing to build strong topics (≥75% accuracy).</span>';

  document.getElementById('weak-topics-list').innerHTML =
    weak.length > 0
      ? weak.map((t) => `<span class="badge badge-danger">${escapeHtml(t.topic)} (${t.acc}%)</span>`).join('')
      : '<span class="text-muted small-text">No weak topics detected (<60% accuracy).</span>';
}

async function loadExamHistory() {
  const el = document.getElementById('student-history-list');
  el.innerHTML = '<div class="skeleton-box"></div>';

  resultsCache = await listStudentResults(currentProfile.uid, currentInstitute.id, activeExamType);
  if (resultsCache.length === 0) {
    el.innerHTML = `<div class="empty-state">No completed ${escapeHtml(activeExamType)} tests yet.</div>`;
    return;
  }

  el.innerHTML = resultsCache
    .map(
      (r) => `
      <div class="list-row-card">
        <div>
          <strong>${escapeHtml(r.testTitle)}</strong>
          <span class="badge badge-cyan">${escapeHtml(r.examType)}</span>
          <div class="text-muted small-text">${formatTimestamp(r.submittedAt)} • Accuracy: ${Math.round(r.accuracy || 0)}%</div>
        </div>
        <div class="checkbox-group-row">
          <strong class="text-cyan">${r.score} / ${r.maxMarks}</strong>
          <button type="button" class="btn btn-secondary btn-sm" data-view-res="${r.id}">Analyze</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-view-res]').forEach((btn) => {
    btn.addEventListener('click', () => openResultModal(btn.dataset.viewRes));
  });
}

function setupResultModal() {
  const modal = document.getElementById('result-detail-modal');
  document.getElementById('close-result-modal').addEventListener('click', () => {
    modal.classList.add('hidden');
  });
}

function openResultModal(resultId) {
  const res = resultsCache.find((r) => r.id === resultId);
  if (!res) return;

  document.getElementById('res-modal-title').textContent = res.testTitle || 'Result Analysis';
  const body = document.getElementById('res-modal-body');

  body.innerHTML = `
    <div class="kpi-grid">
      <div class="meta-pill"><span class="small-text text-muted">Score</span><strong class="text-cyan">${res.score} / ${res.maxMarks}</strong></div>
      <div class="meta-pill"><span class="small-text text-muted">Correct</span><strong class="text-green">${res.correctCount}</strong></div>
      <div class="meta-pill"><span class="small-text text-muted">Incorrect</span><strong class="text-danger">${res.incorrectCount}</strong></div>
      <div class="meta-pill"><span class="small-text text-muted">Unanswered</span><strong>${res.unansweredCount}</strong></div>
    </div>
    ${
      res.teacherFeedback
        ? `<div class="info-banner"><strong>Faculty Feedback:</strong> ${escapeHtml(res.teacherFeedback)}</div>`
        : ''
    }
    <div>
      <h4>Topic Breakdown</h4>
      <div class="stack-bars mt-md">
        ${Object.entries(res.topicBreakdown || {})
          .map(
            ([topic, st]) => `
            <div class="list-row-card">
              <span>${escapeHtml(topic)}</span>
              <span class="small-text">Correct: <b>${st.correct}</b> / ${st.total}</span>
            </div>
          `
          )
          .join('')}
      </div>
    </div>
  `;

  document.getElementById('result-detail-modal').classList.remove('hidden');
}
