export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast-item ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 4200);
}

export function setButtonLoading(btn, isLoading, text) {
  if (!btn) return;
  btn.disabled = isLoading;
  if (text) btn.textContent = text;
}

export function applyInstituteBranding(institute) {
  if (!institute) return;

  const nameEl = document.getElementById('inst-brand-name');
  const badgeEl = document.getElementById('inst-logo-badge');

  if (nameEl) nameEl.textContent = institute.name || 'ASVIRO Institute';
  if (badgeEl) {
    if (institute.logoUrl) {
      badgeEl.innerHTML = `<img src="${escapeHtml(institute.logoUrl)}" alt="${escapeHtml(institute.name)} logo" />`;
    } else {
      badgeEl.textContent = (institute.name || 'I').charAt(0).toUpperCase();
    }
  }

  if (institute.accentColor) {
    document.documentElement.style.setProperty('--accent-cyan', institute.accentColor);
  }
}

export function renderEnabledExamBadges(enabledExams = []) {
  const container = document.getElementById('enabled-exams-badges');
  if (!container) return;
  container.innerHTML = enabledExams
    .map((ex) => `<span class="badge badge-cyan">${escapeHtml(ex)}</span>`)
    .join('');
}

export function initDashboardNavigation(onViewChange) {
  const navButtons = document.querySelectorAll('[data-view]');
  const gotoButtons = document.querySelectorAll('[data-goto-view]');
  const views = document.querySelectorAll('.dashboard-view');
  const heading = document.getElementById('page-heading');

  const titles = {
    overview: 'Overview',
    institutes: 'Institutes & Licenses',
    audit: 'Audit Logs & Health',
    settings: 'Platform Settings',
    batches: 'Batches & Cohorts',
    users: 'Teachers & Students',
    codes: 'Access Codes',
    branding: 'White-Label Branding',
    tests: 'Tests & Assessments',
    'create-test': 'Create Examination',
    results: 'Student Results',
    analytics: 'Performance Analytics',
    history: 'Test History & Review'
  };

  function activateView(viewName) {
    views.forEach((v) => v.classList.toggle('hidden', v.id !== `view-${viewName}`));
    navButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    if (heading && titles[viewName]) {
      heading.textContent = titles[viewName];
    }
    if (typeof onViewChange === 'function') {
      onViewChange(viewName);
    }
  }

  navButtons.forEach((btn) => {
    btn.addEventListener('click', () => activateView(btn.dataset.view));
  });

  gotoButtons.forEach((btn) => {
    btn.addEventListener('click', () => activateView(btn.dataset.gotoView));
  });

  return activateView;
}

export function renderScoreTrendChart(containerEl, recentScores = []) {
  if (!containerEl) return;
  if (!recentScores || recentScores.length === 0) {
    containerEl.innerHTML = '<div class="empty-state">Attempt at least one test to generate your score trend chart.</div>';
    return;
  }

  const points = recentScores.slice(-10);
  const width = 460;
  const height = 175;
  const padX = 32;
  const padY = 24;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const coords = points.map((item, idx) => {
    const x = points.length === 1 ? width / 2 : padX + (idx / (points.length - 1)) * plotW;
    const pct = Math.max(0, Math.min(100, Number(item.percentage) || 0));
    const y = padY + plotH - (pct / 100) * plotH;
    return { x, y, pct, label: item.title || `Test ${idx + 1}` };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

  const circles = coords
    .map(
      (c) => `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.5" fill="#06B6D4" stroke="#060B19" stroke-width="2" />
      <text x="${c.x.toFixed(1)}" y="${(c.y - 9).toFixed(1)}" text-anchor="middle" fill="#CBD5E1" font-size="10" font-weight="600">${Math.round(c.pct)}%</text>
    `
    )
    .join('');

  containerEl.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:auto;max-height:190px;" role="img" aria-label="Score trend line chart">
      <line x1="${padX}" y1="${padY}" x2="${width - padX}" y2="${padY}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 3" />
      <line x1="${padX}" y1="${padY + plotH / 2}" x2="${width - padX}" y2="${padY + plotH / 2}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 3" />
      <line x1="${padX}" y1="${padY + plotH}" x2="${width - padX}" y2="${padY + plotH}" stroke="rgba(148,163,184,0.28)" />
      <polyline fill="none" stroke="#2563EB" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${polylinePoints}" />
      ${circles}
    </svg>
  `;
}

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTimestamp(ts) {
  if (!ts) return 'Just now';
  const date = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return 'Recently';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}
