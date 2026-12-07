import { requireRole, logoutUser } from '/services/auth-service.js';
import {
  listAllInstitutes,
  updateInstituteDoc,
  listRecentAuditLogs,
  getPlatformSettings,
  savePlatformSettings
} from '/services/db-service.js';
import { workerPost } from '/services/worker-api.js';
import {
  showToast,
  setButtonLoading,
  initDashboardNavigation,
  escapeHtml,
  formatTimestamp
} from '/components/ui-components.js';

let institutesCache = [];

requireRole(['super_admin'], async ({ profile }) => {
  document.getElementById('admin-name-display').textContent = profile.name || 'Super Admin';
  document.getElementById('logout-btn').addEventListener('click', logoutUser);
  document.getElementById('mobile-logout-btn').addEventListener('click', logoutUser);

  initDashboardNavigation((view) => {
    if (view === 'audit') loadAuditLogs();
    if (view === 'settings') loadSettings();
  });

  await loadInstitutes();
  setupInstituteModal();
  setupFilters();
  setupSettingsForm();
});

async function loadInstitutes() {
  try {
    institutesCache = await listAllInstitutes();
    renderOverviewKPIs(institutesCache);
    renderInstitutesLists(institutesCache);
  } catch (err) {
    showToast('Failed to load institutes: ' + err.message, 'error');
  }
}

function renderOverviewKPIs(list) {
  const active = list.filter((i) => i.status === 'active');
  const totalStudents = list.reduce((sum, i) => sum + (Number(i.studentCount) || 0), 0);
  const totalCapacity = list.reduce((sum, i) => sum + (Number(i.maxStudents) || 0), 0);
  const totalTeachers = list.reduce((sum, i) => sum + (Number(i.teacherCount) || 0), 0);

  document.getElementById('kpi-institutes').textContent = list.length;
  document.getElementById('kpi-active-institutes').textContent = `${active.length} Active`;
  document.getElementById('kpi-students').textContent = totalStudents;
  document.getElementById('kpi-capacity').textContent = `${totalCapacity} Total Seat Capacity`;
  document.getElementById('kpi-teachers').textContent = totalTeachers;
}

function renderInstitutesLists(list) {
  const overviewEl = document.getElementById('overview-institutes-list');
  const manageEl = document.getElementById('institutes-management-list');

  if (list.length === 0) {
    const empty = '<div class="empty-state">No institutes onboarded yet. Click "+ New Institute" to create your first tenant.</div>';
    overviewEl.innerHTML = empty;
    manageEl.innerHTML = empty;
    return;
  }

  overviewEl.innerHTML = list
    .slice(0, 5)
    .map(
      (inst) => `
      <div class="list-row-card">
        <div>
          <strong>${escapeHtml(inst.name)}</strong>
          <span class="badge ${inst.status === 'active' ? 'badge-green' : 'badge-danger'}">${escapeHtml(inst.status)}</span>
          <div class="text-muted small-text">
            Code: ${escapeHtml(inst.code)} • Exams: ${(inst.enabledExams || []).join(', ') || 'None'}
          </div>
        </div>
        <div class="small-text">
          Students: <strong>${inst.studentCount || 0}/${inst.maxStudents || 100}</strong>
        </div>
      </div>
    `
    )
    .join('');

  manageEl.innerHTML = list
    .map(
      (inst) => `
      <article class="glass-card">
        <div class="card-header-row">
          <div>
            <h3>${escapeHtml(inst.name)}</h3>
            <span class="text-muted small-text">Owner: ${escapeHtml(inst.ownerEmail || 'N/A')}</span>
          </div>
          <span class="badge ${inst.status === 'active' ? 'badge-green' : 'badge-danger'}">${escapeHtml(inst.status)}</span>
        </div>

        <div class="badge-row mt-md">
          ${(inst.enabledExams || []).map((ex) => `<span class="badge badge-cyan">${escapeHtml(ex)}</span>`).join('')}
        </div>

        <div class="mt-md small-text text-secondary">
          <div>Students: <strong>${inst.studentCount || 0} / ${inst.maxStudents || 100}</strong></div>
          <div>Teachers: <strong>${inst.teacherCount || 0} / ${inst.maxTeachers || 15}</strong></div>
          <div>Plan: <strong>${escapeHtml(inst.plan || 'pilot_free')}</strong></div>
        </div>

        <div class="checkbox-group-row mt-md">
          <button type="button" class="btn btn-secondary btn-sm" data-edit-inst="${inst.id}">Edit Config</button>
          ${
            inst.status === 'active'
              ? `<button type="button" class="btn btn-danger btn-sm" data-status-inst="${inst.id}" data-next-status="suspended">Suspend</button>`
              : `<button type="button" class="btn btn-success btn-sm" data-status-inst="${inst.id}" data-next-status="active">Activate</button>`
          }
          <button type="button" class="btn btn-ghost btn-sm" data-status-inst="${inst.id}" data-next-status="archived">Archive</button>
        </div>
      </article>
    `
    )
    .join('');

  manageEl.querySelectorAll('[data-edit-inst]').forEach((btn) => {
    btn.addEventListener('click', () => openEditInstitute(btn.dataset.editInst));
  });

  manageEl.querySelectorAll('[data-status-inst]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.statusInst;
      const nextStatus = btn.dataset.nextStatus;
      try {
        await updateInstituteDoc(id, { status: nextStatus });
        showToast(`Institute status updated to ${nextStatus}.`, 'success');
        await loadInstitutes();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function setupFilters() {
  const searchInput = document.getElementById('institute-search');
  const statusSelect = document.getElementById('institute-status-filter');

  const applyFilter = () => {
    const term = searchInput.value.trim().toLowerCase();
    const status = statusSelect.value;
    const filtered = institutesCache.filter((i) => {
      const matchesStatus = status === 'all' || i.status === status;
      const matchesText =
        !term ||
        (i.name || '').toLowerCase().includes(term) ||
        (i.code || '').toLowerCase().includes(term) ||
        (i.ownerEmail || '').toLowerCase().includes(term);
      return matchesStatus && matchesText;
    });
    renderInstitutesLists(filtered);
  };

  searchInput.addEventListener('input', applyFilter);
  statusSelect.addEventListener('change', applyFilter);
}

function setupInstituteModal() {
  const modal = document.getElementById('institute-modal');
  const form = document.getElementById('institute-form');

  document.getElementById('open-create-institute-btn').addEventListener('click', () => {
    form.reset();
    document.getElementById('inst-id').value = '';
    document.getElementById('institute-modal-title').textContent = 'Create & Provision Institute';
    document.getElementById('owner-provision-fields').classList.remove('hidden');
    document.getElementById('owner-password-field').classList.remove('hidden');
    document.getElementById('inst-owner-name').required = true;
    document.getElementById('inst-owner-email').required = true;
    modal.classList.remove('hidden');
  });

  document.getElementById('close-institute-modal').addEventListener('click', () => {
    modal.classList.add('hidden');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('inst-id').value;
    const name = document.getElementById('inst-name').value.trim();
    const code = document.getElementById('inst-code').value.trim().toUpperCase();
    const maxStudents = Number(document.getElementById('inst-max-students').value) || 100;
    const maxTeachers = Number(document.getElementById('inst-max-teachers').value) || 15;
    const plan = document.getElementById('inst-plan').value;
    const logoUrl = document.getElementById('inst-logo').value.trim();
    const accentColor = document.getElementById('inst-accent').value;

    const enabledExams = Array.from(form.querySelectorAll('input[name="enabledExams"]:checked')).map(
      (cb) => cb.value
    );

    if (enabledExams.length === 0) {
      showToast('Select at least one examination category (CUET, NEET, or JEE).', 'warning');
      return;
    }

    const saveBtn = document.getElementById('save-institute-btn');
    setButtonLoading(saveBtn, true, editId ? 'Updating...' : 'Provisioning...');

    try {
      if (editId) {
        await updateInstituteDoc(editId, {
          name,
          code,
          enabledExams,
          maxStudents,
          maxTeachers,
          plan,
          logoUrl,
          accentColor
        });
        showToast('Institute configuration updated.', 'success');
      } else {
        const ownerName = document.getElementById('inst-owner-name').value.trim();
        const ownerEmail = document.getElementById('inst-owner-email').value.trim();
        const ownerPassword = document.getElementById('inst-owner-password').value;

        if (!ownerPassword || ownerPassword.length < 8) {
          throw new Error('Initial Owner password must be at least 8 characters.');
        }

        await workerPost('/api/create-institute', {
          name,
          code,
          ownerName,
          ownerEmail,
          ownerPassword,
          enabledExams,
          maxStudents,
          maxTeachers,
          plan,
          logoUrl,
          accentColor
        });
        showToast('Institute & Owner provisioned successfully!', 'success');
      }

      modal.classList.add('hidden');
      await loadInstitutes();
    } catch (err) {
      showToast(err.message || 'Operation failed.', 'error');
    } finally {
      setButtonLoading(saveBtn, false, 'Save & Provision Institute');
    }
  });
}

function openEditInstitute(instituteId) {
  const inst = institutesCache.find((i) => i.id === instituteId);
  if (!inst) return;

  const modal = document.getElementById('institute-modal');
  const form = document.getElementById('institute-form');
  form.reset();

  document.getElementById('inst-id').value = inst.id;
  document.getElementById('institute-modal-title').textContent = `Edit ${inst.name}`;
  document.getElementById('inst-name').value = inst.name || '';
  document.getElementById('inst-code').value = inst.code || '';
  document.getElementById('inst-max-students').value = inst.maxStudents || 100;
  document.getElementById('inst-max-teachers').value = inst.maxTeachers || 15;
  document.getElementById('inst-plan').value = inst.plan || 'pilot_free';
  document.getElementById('inst-logo').value = inst.logoUrl || '';
  document.getElementById('inst-accent').value = inst.accentColor || '#06B6D4';

  form.querySelectorAll('input[name="enabledExams"]').forEach((cb) => {
    cb.checked = (inst.enabledExams || []).includes(cb.value);
  });

  // Hide owner creation fields when editing existing institute
  document.getElementById('owner-provision-fields').classList.add('hidden');
  document.getElementById('owner-password-field').classList.add('hidden');
  document.getElementById('inst-owner-name').required = false;
  document.getElementById('inst-owner-email').required = false;

  modal.classList.remove('hidden');
}

async function loadAuditLogs() {
  const listEl = document.getElementById('audit-logs-list');
  listEl.innerHTML = '<div class="skeleton-box"></div>';
  try {
    const logs = await listRecentAuditLogs(30);
    if (logs.length === 0) {
      listEl.innerHTML = '<div class="empty-state">No audit logs recorded yet.</div>';
      return;
    }
    listEl.innerHTML = logs
      .map(
        (l) => `
        <div class="list-row-card">
          <div>
            <strong>${escapeHtml(l.action)}</strong>
            <div class="text-muted small-text">${escapeHtml(l.details || '')}</div>
          </div>
          <span class="text-muted small-text">${formatTimestamp(l.timestamp)}</span>
        </div>
      `
      )
      .join('');
  } catch (err) {
    listEl.innerHTML = `<div class="empty-state text-danger">${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById('refresh-audit-btn')?.addEventListener('click', loadAuditLogs);

async function loadSettings() {
  const settings = await getPlatformSettings();
  document.getElementById('setting-maintenance').checked = Boolean(settings.maintenanceMode);
  document.getElementById('setting-ai-enabled').checked = Boolean(settings.aiEnabled);
}

function setupSettingsForm() {
  document.getElementById('platform-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await savePlatformSettings({
        maintenanceMode: document.getElementById('setting-maintenance').checked,
        aiEnabled: document.getElementById('setting-ai-enabled').checked
      });
      showToast('Platform settings saved.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
