import { STRINGS_AR } from '/strings.ar.js';

const params = new URLSearchParams(window.location.search);
if (params.get('transparent') === '1') {
  document.body.classList.add('is-transparent');
}

const stageCanvas = document.getElementById('stage-canvas');
const bgImageLayer = document.getElementById('bg-image-layer');
const roundNameEl = document.getElementById('round-name');
const leaderNameEl = document.getElementById('leader-name');
const remainingCountEl = document.getElementById('remaining-count');
const roundTimerEl = document.getElementById('round-timer');
const x2BannerEl = document.getElementById('x2-banner');
const barsContainer = document.getElementById('bars-container');
const hintToastEl = document.getElementById('hint-toast');
const pausedBadgeEl = document.getElementById('paused-badge');
const phaseOverlayEl = document.getElementById('phase-overlay');
const ctaBottomEl = document.getElementById('cta-bottom');
const supportersHeaderEl = document.getElementById('supporters-header');
const supportersFeedEl = document.getElementById('supporters-feed');
const fxCanvas = document.getElementById('fx-canvas');
const fxCtx = fxCanvas.getContext('2d');

// Initialize static Arabic labels from centralized strings
document.title = STRINGS_AR.appTitle;
document.getElementById('label-leader').textContent = STRINGS_AR.game.leaderBadge;
document.getElementById('label-remaining').textContent = STRINGS_AR.game.remainingTribes;
x2BannerEl.textContent = STRINGS_AR.game.doublePointsBanner;
ctaBottomEl.textContent = STRINGS_AR.game.ctaBottom;
supportersHeaderEl.textContent = STRINGS_AR.game.latestSupportersTitle;
pausedBadgeEl.textContent = STRINGS_AR.game.pausedOverlay;

// Scale 1080x1920 virtual canvas to fit browser/OBS viewport cleanly
function fitStage() {
  const scale = Math.min(window.innerWidth / 1080, window.innerHeight / 1920);
  stageCanvas.style.transform = `scale(${scale})`;
}
window.addEventListener('resize', fitStage);
fitStage();

// Asset availability map (fetched once so unused or missing files never load)
let availableAssets = { images: {}, sounds: {}, fonts: [] };
const audioCache = new Map();

async function loadAssetAvailability() {
  try {
    const res = await fetch('/assets/available.json');
    if (res.ok) {
      availableAssets = await res.json();
      await applyLocalFonts();
      applyStaticImageAssets();
    }
  } catch {
    // Fall back gracefully to CSS/SVG placeholders
  }
}

async function applyLocalFonts() {
  const fonts = availableAssets.fonts || [];
  if (fonts.length === 0) return;
  try {
    const face = new FontFace('TribesCustomFont', `url("${fonts[0]}")`);
    const loaded = await face.load();
    document.fonts.add(loaded);
    document.documentElement.style.setProperty('--font-display', '"TribesCustomFont", "Tahoma", "Arial", sans-serif');
    document.documentElement.style.setProperty('--font-body', '"TribesCustomFont", "Tahoma", "Arial", sans-serif');
  } catch {
    // Keep Arabic fallback font stack if font fails to load
  }
}

function applyStaticImageAssets() {
  if (availableAssets.images?.bgMain) {
    bgImageLayer.style.backgroundImage = 'url("/assets/bg-main.png")';
    bgImageLayer.classList.add('has-asset');
  }
  if (availableAssets.images?.ornaments) {
    const ornamentsEl = document.getElementById('ornaments-layer');
    if (ornamentsEl) {
      const img = document.createElement('img');
      img.className = 'ornaments-asset-img';
      img.src = '/assets/ornaments.png';
      img.alt = '';
      ornamentsEl.replaceChildren(img);
    }
  }
}

function playSound(soundKey) {
  const path = availableAssets.sounds?.[soundKey];
  if (!path) return;
  try {
    let audio = audioCache.get(soundKey);
    if (!audio) {
      audio = new Audio(path);
      audioCache.set(soundKey, audio);
    }
    audio.currentTime = 0;
    const promise = audio.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch(() => {});
    }
  } catch {
    // Ignore autoplay/missing audio restrictions
  }
}

// Code-drawn particle FX (sparkles & stars for gifts, extra golden bursts for large gifts)
const particles = [];
let fxRafId = null;

function spawnParticles(x, y, isLarge) {
  const count = isLarge ? 48 : 14;
  const colors = isLarge
    ? ['#ffe27a', '#ffd700', '#ffffff', '#ff9f1c', '#f59e0b']
    : ['#ffe27a', '#f0c954', '#ffffff'];

  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const speed = (isLarge ? 3.8 : 1.8) + Math.random() * (isLarge ? 7.5 : 3.4);
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (isLarge ? 2.6 : 1.2),
      size: (isLarge ? 5.5 : 3) + Math.random() * (isLarge ? 7.5 : 4),
      alpha: 1,
      decay: 0.017 + Math.random() * 0.018,
      color: colors[i % colors.length],
      isStar: isLarge ? Math.random() > 0.2 : Math.random() > 0.45,
      rot: Math.random() * Math.PI,
      vRot: (Math.random() - 0.5) * 0.16,
    });
  }

  if (!fxRafId) {
    fxRafId = requestAnimationFrame(tickParticles);
  }
}

function drawStar(ctx, x, y, r, rot) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const rad = i % 2 === 0 ? r : r * 0.4;
    const a = (i * Math.PI) / 4;
    if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function tickParticles() {
  fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);

  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.12;
    p.rot += p.vRot;
    p.alpha -= p.decay;

    if (p.alpha <= 0) {
      particles.splice(i, 1);
      continue;
    }

    fxCtx.globalAlpha = Math.max(0, p.alpha);
    fxCtx.fillStyle = p.color;
    if (p.isStar) {
      drawStar(fxCtx, p.x, p.y, p.size, p.rot);
    } else {
      fxCtx.beginPath();
      fxCtx.arc(p.x, p.y, p.size * 0.6, 0, Math.PI * 2);
      fxCtx.fill();
    }
  }

  fxCtx.globalAlpha = 1;
  if (particles.length > 0) {
    fxRafId = requestAnimationFrame(tickParticles);
  } else {
    fxRafId = null;
  }
}

function formatTimer(totalSec) {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

const SUPPORTER_NAME_MAX_LEN = 18;
function formatSupporterName(rawName, fallback = 'داعم') {
  const cleaned = String(rawName ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  if (base.length <= SUPPORTER_NAME_MAX_LEN) return base;
  return `${base.slice(0, SUPPORTER_NAME_MAX_LEN - 1)}…`;
}

function createAvatarEl(viewer, className) {
  const url = viewer?.profilePictureUrl;
  const displayName = formatSupporterName(viewer?.displayName, 'م');
  const fallbackLetter = displayName.charAt(0) || 'م';

  if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
    const img = document.createElement('img');
    img.className = className;
    img.src = url;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      const span = document.createElement('div');
      span.className = className;
      span.textContent = fallbackLetter;
      img.replaceWith(span);
    });
    return img;
  }

  const div = document.createElement('div');
  div.className = className;
  div.textContent = fallbackLetter;
  return div;
}

function createRedFlagEl(tribeName, extraClass = '') {
  const flagEl = document.createElement('div');
  flagEl.className = extraClass ? `tribe-flag ${extraClass}` : 'tribe-flag';
  if (availableAssets.images?.flagRed) {
    flagEl.classList.add('has-asset');
    const bg = document.createElement('div');
    bg.className = 'tribe-flag-bg';
    bg.style.backgroundImage = 'url("/assets/flag-red.png")';
    flagEl.appendChild(bg);
  }
  const flagText = document.createElement('span');
  flagText.className = 'tribe-flag-text';
  flagText.textContent = tribeName || '';
  flagEl.appendChild(flagText);
  return flagEl;
}

// Persistent wide horizontal bar registry keyed by tribeId
const barStateMap = new Map();
let activeBarsSignature = '';
let activeOrderSignature = '';
let activeBarCount = 5;

const POINTS_TWEEN_DURATION_MS = 380;
let pointsTweenRafId = null;

function tickPointsTween(now) {
  let anyActive = false;
  for (const els of barStateMap.values()) {
    if (!els.isTweening) continue;
    const elapsed = now - els.tweenStartTime;
    const t = Math.min(1, elapsed / POINTS_TWEEN_DURATION_MS);
    const eased = 1 - Math.pow(1 - t, 3);
    els.displayPoints = els.tweenStartPts + (els.targetPoints - els.tweenStartPts) * eased;
    els.ptsValueEl.textContent = Math.round(els.displayPoints).toLocaleString('en-US');
    if (t >= 1) {
      els.displayPoints = els.targetPoints;
      els.isTweening = false;
      els.ptsValueEl.textContent = els.targetPoints.toLocaleString('en-US');
    } else {
      anyActive = true;
    }
  }
  pointsTweenRafId = anyActive ? requestAnimationFrame(tickPointsTween) : null;
}

function schedulePointsTween(els, nextPoints) {
  const target = Math.max(0, Math.round(Number(nextPoints) || 0));
  if (els.targetPoints === target && !els.isTweening) {
    return;
  }
  els.tweenStartPts = els.displayPoints;
  els.targetPoints = target;
  els.tweenStartTime = performance.now();
  els.isTweening = true;
  if (!pointsTweenRafId) {
    pointsTweenRafId = requestAnimationFrame(tickPointsTween);
  }
}

function buildBarElement(laneData) {
  const bar = document.createElement('div');
  bar.className = 'tribe-bar';

  const rightGroup = document.createElement('div');
  rightGroup.className = 'bar-right-group';

  const rankCircle = document.createElement('div');
  rankCircle.className = 'rank-circle';
  rankCircle.textContent = String(laneData.rank);

  const flagWrap = document.createElement('div');
  flagWrap.className = 'tribe-flag-wrap';
  const flagEl = createRedFlagEl(laneData.officialName);
  flagWrap.appendChild(flagEl);

  rightGroup.append(rankCircle, flagWrap);

  const leftGroup = document.createElement('div');
  leftGroup.className = 'bar-left-group';

  const ptsValueEl = document.createElement('div');
  ptsValueEl.className = 'bar-points';
  ptsValueEl.textContent = (Number(laneData.points) || 0).toLocaleString('en-US');

  const ptsUnitEl = document.createElement('div');
  ptsUnitEl.className = 'bar-points-unit';
  ptsUnitEl.textContent = STRINGS_AR.currencyUnit;

  leftGroup.append(ptsValueEl, ptsUnitEl);

  const fxLayer = document.createElement('div');
  fxLayer.className = 'bar-fx-layer';

  const popupsEl = document.createElement('div');
  popupsEl.className = 'bar-popups';
  fxLayer.appendChild(popupsEl);

  bar.append(rightGroup, leftGroup, fxLayer);

  const initPts = Math.max(0, Math.round(Number(laneData.points) || 0));
  return {
    tribeId: laneData.tribeId,
    bar,
    rankCircle,
    flagWrap,
    ptsValueEl,
    fxLayer,
    popupsEl,
    displayPoints: initPts,
    targetPoints: initPts,
    tweenStartPts: initPts,
    tweenStartTime: 0,
    isTweening: false,
    rankIndex: 0,
    rank: laneData.rank,
    popToggle: false,
    popTimer: null,
    largeGlowTimer: null,
    effectQueue: [],
    activeEffects: 0,
    disposed: false,
  };
}

function clearBarRegistry() {
  for (const els of barStateMap.values()) {
    els.disposed = true;
    clearTimeout(els.popTimer);
    clearTimeout(els.largeGlowTimer);
  }
  barStateMap.clear();
  barsContainer.replaceChildren();
}

function renderBars(lanes) {
  const count = lanes.length;
  activeBarCount = Math.max(1, count);

  const gap = count <= 2 ? 28 : count <= 4 ? 22 : 16;
  barsContainer.style.setProperty('--bar-gap', `${gap}px`);
  barsContainer.classList.toggle('count-4', count === 4);
  barsContainer.classList.toggle('count-2', count <= 2);

  const setSig = lanes
    .map((l) => l.tribeId)
    .sort((a, b) => a - b)
    .join(',');

  if (setSig !== activeBarsSignature) {
    activeBarsSignature = setSig;
    activeOrderSignature = lanes.map((l) => l.tribeId).join(',');
    clearBarRegistry();
    for (const lane of lanes) {
      const els = buildBarElement(lane);
      barStateMap.set(lane.tribeId, els);
      barsContainer.appendChild(els.bar);
    }
  }

  // FLIP reordering only when rank ordering actually changes (first place on top)
  const orderSig = lanes.map((l) => l.tribeId).join(',');
  if (orderSig !== activeOrderSignature) {
    activeOrderSignature = orderSig;

    const prevTops = new Map();
    for (const lane of lanes) {
      const els = barStateMap.get(lane.tribeId);
      if (els) prevTops.set(lane.tribeId, els.bar.offsetTop);
    }

    for (const lane of lanes) {
      const els = barStateMap.get(lane.tribeId);
      if (els) barsContainer.appendChild(els.bar);
    }

    const deltas = [];
    for (const lane of lanes) {
      const els = barStateMap.get(lane.tribeId);
      if (!els) continue;
      const newTop = els.bar.offsetTop;
      const prevTop = prevTops.get(lane.tribeId);
      const dy = typeof prevTop === 'number' ? prevTop - newTop : 0;
      if (dy !== 0) {
        els.bar.style.transition = 'none';
        els.bar.style.transform = `translate3d(0, ${dy}px, 0)`;
        deltas.push(els.bar);
      }
    }

    if (deltas.length > 0) {
      void barsContainer.offsetHeight;
      requestAnimationFrame(() => {
        for (const barEl of deltas) {
          barEl.style.transition = '';
          barEl.style.transform = 'translate3d(0, 0, 0)';
        }
      });
    }
  }

  for (let i = 0; i < lanes.length; i += 1) {
    const lane = lanes[i];
    const els = barStateMap.get(lane.tribeId);
    if (!els) continue;
    els.rankIndex = i;
    els.rank = lane.rank;
    els.rankCircle.textContent = String(lane.rank);
    els.bar.classList.toggle('is-leader', lane.rank === 1);
    schedulePointsTween(els, lane.points);
  }
}

// Per-bar gift effect queue & concurrency limit (smooth performance with 5 bars)
const MAX_CONCURRENT_EFFECTS_PER_BAR = 2;
const MAX_QUEUE_PER_BAR = 12;
const EFFECT_SLOT_RELEASE_MS = 780;

function getBarVirtualCenterY(els) {
  const stageTop = 230;
  const stageHeight = 1360;
  const slotH = stageHeight / Math.max(1, activeBarCount);
  return stageTop + (els.rankIndex + 0.5) * slotH;
}

function playSingleGiftEffect(els, gift) {
  // 1. Flag pop/shake (alternating keyframes to avoid synchronous reflow)
  els.popToggle = !els.popToggle;
  els.flagWrap.classList.remove('is-gift-pop-a', 'is-gift-pop-b');
  els.flagWrap.classList.add(els.popToggle ? 'is-gift-pop-a' : 'is-gift-pop-b');
  clearTimeout(els.popTimer);
  els.popTimer = setTimeout(() => {
    if (!els.disposed) {
      els.flagWrap.classList.remove('is-gift-pop-a', 'is-gift-pop-b');
    }
  }, 540);

  // 2. Floating +N points rising up from the bar
  const ptsEl = document.createElement('div');
  ptsEl.className = gift.isLarge ? 'bar-floating-pts large' : 'bar-floating-pts';
  ptsEl.textContent = `+${(Number(gift.points) || 0).toLocaleString('en-US')}`;
  els.fxLayer.appendChild(ptsEl);
  setTimeout(() => ptsEl.remove(), 1300);

  // 3. Supporter popup inside the bar (profile picture + escaped length-capped name)
  const popup = document.createElement('div');
  popup.className = gift.isLarge ? 'bar-supporter-popup large' : 'bar-supporter-popup';
  const avatar = createAvatarEl(gift.viewer, 'bar-popup-avatar');
  const nameSpan = document.createElement('span');
  nameSpan.className = 'bar-popup-name';
  nameSpan.textContent = formatSupporterName(gift.viewer?.displayName);
  popup.append(avatar, nameSpan);

  while (els.popupsEl.childElementCount >= MAX_CONCURRENT_EFFECTS_PER_BAR) {
    els.popupsEl.firstElementChild.remove();
  }
  els.popupsEl.appendChild(popup);
  setTimeout(() => popup.remove(), 1500);

  // 4. Large-gift golden code-drawn celebration effect (sparkles & stars on canvas)
  const virtualY = getBarVirtualCenterY(els);
  if (gift.isLarge) {
    els.bar.classList.add('is-large-gift');
    clearTimeout(els.largeGlowTimer);
    els.largeGlowTimer = setTimeout(() => {
      if (!els.disposed) {
        els.bar.classList.remove('is-large-gift');
      }
    }, 950);
    spawnParticles(640, virtualY, true);
    spawnParticles(240, virtualY, true);
  } else {
    spawnParticles(640, virtualY, false);
  }
}

function pumpBarEffectQueue(els) {
  if (els.disposed) return;
  while (els.activeEffects < MAX_CONCURRENT_EFFECTS_PER_BAR && els.effectQueue.length > 0) {
    const nextGift = els.effectQueue.shift();
    els.activeEffects += 1;
    playSingleGiftEffect(els, nextGift);
    setTimeout(() => {
      if (els.disposed) return;
      els.activeEffects = Math.max(0, els.activeEffects - 1);
      pumpBarEffectQueue(els);
    }, EFFECT_SLOT_RELEASE_MS);
  }
}

function enqueueGiftEffect(gift) {
  const els = barStateMap.get(gift?.tribeId);
  if (!els) return;

  if (els.effectQueue.length >= MAX_QUEUE_PER_BAR && !gift.isLarge) {
    const tail = els.effectQueue[els.effectQueue.length - 1];
    tail.points = (Number(tail.points) || 0) + (Number(gift.points) || 0);
    if (gift.viewer?.displayName) {
      tail.viewer = gift.viewer;
    }
  } else {
    els.effectQueue.push({
      tribeId: gift.tribeId,
      points: Number(gift.points) || 0,
      isLarge: Boolean(gift.isLarge),
      viewer: gift.viewer || {},
    });
  }

  pumpBarEffectQueue(els);
}

function renderSupportersFeed(supporters) {
  supportersFeedEl.replaceChildren();
  const items = (supporters || []).slice(0, 3);
  for (const s of items) {
    const row = document.createElement('div');
    row.className = 'supporter-item';

    const text = document.createElement('span');
    const safeViewer = formatSupporterName(s.viewer?.displayName);
    text.textContent = `${safeViewer} ${STRINGS_AR.game.supporterAction} ${s.giftName} ${STRINGS_AR.game.supporterToTribe} ${s.tribeName}`;

    const pts = document.createElement('span');
    pts.className = 'supporter-pts';
    pts.textContent = `+${s.points}`;

    row.append(text, pts);
    supportersFeedEl.appendChild(row);
  }
}

let lastOverlayKey = '';
let overlayRefs = {};

function renderOverlay(snapshot) {
  const { phase } = snapshot;

  if (phase === 'active') {
    if (lastOverlayKey !== 'active') {
      lastOverlayKey = 'active';
      overlayRefs = {};
      phaseOverlayEl.classList.remove('visible');
      phaseOverlayEl.replaceChildren();
    }
    return;
  }

  phaseOverlayEl.classList.add('visible');

  if (phase === 'idle') {
    if (lastOverlayKey === 'idle') return;
    lastOverlayKey = 'idle';
    overlayRefs = {};
    phaseOverlayEl.replaceChildren();

    const title = document.createElement('div');
    title.className = 'overlay-title';
    title.textContent = STRINGS_AR.appTitle;

    const sub = document.createElement('div');
    sub.className = 'overlay-subtitle';
    sub.textContent = STRINGS_AR.game.waitingToStart;

    phaseOverlayEl.append(title, sub);
    return;
  }

  if (phase === 'draw') {
    const groups = snapshot.drawAssignments || [];
    const totalTribes = groups.reduce((acc, g) => acc + g.tribes.length, 0);
    const totalDuration = Math.max(1, snapshot.totalSeconds || 15);
    const elapsed = Math.max(0, totalDuration - snapshot.remainingSeconds);
    const revealedCount = Math.min(totalTribes, Math.floor(((elapsed + 1) / totalDuration) * totalTribes) + 2);

    const drawKey = `draw:${groups.map((g) => g.tribes.map((t) => t.tribeId).join(',')).join('|')}`;
    if (lastOverlayKey !== drawKey) {
      lastOverlayKey = drawKey;
      phaseOverlayEl.replaceChildren();

      const title = document.createElement('div');
      title.className = 'overlay-title';
      title.textContent = STRINGS_AR.game.drawTitle;

      const sub = document.createElement('div');
      sub.className = 'overlay-subtitle';

      const grid = document.createElement('div');
      grid.className = groups.length > 4 ? 'draw-groups-grid groups-8' : 'draw-groups-grid';

      const chips = [];
      for (const grp of groups) {
        const card = document.createElement('div');
        card.className = 'draw-group-card';

        const gTitle = document.createElement('div');
        gTitle.className = 'draw-group-title';
        gTitle.textContent = grp.groupNameAr;

        const list = document.createElement('div');
        list.className = 'draw-tribes-list';

        for (const t of grp.tribes) {
          const chip = document.createElement('div');
          chip.className = 'draw-tribe-chip';
          chip.textContent = `#${t.number} ${t.officialName}`;
          list.appendChild(chip);
          chips.push(chip);
        }

        card.append(gTitle, list);
        grid.appendChild(card);
      }

      overlayRefs = { sub, chips };
      phaseOverlayEl.append(title, sub, grid);
    }

    if (overlayRefs.sub) {
      overlayRefs.sub.textContent = `${STRINGS_AR.game.drawSubtitle} — ${snapshot.remainingSeconds} ${STRINGS_AR.game.secondsUnit}`;
    }
    if (overlayRefs.chips) {
      for (let i = 0; i < overlayRefs.chips.length; i += 1) {
        overlayRefs.chips[i].classList.toggle('revealed', i < revealedCount);
      }
    }
    return;
  }

  if (phase === 'results' && snapshot.resultsData) {
    const r = snapshot.resultsData;
    const resKey = `results:${r.roundNameAr}:${r.roundWinner?.tribeId}:${r.qualifiedTribes.map((t) => t.tribeId).join(',')}`;
    if (lastOverlayKey !== resKey) {
      lastOverlayKey = resKey;
      phaseOverlayEl.replaceChildren();

      const title = document.createElement('div');
      title.className = 'overlay-title';
      title.textContent = `${STRINGS_AR.game.resultsTitle} — ${r.roundNameAr}`;

      const winnerCard = document.createElement('div');
      winnerCard.className = 'results-winner-card';

      const winLeft = document.createElement('div');
      const winLabel = document.createElement('div');
      winLabel.style.fontSize = '22px';
      winLabel.style.color = 'var(--gold-primary)';
      winLabel.textContent = STRINGS_AR.game.roundWinnerTitle;

      const winName = document.createElement('div');
      winName.style.fontSize = '38px';
      winName.style.fontWeight = '800';
      winName.textContent = `${r.roundWinner.officialName} (${r.roundWinner.points})`;
      winLeft.append(winLabel, winName);

      const supRight = document.createElement('div');
      supRight.style.display = 'flex';
      supRight.style.alignItems = 'center';
      supRight.style.gap = '12px';

      if (r.topSupporter) {
        supRight.appendChild(createAvatarEl(r.topSupporter, 'supporter-avatar-lg'));
        const supInfo = document.createElement('div');
        const supLabel = document.createElement('div');
        supLabel.style.fontSize = '20px';
        supLabel.style.color = 'var(--gold-primary)';
        supLabel.textContent = STRINGS_AR.game.topSupporterTitle;

        const supName = document.createElement('div');
        supName.style.fontSize = '26px';
        supName.style.fontWeight = '700';
        supName.textContent = `${formatSupporterName(r.topSupporter.displayName)} (+${r.topSupporter.points})`;
        supInfo.append(supLabel, supName);
        supRight.appendChild(supInfo);
      }

      winnerCard.append(winLeft, supRight);

      const cols = document.createElement('div');
      cols.className = 'results-columns';

      const makeCol = (heading, cls, items) => {
        const col = document.createElement('div');
        col.className = 'results-col';
        const h = document.createElement('div');
        h.className = `results-col-title ${cls}`;
        h.textContent = heading;
        col.appendChild(h);
        for (const t of items) {
          const row = document.createElement('div');
          row.className = 'results-row';
          const n = document.createElement('span');
          n.textContent = `#${t.number} ${t.officialName}`;
          const p = document.createElement('span');
          p.textContent = String(t.points);
          row.append(n, p);
          col.appendChild(row);
        }
        return col;
      };

      cols.append(
        makeCol(STRINGS_AR.game.qualifiedTitle, 'qualified', r.qualifiedTribes),
        makeCol(STRINGS_AR.game.eliminatedTitle, 'eliminated', r.eliminatedTribes)
      );

      const nextBox = document.createElement('div');
      nextBox.className = 'results-next-box';
      let nextTitle = null;
      if (r.nextRound) {
        nextTitle = document.createElement('div');
        nextTitle.style.fontWeight = '700';
        nextTitle.style.color = 'var(--gold-bright)';

        const nTribes = document.createElement('div');
        nTribes.textContent = r.nextRound.tribes.map((t) => t.officialName).join(' • ');
        nextBox.append(nextTitle, nTribes);
      }

      const pausedNotice = document.createElement('div');
      pausedNotice.style.fontSize = '21px';
      pausedNotice.style.color = 'var(--text-muted)';
      pausedNotice.textContent = STRINGS_AR.game.giftsPausedNotice;

      overlayRefs = { nextTitle, nextRoundName: r.nextRound?.roundNameAr || '' };
      phaseOverlayEl.append(title, winnerCard, cols, nextBox, pausedNotice);
    }

    if (overlayRefs.nextTitle) {
      overlayRefs.nextTitle.textContent = `${STRINGS_AR.game.nextRoundTitle}: ${overlayRefs.nextRoundName} — ${STRINGS_AR.game.nextRoundStartsIn} ${snapshot.remainingSeconds} ${STRINGS_AR.game.secondsUnit}`;
    }
    return;
  }

  if (phase === 'final_suspense') {
    const finalists = snapshot.lanes || [];
    const suspKey = `suspense:${finalists.map((f) => f.tribeId).join(',')}`;
    if (lastOverlayKey !== suspKey) {
      lastOverlayKey = suspKey;
      phaseOverlayEl.replaceChildren();

      const title = document.createElement('div');
      title.className = 'overlay-title';
      title.textContent = STRINGS_AR.game.finalSuspenseTitle;

      const countdown = document.createElement('div');
      countdown.className = 'overlay-countdown';

      const grid = document.createElement('div');
      grid.className = 'faceoff-grid';

      for (const finalist of finalists) {
        const box = document.createElement('div');
        box.className = 'faceoff-tribe';
        const flag = createRedFlagEl(finalist.officialName, 'faceoff-flag');
        const num = document.createElement('div');
        num.style.fontSize = '26px';
        num.style.fontWeight = '700';
        num.style.color = 'var(--gold-primary)';
        num.textContent = `#${finalist.number}`;
        box.append(flag, num);
        grid.appendChild(box);
      }

      const prize = document.createElement('div');
      prize.className = 'prize-banner';
      prize.textContent = STRINGS_AR.game.finalPrizeAnnouncement;

      overlayRefs = { countdown };
      phaseOverlayEl.append(title, countdown, grid, prize);
    }

    if (overlayRefs.countdown) {
      overlayRefs.countdown.textContent = String(snapshot.remainingSeconds);
    }
    return;
  }

  if (phase === 'champion' && snapshot.championData) {
    const c = snapshot.championData;
    const champKey = `champion:${c.tribe.tribeId}:${c.tribe.points}`;
    if (lastOverlayKey === champKey) return;
    lastOverlayKey = champKey;
    overlayRefs = {};
    phaseOverlayEl.replaceChildren();

    const frame = document.createElement('div');
    frame.className = 'champion-frame-box';
    if (availableAssets.images?.championFrame) {
      frame.style.backgroundImage = 'url("/assets/champion-frame.png")';
      frame.classList.add('has-asset');
    }

    const title = document.createElement('div');
    title.className = 'overlay-title';
    title.textContent = STRINGS_AR.game.championTitle;

    const winnerFlag = createRedFlagEl(c.tribe.officialName, 'champion-flag');

    const name = document.createElement('div');
    name.className = 'champion-name';
    name.textContent = c.tribe.officialName;

    const pts = document.createElement('div');
    pts.className = 'overlay-subtitle';
    pts.textContent = `${c.tribe.points.toLocaleString('en-US')} ${STRINGS_AR.currencyUnit}`;

    frame.append(title, winnerFlag, name, pts);

    const supHeader = document.createElement('div');
    supHeader.className = 'overlay-subtitle';
    supHeader.style.color = 'var(--gold-bright)';
    supHeader.textContent = STRINGS_AR.game.topThreeSupportersTitle;

    const grid = document.createElement('div');
    grid.className = 'top-supporters-grid';

    const top3 = c.topSupporters || [];
    for (let i = 0; i < 3; i += 1) {
      const s = top3[i];
      const card = document.createElement('div');
      card.className = 'top-supporter-card';

      const rank = document.createElement('div');
      rank.style.fontSize = '24px';
      rank.style.fontWeight = '800';
      rank.style.color = 'var(--gold-bright)';
      rank.textContent = `#${i + 1}`;

      if (s) {
        const av = createAvatarEl(s, 'supporter-avatar-lg');
        const sn = document.createElement('div');
        sn.style.fontSize = '24px';
        sn.style.fontWeight = '700';
        sn.textContent = formatSupporterName(s.displayName);

        const sp = document.createElement('div');
        sp.style.fontSize = '22px';
        sp.style.color = 'var(--gold-primary)';
        sp.textContent = `${s.points} ${STRINGS_AR.currencyUnit}`;

        card.append(rank, av, sn, sp);
      } else {
        const empty = document.createElement('div');
        empty.style.fontSize = '22px';
        empty.style.color = 'var(--text-muted)';
        empty.textContent = '—';
        card.append(rank, empty);
      }

      grid.appendChild(card);
    }

    phaseOverlayEl.append(frame, supHeader, grid);
  }
}

let hintTimeout = null;
function showOutsideRoundHint(hint) {
  const viewerName = hint?.viewer?.displayName ? `${formatSupporterName(hint.viewer.displayName)}: ` : '';
  hintToastEl.textContent = `${viewerName}${hint?.message || STRINGS_AR.game.outsideRoundHint}`;
  hintToastEl.classList.add('visible');
  clearTimeout(hintTimeout);
  hintTimeout = setTimeout(() => {
    hintToastEl.classList.remove('visible');
  }, 4200);
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;

  const useFinalTheme = Boolean(snapshot.isFinal || snapshot.phase === 'champion');
  stageCanvas.classList.toggle('theme-final', useFinalTheme);

  roundNameEl.textContent = snapshot.roundNameAr || STRINGS_AR.appTitle;
  leaderNameEl.textContent = snapshot.leader ? snapshot.leader.officialName : '—';
  remainingCountEl.textContent = String(snapshot.remainingTribesCount ?? 20);
  roundTimerEl.textContent = formatTimer(snapshot.remainingSeconds);

  x2BannerEl.classList.toggle('visible', Boolean(snapshot.isDoublePoints));
  pausedBadgeEl.classList.toggle('visible', Boolean(snapshot.isPaused));

  renderBars(snapshot.lanes || []);
  renderSupportersFeed(snapshot.recentSupporters || []);
  renderOverlay(snapshot);
}

// WebSocket connection to server (read-only game role)
let ws = null;
let reconnectDelayMs = 1000;

function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${window.location.host}/ws?role=game`);

  ws.addEventListener('open', () => {
    reconnectDelayMs = 1000;
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'snapshot') {
      renderSnapshot(msg.data);
    } else if (msg.type === 'giftCounted') {
      enqueueGiftEffect(msg.data);
    } else if (msg.type === 'outsideRoundHint') {
      showOutsideRoundHint(msg.data);
    } else if (msg.type === 'roundStart') {
      playSound('roundStart');
    } else if (msg.type === 'roundEnd') {
      playSound('roundEnd');
    } else if (msg.type === 'champion') {
      playSound('winner');
      spawnParticles(540, 620, true);
      spawnParticles(320, 540, true);
      spawnParticles(760, 540, true);
    }
  });

  ws.addEventListener('close', () => {
    setTimeout(connectWebSocket, reconnectDelayMs);
    reconnectDelayMs = Math.min(5000, reconnectDelayMs * 1.5);
  });

  ws.addEventListener('error', () => {
    // Close handler handles reconnection
  });
}

await loadAssetAvailability();
connectWebSocket();
