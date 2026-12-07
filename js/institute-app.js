import { requireRole, logoutUser, fetchInstitute } from '/services/auth-service.js';
import {
  listInstituteBatches,
  createBatchDoc,
  listInstituteMembers,
  assignUserToBatch,
  listInstituteAccessCodes,
  createAccessCodeDoc,
  toggleAccessCodeStatus,
  listTestsForInstitute,
  listResultsForInstitute,
  updateInstituteDoc
} from '/services/db-service.js';
import { workerPost } from '/services/worker-api.js';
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
let batchesCache = [];
let membersCache = [];

requireRole(['institute_owner'], async ({ profile, institute }) => {
  currentProfile = profile;
  currentInstitute = institute;

  document.getElementById('owner-name-display').textContent = profile.name || 'Owner';
  document.getElementById('logout-btn').addEventListener('click', logoutUser);
  document.getElementById('mobile-logout-btn').addEventListener('click', logoutUser);

  applyInstituteBranding(institute);
  renderEnabledExamBadges(institute.enabledExams || []);
  populateEnabledExamDropdowns(institute.enabledExams || []);
  populateBrandingForm(institute);

  initDashboardNavigation((view) => {
    if (view === 'codes') loadAccessCodes();
  });

  await refreshAllInstituteData();
  setupForms();
});

function populateEnabledExamDropdowns(enabledExams) {
  const batchExamSelect = document.getElementById('batch-exam-type');
  batchExamSelect.innerHTML = enabledExams
    .map((ex) => `<option value="${escapeHtml(ex)}">${escapeHtml(ex)}</option>`)
    .join('');
}

function populateBrandingForm(inst) {
  document.getElementById('brand-input-name').value = inst.name || '';
  document.getElementById('brand-input-logo').value = inst.logoUrl || '';
  document.getElementById('brand-input-accent').value = inst.accentColor || '#06B6D4';
}

async function refreshAllInstituteData() {
  const instId = currentInstitute.id;
  currentInstitute = await fetchInstitute(instId);

  const [batches, members, tests, results] = await Promise.all([
    listInstituteBatches(instId),
    listInstituteMembers(instId),
    listTestsForInstitute(instId),
    listResultsForInstitute(instId, 15)
  ]);

  batchesCache = batches;
  membersCache = members;

  const students = members.filter((m) => m.role === 'student');
  const teachers = members.filter((m) => m.role === 'teacher');

  document.getElementById('kpi-student-usage').textContent = `${students.length} / ${currentInstitute.maxStudents || 100}`;
  document.getElementById('kpi-student-remaining').textContent = `${Math.max(0, (currentInstitute.maxStudents || 100) - students.length)} seats available`;
  document.getElementById('kpi-teacher-usage').textContent = `${teachers.length} / ${currentInstitute.maxTeachers || 15}`;
  document.getElementById('kpi-batch-count').textContent = batches.length;
  document.getElementById('kpi-test-count').textContent = tests.length;

  renderRecentResults(results);
  renderBatches(batches);
  renderBatchSelectOptions(batches);
  renderMembersDirectory(members);
}

function renderRecentResults(results) {
  const el = document.getElementById('institute-recent-results');
  if (results.length === 0) {
    el.innerHTML = '<div class="empty-state">No student test submissions yet.</div>';
    return;
  }
  el.innerHTML = results
    .map(
      (r) => `
      <div class="list-row-card">
        <div>
          <strong>${escapeHtml(r.studentName || 'Student')}</strong>
          <span class="badge badge-cyan">${escapeHtml(r.examType)}</span>
          <div class="text-muted small-text">${escapeHtml(r.testTitle || 'Assessment')} • ${formatTimestamp(r.submittedAt)}</div>
        </div>
        <div>
          <strong class="text-cyan">${r.score} / ${r.maxMarks}</strong>
          <span class="text-muted small-text"> (${Math.round(r.accuracy || 0)}% Acc)</span>
        </div>
      </div>
    `
    )
    .join('');
}

function renderBatches(batches) {
  const el = document.getElementById('batches-list');
  if (batches.length === 0) {
    el.innerHTML = '<div class="empty-state">No batches created yet. Create your first batch above.</div>';
    return;
  }
  el.innerHTML = batches
    .map(
      (b) => `
      <article class="glass-card">
        <div class="card-header-row">
          <h3>${escapeHtml(b.name)}</h3>
          <span class="badge badge-cyan">${escapeHtml(b.examType)}</span>
        </div>
        <p class="text-muted small-text mt-md">Assigned Teachers: ${(b.teacherIds || []).length}</p>
      </article>
    `
    )
    .join('');
}

function renderBatchSelectOptions(batches) {
  const opts = batches
    .map((b) => `<option value="${b.id}">${escapeHtml(b.name)} (${escapeHtml(b.examType)})</option>`)
    .join('');

  document.getElementById('member-batch').innerHTML = `<option value="">Select Batch (Optional)</option>${opts}`;
  document.getElementById('code-batch').innerHTML = `<option value="">Default Batch (Optional)</option>${opts}`;
  document.getElementById('assign-batch-select').innerHTML = opts || '<option value="">Create a batch first</option>';
}

function renderMembersDirectory(members) {
  const filter = document.getElementById('directory-role-filter').value;
  const el = document.getElementById('institute-members-list');

  const filtered = members.filter((m) => m.role !== 'institute_owner' && (filter === 'all' || m.role === filter));
  if (filtered.length === 0) {
    el.innerHTML = '<div class="empty-state">No teachers or students found for this filter.</div>';
    return;
  }

  el.innerHTML = filtered
    .map((m) => {
      const batchNames = (m.batchIds || [])
        .map((bid) => batchesCache.find((b) => b.id === bid)?.name)
        .filter(Boolean)
        .join(', ');

      return `
        <div class="list-row-card">
          <div>
            <strong>${escapeHtml(m.name || 'Member')}</strong>
            <span class="badge ${m.role === 'teacher' ? 'badge-cyan' : ''}">${escapeHtml(m.role)}</span>
            <div class="text-muted small-text">${escapeHtml(m.email)} • Batches: ${escapeHtml(batchNames || 'Unassigned')}</div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-assign-uid="${m.uid}" data-assign-name="${escapeHtml(m.name)}" data-assign-role="${m.role}">
            Assign Batch
          </button>
        </div>
      `;
    })
    .join('');

  el.querySelectorAll('[data-assign-uid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('assign-user-uid').value = btn.dataset.assignUid;
      document.getElementById('assign-user-label').textContent = `${btn.dataset.assignName} (${btn.dataset.assignRole})`;
      document.getElementById('assign-batch-modal').dataset.targetRole = btn.dataset.assignRole;
      document.getElementById('assign-batch-modal').classList.remove('hidden');
    });
  });
}

async function loadAccessCodes() {
  const el = document.getElementById('access-codes-list');
  const codes = await listInstituteAccessCodes(currentInstitute.id);
  if (codes.length === 0) {
    el.innerHTML = '<div class="empty-state">No access codes generated yet.</div>';
    return;
  }

  el.innerHTML = codes
    .map(
      (c) => `
      <article class="glass-card">
        <div class="card-header-row">
          <strong class="text-cyan">${escapeHtml(c.code)}</strong>
          <span class="badge ${c.active ? 'badge-green' : 'badge-danger'}">${c.active ? 'Active' : 'Disabled'}</span>
        </div>
        <div class="small-text text-secondary mt-md">
          <div>Role: <strong>${escapeHtml(c.role)}</strong></div>
          <div>Redemptions: <strong>${c.usedCount || 0} / ${c.maxUses}</strong></div>
        </div>
        <div class="checkbox-group-row mt-md">
          <button type="button" class="btn btn-secondary btn-sm" data-copy-code="${escapeHtml(c.code)}">Copy Invite Link</button>
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-code="${c.id}" data-next-active="${!c.active}">
            ${c.active ? 'Disable' : 'Enable'}
          </button>
        </div>
      </article>
    `
    )
    .join('');

  el.querySelectorAll('[data-copy-code]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const link = `${window.location.origin}/login.html?code=${encodeURIComponent(btn.dataset.copyCode)}`;
      await navigator.clipboard?.writeText(link);
      showToast('Invite link copied to clipboard!', 'success');
    });
  });

  el.querySelectorAll('[data-toggle-code]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await toggleAccessCodeStatus(btn.dataset.toggleCode, btn.dataset.nextActive === 'true');
      showToast('Access code status updated.', 'success');
      await loadAccessCodes();
    });
  });
}

function setupForms() {
  document.getElementById('directory-role-filter').addEventListener('change', () => {
    renderMembersDirectory(membersCache);
  });

  // Create Batch
  document.getElementById('create-batch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('batch-name').value.trim();
    const examType = document.getElementById('batch-exam-type').value;
    if (!name || !examType) return;

    try {
      await createBatchDoc(currentInstitute.id, { name, examType });
      e.target.reset();
      showToast('Batch created successfully.', 'success');
      await refreshAllInstituteData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Direct Member Provisioning via Worker
  document.getElementById('provision-member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('member-name').value.trim();
    const email = document.getElementById('member-email').value.trim();
    const password = document.getElementById('member-password').value;
    const role = document.getElementById('member-role').value;
    const batchId = document.getElementById('member-batch').value;

    const btn = document.getElementById('provision-member-btn');
    setButtonLoading(btn, true, 'Creating Account...');

    try {
      await workerPost('/api/provision-member', {
        name,
        email,
        password,
        role,
        batchId
      });
      e.target.reset();
      showToast(`${role === 'teacher' ? 'Teacher' : 'Student'} account created!`, 'success');
      await refreshAllInstituteData();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setButtonLoading(btn, false, 'Add Member');
    }
  });

  // Generate Access Code
  document.getElementById('create-code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const role = document.getElementById('code-role').value;
    const batchId = document.getElementById('code-batch').value;
    const maxUses = Number(document.getElementById('code-max-uses').value) || 50;

    try {
      const created = await createAccessCodeDoc(currentInstitute.id, currentProfile.uid, {
        role,
        batchId,
        maxUses
      });
      showToast(`Code ${created.code} generated!`, 'success');
      await loadAccessCodes();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Update Branding
  document.getElementById('branding-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('brand-input-name').value.trim();
    const logoUrl = document.getElementById('brand-input-logo').value.trim();
    const accentColor = document.getElementById('brand-input-accent').value;

    try {
      await updateInstituteDoc(currentInstitute.id, { name, logoUrl, accentColor });
      currentInstitute = { ...currentInstitute, name, logoUrl, accentColor };
      applyInstituteBranding(currentInstitute);
      showToast('Institute branding updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Batch Assignment Modal
  const assignModal = document.getElementById('assign-batch-modal');
  document.getElementById('close-assign-modal').addEventListener('click', () => {
    assignModal.classList.add('hidden');
  });

  document.getElementById('assign-batch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const uid = document.getElementById('assign-user-uid').value;
    const batchId = document.getElementById('assign-batch-select').value;
    const role = assignModal.dataset.targetRole;
    if (!uid || !batchId) return;

    try {
      await assignUserToBatch(uid, batchId, role);
      assignModal.classList.add('hidden');
      showToast('User assigned to batch.', 'success');
      await refreshAllInstituteData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
