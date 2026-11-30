import { STRINGS_AR } from '/strings.ar.js';

const C = STRINGS_AR.control;
document.title = C.pageTitle;
document.getElementById('page-title').textContent = C.pageTitle;
document.getElementById('btn-open-game').textContent = C.openGameScreen;
document.getElementById('disconnect-alert').textContent = C.disconnectedAlert;
document.getElementById('resume-title').textContent = C.resumePromptTitle;
document.getElementById('resume-text').textContent = C.resumePromptText;
document.getElementById('btn-resume-saved').textContent = C.resumeButton;
document.getElementById('btn-reset-saved').textContent = C.resetButton;

document.getElementById('title-round').textContent = `${C.currentRoundTitle} — ${C.emergencyTitle}`;
document.getElementById('btn-start').textContent = C.startTournament;
document.getElementById('btn-pause').textContent = C.pause;
document.getElementById('btn-resume').textContent = C.resume;
document.getElementById('btn-replay').textContent = C.replayRound;
document.getElementById('btn-skip').textContent = C.skipToResults;
document.getElementById('btn-reset').textContent = C.resetTournament;

document.getElementById('title-manual').textContent = C.manualPointsTitle;
document.getElementById('lbl-manual-tribe').textContent = C.selectTribe;
document.getElementById('lbl-manual-delta').textContent = C.pointsDelta;
document.getElementById('lbl-manual-reason').textContent = C.adjustmentReason;
document.getElementById('btn-apply-manual').textContent = C.applyAdjustment;

document.getElementById('title-test').textContent = C.testModeTitle;
document.getElementById('btn-quick-fill').textContent = C.fillRoundRandomPoints;
document.getElementById('title-fake-comment').textContent = C.fakeCommentTitle;
document.getElementById('lbl-c-vid').textContent = C.viewerIdLabel;
document.getElementById('lbl-c-vname').textContent = C.viewerNameLabel;
document.getElementById('lbl-c-quick').textContent = C.pickTribeQuick;
document.getElementById('lbl-c-text').textContent = C.commentTextLabel;
document.getElementById('btn-send-comment').textContent = C.sendFakeComment;

document.getElementById('title-fake-gift').textContent = C.fakeGiftTitle;
document.getElementById('lbl-g-vid').textContent = C.viewerIdLabel;
document.getElementById('lbl-g-vname').textContent = C.viewerNameLabel;
document.getElementById('lbl-g-name').textContent = C.giftNameLabel;
document.getElementById('lbl-g-coins').textContent = C.giftCoinsLabel;
document.getElementById('lbl-g-repeat').textContent = C.giftRepeatLabel;
document.getElementById('lbl-g-streak').textContent = C.giftStreakModeLabel;
document.getElementById('preset-rose').textContent = C.giftPresetRose;
document.getElementById('preset-falcon').textContent = C.giftPresetFalcon;
document.getElementById('preset-crown').textContent = C.giftPresetCrown;
document.getElementById('btn-send-gift').textContent = C.sendFakeGift;

document.getElementById('title-log').textContent = C.eventLogTitle;

const connStatusEl = document.getElementById('conn-status');
const connStatusTextEl = document.getElementById('conn-status-text');
const disconnectAlertEl = document.getElementById('disconnect-alert');
const resumeBannerEl = document.getElementById('resume-banner');
const feedbackBarEl = document.getElementById('feedback-bar');

const statRoundEl = document.getElementById('stat-round');
const statTimerEl = document.getElementById('stat-timer');
const statRemainingEl = document.getElementById('stat-remaining');
const standingsBodyEl = document.getElementById('standings-body');

const btnStart = document.getElementById('btn-start');
const btnPause = document.getElementById('btn-pause');
const btnResume = document.getElementById('btn-resume');
const btnReplay = document.getElementById('btn-replay');
const btnSkip = document.getElementById('btn-skip');
const btnReset = document.getElementById('btn-reset');
const btnQuickFill = document.getElementById('btn-quick-fill');

const manualTribeSelect = document.getElementById('manual-tribe');
const quickTribeSelect = document.getElementById('c-quick-tribe');
const commentInput = document.getElementById('c-text');
const logFiltersEl = document.getElementById('log-filters');
const eventLogListEl = document.getElementById('event-log-list');

let currentSnapshot = null;
let activeLogFilter = 'all';
let ws = null;
let reqCounter = 0;

const LOG_KINDS = [
  { key: 'all', label: C.logAll },
  { key: 'gift', label: C.logGift },
  { key: 'matched_comment', label: C.logMatchedComment },
  { key: 'ignored_comment', label: C.logIgnoredComment },
  { key: 'manual_edit', label: C.logManualEdit },
  { key: 'system', label: C.logSystem },
];

function renderLogFilterTabs() {
  logFiltersEl.replaceChildren();
  for (const item of LOG_KINDS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = activeLogFilter === item.key ? 'filter-tab active' : 'filter-tab';
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      activeLogFilter = item.key;
      renderLogFilterTabs();
      if (currentSnapshot) renderEventLog(currentSnapshot.eventLog);
    });
    logFiltersEl.appendChild(btn);
  }
}
renderLogFilterTabs();

function formatTimer(totalSec) {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const m = String(Math.floor(safe / 60)).padStart(2, '0');
  const s = String(safe % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function showFeedback(ok, text) {
  feedbackBarEl.textContent = text;
  feedbackBarEl.className = ok ? 'feedback-bar ok' : 'feedback-bar err';
  clearTimeout(showFeedback._t);
  showFeedback._t = setTimeout(() => {
    feedbackBarEl.className = 'feedback-bar';
  }, 3500);
}

function sendCommand(type, payload = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showFeedback(false, C.disconnected);
    return;
  }
  reqCounter += 1;
  ws.send(JSON.stringify({ type, requestId: reqCounter, ...payload }));
}

function renderControlMeta(meta) {
  if (!meta) return;
  const isIncompatible = Boolean(meta.incompatibleSavedState);
  resumeBannerEl.classList.toggle('visible', Boolean(meta.pendingResumePrompt));
  document.getElementById('resume-title').textContent = isIncompatible
    ? C.incompatibleStateTitle
    : C.resumePromptTitle;
  document.getElementById('resume-text').textContent = isIncompatible
    ? C.incompatibleStateText
    : C.resumePromptText;
  document.getElementById('btn-resume-saved').style.display = isIncompatible ? 'none' : '';

  const cs = meta.connectionState || { status: 'disconnected' };
  connStatusEl.className = `conn-status ${cs.status}`;

  if (cs.status === 'connected') {
    connStatusTextEl.textContent = `${C.connected}${cs.broadcasterUsername ? ` (@${cs.broadcasterUsername})` : ''}`;
    disconnectAlertEl.textContent = C.disconnectedAlert;
    disconnectAlertEl.classList.remove('visible');
  } else if (cs.status === 'connecting') {
    connStatusTextEl.textContent = C.connecting;
    disconnectAlertEl.classList.remove('visible');
  } else if (cs.status === 'retrying') {
    connStatusTextEl.textContent = C.retrying;
    disconnectAlertEl.textContent = cs.lastError
      ? `${C.disconnectedAlert} (${cs.lastError})`
      : C.disconnectedAlert;
    disconnectAlertEl.classList.add('visible');
  } else {
    connStatusTextEl.textContent = cs.broadcasterUsername ? C.disconnected : C.notConfigured;
    disconnectAlertEl.textContent = cs.lastError
      ? `${cs.alert || C.disconnectedAlert} (${cs.lastError})`
      : (cs.alert || C.disconnectedAlert);
    disconnectAlertEl.classList.toggle('visible', Boolean(cs.alert));
  }
}

function populateTribeSelects(snapshot) {
  const prevManual = manualTribeSelect.value;
  manualTribeSelect.replaceChildren();
  for (const lane of snapshot.lanes || []) {
    const opt = document.createElement('option');
    opt.value = String(lane.tribeId);
    opt.textContent = `#${lane.number} ${lane.officialName} (${lane.points})`;
    manualTribeSelect.appendChild(opt);
  }
  if (prevManual && [...manualTribeSelect.options].some((o) => o.value === prevManual)) {
    manualTribeSelect.value = prevManual;
  }

  if (quickTribeSelect.options.length === 0 && snapshot.allTribes?.length) {
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '—';
    quickTribeSelect.appendChild(placeholder);
    for (const t of snapshot.allTribes) {
      const opt = document.createElement('option');
      opt.value = t.officialName;
      opt.textContent = `#${t.number} ${t.officialName}`;
      quickTribeSelect.appendChild(opt);
    }
  }
}

function renderStandings(lanes) {
  standingsBodyEl.replaceChildren();
  if (!lanes || lanes.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.textContent = C.noActiveRound;
    td.style.color = 'var(--text-muted)';
    tr.appendChild(td);
    standingsBodyEl.appendChild(tr);
    return;
  }

  for (const lane of lanes) {
    const tr = document.createElement('tr');
    const tdRank = document.createElement('td');
    tdRank.textContent = String(lane.rank);
    const tdNum = document.createElement('td');
    tdNum.textContent = `#${lane.number}`;
    const tdName = document.createElement('td');
    tdName.textContent = lane.officialName;
    const tdPts = document.createElement('td');
    tdPts.textContent = lane.points.toLocaleString('en-US');
    tr.append(tdRank, tdNum, tdName, tdPts);
    standingsBodyEl.appendChild(tr);
  }
}

function renderEventLog(logs) {
  eventLogListEl.replaceChildren();
  const filtered = (logs || []).filter((e) => activeLogFilter === 'all' || e.kind === activeLogFilter);
  const kindLabels = {
    gift: C.logGift,
    matched_comment: C.logMatchedComment,
    ignored_comment: C.logIgnoredComment,
    manual_edit: C.logManualEdit,
    system: C.logSystem,
  };

  for (const entry of filtered) {
    const row = document.createElement('div');
    row.className = 'log-item';

    const main = document.createElement('div');
    main.className = 'log-item-main';

    const kindSpan = document.createElement('span');
    kindSpan.className = `log-kind ${entry.kind}`;
    kindSpan.textContent = `[${kindLabels[entry.kind] || entry.kind}]`;

    const msgSpan = document.createElement('span');
    msgSpan.className = 'log-msg';
    msgSpan.textContent = entry.message;

    main.append(kindSpan, msgSpan);

    const timeSpan = document.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = new Date(entry.timestamp).toLocaleTimeString('en-GB', { hour12: false });

    row.append(main, timeSpan);
    eventLogListEl.appendChild(row);
  }
}

function renderSnapshot(snapshot) {
  currentSnapshot = snapshot;
  const phaseLabel = snapshot.roundNameAr || C.noActiveRound;
  statRoundEl.textContent = `${phaseLabel} (${snapshot.phase}${snapshot.isDoublePoints ? ' • x2' : ''})`;
  statTimerEl.textContent = formatTimer(snapshot.remainingSeconds);
  statRemainingEl.textContent = String(snapshot.remainingTribesCount ?? 20);

  const isIdle = snapshot.phase === 'idle';
  const isChampion = snapshot.phase === 'champion';
  const isActive = snapshot.phase === 'active';
  const canReplay = snapshot.phase === 'active' || snapshot.phase === 'results';

  btnStart.disabled = !isIdle && !isChampion;
  btnPause.disabled = isIdle || isChampion || snapshot.isPaused;
  btnResume.disabled = !snapshot.isPaused;
  btnReplay.disabled = !canReplay;
  btnSkip.disabled = !isActive;
  btnQuickFill.disabled = !isActive;

  populateTribeSelects(snapshot);
  renderStandings(snapshot.lanes);
  renderEventLog(snapshot.eventLog);
}

// Button & form bindings
btnStart.addEventListener('click', () => sendCommand('start'));
btnReset.addEventListener('click', () => sendCommand('reset'));
btnPause.addEventListener('click', () => sendCommand('pause'));
btnResume.addEventListener('click', () => sendCommand('resume'));
btnReplay.addEventListener('click', () => sendCommand('replayRound'));
btnSkip.addEventListener('click', () => sendCommand('skipToResults'));
btnQuickFill.addEventListener('click', () => sendCommand('testFillRoundPoints'));

document.getElementById('btn-resume-saved').addEventListener('click', () => {
  sendCommand('resolveResumePrompt', { action: 'continue' });
});
document.getElementById('btn-reset-saved').addEventListener('click', () => {
  sendCommand('resolveResumePrompt', { action: 'reset' });
});

quickTribeSelect.addEventListener('change', () => {
  if (quickTribeSelect.value) {
    commentInput.value = quickTribeSelect.value;
  }
});

document.getElementById('preset-rose').addEventListener('click', () => {
  document.getElementById('g-name').value = 'وردة';
  document.getElementById('g-coins').value = '1';
});
document.getElementById('preset-falcon').addEventListener('click', () => {
  document.getElementById('g-name').value = 'صقر';
  document.getElementById('g-coins').value = '50';
});
document.getElementById('preset-crown').addEventListener('click', () => {
  document.getElementById('g-name').value = 'تاج ذهبي';
  document.getElementById('g-coins').value = '150';
});

document.getElementById('form-manual-points').addEventListener('submit', (e) => {
  e.preventDefault();
  sendCommand('adjustPoints', {
    tribeId: Number(manualTribeSelect.value),
    delta: Number(document.getElementById('manual-delta').value),
    reason: document.getElementById('manual-reason').value,
  });
});

document.getElementById('form-fake-comment').addEventListener('submit', (e) => {
  e.preventDefault();
  sendCommand('testComment', {
    viewerId: document.getElementById('c-viewer-id').value,
    viewerName: document.getElementById('c-viewer-name').value,
    comment: commentInput.value,
  });
});

document.getElementById('form-fake-gift').addEventListener('submit', (e) => {
  e.preventDefault();
  sendCommand('testGift', {
    viewerId: document.getElementById('g-viewer-id').value,
    viewerName: document.getElementById('g-viewer-name').value,
    giftName: document.getElementById('g-name').value,
    diamondCount: Number(document.getElementById('g-coins').value),
    repeatCount: Number(document.getElementById('g-repeat').value),
    streakMode: document.getElementById('g-streak').checked,
  });
});

// WebSocket client for control role
let reconnectDelayMs = 1000;
function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${window.location.host}/ws?role=control`);

  ws.addEventListener('open', () => {
    reconnectDelayMs = 1000;
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.type === 'snapshot') {
      renderSnapshot(msg.data);
    } else if (msg.type === 'controlMeta') {
      renderControlMeta(msg.data);
    } else if (msg.type === 'commandResult') {
      if (msg.ok) {
        showFeedback(true, C.commandSuccess);
      } else {
        showFeedback(false, msg.error || 'Error');
      }
    }
  });

  ws.addEventListener('close', () => {
    setTimeout(connectWebSocket, reconnectDelayMs);
    reconnectDelayMs = Math.min(5000, reconnectDelayMs * 1.5);
  });
}

connectWebSocket();
