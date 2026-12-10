const state = {
  matches: [],
  items: [],
  notifications: [],
  logs: [],
  stats: {},
  uploadedImageData: '',
  uploadedImageFeatures: null
};

const $ = (sel) => document.querySelector(sel);

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const toast = $('#toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add('hidden'), 3800);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function formatDate(iso) {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function pct(val) {
  return `${Math.round((val || 0) * 100)}%`;
}

async function extractClientImageFeatures(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const w = 64;
        const h = 64;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);

        const buckets = new Array(12).fill(0);
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        const pixelCount = data.length / 4;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          rSum += r;
          gSum += g;
          bSum += b;
          buckets[Math.floor((r / 256) * 4)] += 1;
          buckets[4 + Math.floor((g / 256) * 4)] += 1;
          buckets[8 + Math.floor((b / 256) * 4)] += 1;
        }

        const total = buckets.reduce((a, b) => a + b, 0) || 1;
        const histogram = buckets.map((v) => Number((v / total).toFixed(4)));
        const avgR = Math.round(rSum / pixelCount).toString(16).padStart(2, '0');
        const avgG = Math.round(gSum / pixelCount).toString(16).padStart(2, '0');
        const avgB = Math.round(bSum / pixelCount).toString(16).padStart(2, '0');

        resolve({
          dataUrl,
          features: {
            histogram,
            dominantHex: `#${avgR}${avgG}${avgB}`,
            aspectRatio: Number((img.width / (img.height || 1)).toFixed(2)),
            hasImage: true
          }
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function loadAll() {
  const [health, matches, items, notifications, logs] = await Promise.all([
    api('/api/health'),
    api(`/api/matches?status=${encodeURIComponent($('#matchStatusFilter').value)}`),
    api(`/api/items?type=${encodeURIComponent($('#itemTypeFilter').value)}&search=${encodeURIComponent($('#itemSearchInput').value)}`),
    api('/api/notifications'),
    api('/api/agent-logs')
  ]);

  state.stats = health.stats;
  state.matches = matches;
  state.items = items;
  state.notifications = notifications;
  state.logs = logs;

  $('#aiModeBadge').textContent = health.geminiEnabled
    ? 'Gemini 2.5 Flash + Local AI'
    : 'Local Multimodal AI';

  renderStats();
  renderMatches();
  renderItems();
  renderNotifications();
  renderLogs();
}

function renderStats() {
  const s = state.stats;
  $('#statTotalItems').textContent = s.totalItems ?? 0;
  $('#statLostFound').textContent = `${s.lostItems ?? 0} lost • ${s.foundItems ?? 0} found`;
  $('#statMatches').textContent = s.totalMatches ?? 0;
  $('#statVerified').textContent = s.verifiedMatches ?? 0;
  $('#statRecovered').textContent = s.recoveredItems ?? 0;

  const unread = s.unreadNotifications ?? 0;
  const pill = $('#notifCount');
  pill.textContent = unread;
  pill.classList.toggle('hidden', unread === 0);
}

function renderMatches() {
  const container = $('#matchesList');
  if (!state.matches.length) {
    container.innerHTML = `<div class="match-card"><p style="color:var(--muted)">No matches in this stage yet. Report a lost or found item or click "Run Autonomous Scan".</p></div>`;
    return;
  }

  container.innerHTML = state.matches
    .map((m) => {
      const lost = m.lost_item || {};
      const found = m.found_item || {};
      const canVerify = m.status === 'VERIFICATION_PENDING' || m.status === 'DETECTED';
      const isScheduled = m.status === 'RECOVERY_SCHEDULED';

      return `
        <article class="match-card" data-match-id="${escapeHtml(m.id)}">
          <div class="match-top">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span class="match-score-pill">${pct(m.overall_score)} Overall Match</span>
              <span class="badge badge-status ${escapeHtml(m.status)}">${escapeHtml(m.status.replace(/_/g, ' '))}</span>
              ${m.verification_score ? `<span class="badge">Verification: ${pct(m.verification_score)}</span>` : ''}
            </div>
            <span style="font-size:0.8rem;color:var(--muted)">ID: ${escapeHtml(m.id)}</span>
          </div>

          <div class="match-pair">
            <div class="item-mini">
              ${lost.image_data ? `<img class="item-thumb" src="${escapeHtml(lost.image_data)}" alt="Lost item" />` : ''}
              <div>
                <span class="badge badge-lost">LOST</span>
                <h4>${escapeHtml(lost.title)}</h4>
                <p>${escapeHtml(lost.description)}</p>
                <p><strong>Where:</strong> ${escapeHtml(lost.location_name)} • <strong>By:</strong> ${escapeHtml(lost.reporter_name)}</p>
              </div>
            </div>

            <div class="item-mini">
              ${found.image_data ? `<img class="item-thumb" src="${escapeHtml(found.image_data)}" alt="Found item" />` : ''}
              <div>
                <span class="badge badge-found">FOUND</span>
                <h4>${escapeHtml(found.title)}</h4>
                <p>${escapeHtml(found.description)}</p>
                <p><strong>Where:</strong> ${escapeHtml(found.location_name)} • <strong>By:</strong> ${escapeHtml(found.reporter_name)}</p>
              </div>
            </div>
          </div>

          <div class="score-bars">
            ${scoreBox('Image Similarity', m.image_score)}
            ${scoreBox('Text & Brand', m.text_score)}
            ${scoreBox('Location Proximity', m.location_score)}
            ${scoreBox('Time Alignment', m.time_score)}
          </div>

          ${
            isScheduled
              ? `<div class="handoff-box">
                  <div>
                    <strong>Safe Handoff Scheduled:</strong> ${escapeHtml(m.handoff_location)}<br/>
                    <span style="font-size:0.85rem;color:var(--muted)">Window: ${escapeHtml(m.handoff_time)}</span>
                  </div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <span style="font-size:0.8rem;color:var(--muted)">Recovery PIN:</span>
                    <span class="pin-code">${escapeHtml(m.handoff_code)}</span>
                    <button class="btn btn-accent complete-recovery-btn" data-id="${escapeHtml(m.id)}" data-pin="${escapeHtml(m.handoff_code)}" type="button">Complete Recovery</button>
                  </div>
                </div>`
              : ''
          }

          <div class="match-actions">
            <span style="font-size:0.85rem;color:var(--muted)">${escapeHtml(m.agent_notes)}</span>
            <div style="display:flex;gap:8px">
              ${
                canVerify
                  ? `<button class="btn btn-primary open-verify-btn" data-id="${escapeHtml(m.id)}" type="button">Verify Ownership</button>`
                  : ''
              }
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('.open-verify-btn').forEach((btn) => {
    btn.addEventListener('click', () => openVerificationModal(btn.dataset.id));
  });

  container.querySelectorAll('.complete-recovery-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pin = prompt('Enter the 6-digit Recovery PIN to confirm handoff:', btn.dataset.pin || '');
      if (!pin) return;
      try {
        await api(`/api/matches/${btn.dataset.id}/recover`, {
          method: 'POST',
          body: JSON.stringify({ handoff_code: pin })
        });
        showToast('Item recovery completed! Both parties notified.');
        await loadAll();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

function scoreBox(label, value) {
  const width = Math.round((value || 0) * 100);
  return `
    <div class="score-bar-box">
      <div class="score-bar-label"><span>${label}</span><strong>${width}%</strong></div>
      <div class="bar-track"><div class="bar-fill" style="width:${width}%"></div></div>
    </div>
  `;
}

function openVerificationModal(matchId) {
  const match = state.matches.find((m) => m.id === matchId);
  if (!match) return;

  const form = $('#verifyForm');
  const questions = match.verification_questions || [];
  form.innerHTML =
    questions
      .map(
        (q, i) => `
      <div class="verify-q">
        <label for="vq_${escapeHtml(q.id)}"><strong>Q${i + 1}:</strong> ${escapeHtml(q.question)}</label>
        <input id="vq_${escapeHtml(q.id)}" name="${escapeHtml(q.id)}" type="text" required placeholder="Type your answer..." value="${escapeHtml(q.answer || '')}" />
      </div>
    `
      )
      .join('') +
    `<div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
      <button type="submit" class="btn btn-primary">Submit to Verification Agent</button>
    </div>`;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const answers = {};
    for (const q of questions) {
      answers[q.id] = form.querySelector(`[name="${q.id}"]`).value;
    }
    try {
      const updated = await api(`/api/matches/${matchId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ answers })
      });
      $('#verifyModal').classList.add('hidden');
      if (updated.status === 'RECOVERY_SCHEDULED' || updated.status === 'VERIFIED') {
        showToast(`Verified (${pct(updated.verification_score)})! Recovery handoff scheduled.`);
      } else {
        showToast(`Verification failed (${pct(updated.verification_score)}).`);
      }
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  };

  $('#verifyModal').classList.remove('hidden');
}

function renderItems() {
  const grid = $('#itemsGrid');
  if (!state.items.length) {
    grid.innerHTML = `<p style="color:var(--muted)">No items match your filter.</p>`;
    return;
  }

  grid.innerHTML = state.items
    .map(
      (item) => `
      <article class="item-card">
        ${item.image_data ? `<img class="item-card-img" src="${escapeHtml(item.image_data)}" alt="${escapeHtml(item.title)}" />` : ''}
        <div class="item-card-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <span class="badge badge-${escapeHtml(item.type)}">${escapeHtml(item.type.toUpperCase())}</span>
            <span class="badge badge-status ${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
          </div>
          <h4 style="margin:2px 0">${escapeHtml(item.title)}</h4>
          <p style="margin:0;font-size:0.85rem;color:var(--muted)">${escapeHtml(item.description)}</p>
          <p style="margin:0;font-size:0.8rem;color:var(--muted)"><strong>Location:</strong> ${escapeHtml(item.location_name)}</p>
          <p style="margin:0;font-size:0.78rem;color:var(--muted)"><strong>Time:</strong> ${escapeHtml(formatDate(item.occurred_at))}</p>
          <div class="tags-row">
            ${(item.ai_tags || []).map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join('')}
          </div>
        </div>
      </article>
    `
    )
    .join('');
}

function renderNotifications() {
  const list = $('#notifList');
  if (!state.notifications.length) {
    list.innerHTML = `<p style="color:var(--muted)">No notifications yet.</p>`;
    return;
  }

  list.innerHTML = state.notifications
    .map(
      (n) => `
      <div class="notif-item ${n.is_read ? '' : 'unread'}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
          <strong style="font-size:0.88rem">${escapeHtml(n.title)}</strong>
          ${!n.is_read ? `<button class="btn btn-text mark-read-btn" data-id="${escapeHtml(n.id)}" type="button">Read</button>` : ''}
        </div>
        <p style="margin:0 0 6px;font-size:0.82rem;color:var(--muted)">${escapeHtml(n.message)}</p>
        <span style="font-size:0.74rem;color:var(--muted)">To: ${escapeHtml(n.recipient_name)} • ${escapeHtml(formatDate(n.created_at))}</span>
      </div>
    `
    )
    .join('');

  list.querySelectorAll('.mark-read-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/notifications/${btn.dataset.id}/read`, { method: 'POST' });
      await loadAll();
    });
  });
}

function renderLogs() {
  const list = $('#agentLogsList');
  if (!state.logs.length) {
    list.innerHTML = `<p style="color:var(--muted)">No agent activity recorded yet.</p>`;
    return;
  }

  list.innerHTML = state.logs
    .map(
      (l) => `
      <div class="log-row">
        <div>
          <span class="badge badge-ai" style="margin-right:8px">${escapeHtml(l.agent_name)}</span>
          <strong>${escapeHtml(l.action)}</strong>
          <div style="font-size:0.78rem;color:var(--muted);margin-top:4px">${escapeHtml(JSON.stringify(l.details))}</div>
        </div>
        <span style="font-size:0.78rem;color:var(--muted);white-space:nowrap">${escapeHtml(formatDate(l.created_at))}</span>
      </div>
    `
    )
    .join('');
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

function setupEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#scanBtn').addEventListener('click', async () => {
    try {
      const res = await api('/api/matches/scan', { method: 'POST' });
      showToast(`Autonomous scan complete: ${res.scannedItems} open items evaluated.`);
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('#notifBtn').addEventListener('click', () => $('#notifDrawer').classList.remove('hidden'));
  $('#closeDrawerBtn').addEventListener('click', () => $('#notifDrawer').classList.add('hidden'));
  $('#markAllReadBtn').addEventListener('click', async () => {
    await api('/api/notifications/read-all', { method: 'POST' });
    await loadAll();
  });

  $('#closeVerifyModal').addEventListener('click', () => $('#verifyModal').classList.add('hidden'));
  $('#matchStatusFilter').addEventListener('change', loadAll);
  $('#itemTypeFilter').addEventListener('change', loadAll);
  $('#itemSearchInput').addEventListener('input', loadAll);
  $('#refreshLogsBtn').addEventListener('click', loadAll);

  $('#locationPreset').addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    const [coords, name] = val.split('|');
    const [lat, lon] = coords.split(',');
    $('#itemLat').value = lat;
    $('#itemLon').value = lon;
    $('#itemLocation').value = name;
  });

  $('#itemImage').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const { dataUrl, features } = await extractClientImageFeatures(file);
    state.uploadedImageData = dataUrl;
    state.uploadedImageFeatures = features;
    const preview = $('#imagePreview');
    preview.innerHTML = `<img src="${dataUrl}" alt="Preview" /><div style="font-size:0.75rem;color:var(--muted)">Dominant color: ${features.dominantHex} • Aspect: ${features.aspectRatio}</div>`;
    preview.classList.remove('hidden');
  });

  // Default datetime-local value to now
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('#itemTime').value = nowLocal;

  $('#reportForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    payload.occurred_at = new Date(payload.occurred_at).toISOString();
    payload.image_data = state.uploadedImageData;
    payload.image_features = state.uploadedImageFeatures;

    try {
      const res = await api('/api/items', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      e.target.reset();
      $('#itemTime').value = nowLocal;
      state.uploadedImageData = '';
      state.uploadedImageFeatures = null;
      $('#imagePreview').classList.add('hidden');
      showToast(
        res.matches.length
          ? `Report submitted! AI found ${res.matches.length} potential match(es).`
          : 'Report submitted! Autonomous agents will notify you if a match appears.'
      );
      switchTab('matches');
      await loadAll();
    } catch (err) {
      showToast(err.message);
    }
  });
}

setupEvents();
loadAll();
