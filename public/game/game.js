import { STRINGS_AR } from '/strings.ar.js';

const params = new URLSearchParams(window.location.search);
if (params.get('transparent') === '1') {
  document.body.classList.add('is-transparent');
}
const isDebug = params.get('debug') === '1';
if (isDebug) {
  document.body.classList.add('is-debug');
}

const stageCanvas = document.getElementById('stage-canvas');
const bgImageLayer = document.getElementById('bg-image-layer');
const finishLineEl = document.getElementById('finish-line');
const roundNameEl = document.getElementById('round-name');
const leaderNameEl = document.getElementById('leader-name');
const remainingCountEl = document.getElementById('remaining-count');
const roundTimerEl = document.getElementById('round-timer');
const x2BannerEl = document.getElementById('x2-banner');
const lanesContainer = document.getElementById('lanes-container');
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

// Per-pose pole-top anchor & flag angle config (loaded from /game/config.json)
const DEFAULT_CHARACTER_POSES = {
  run: { anchorX: 0.905, anchorY: 0.032, flagAngle: 12 },
  jump: { anchorX: 0.9, anchorY: 0.042, flagAngle: 8 },
  celebrate: { anchorX: 0.805, anchorY: 0.032, flagAngle: 0 },
};
let characterPoses = structuredClone(DEFAULT_CHARACTER_POSES);

function mergePoseConfig(rawPose, fallbackPose) {
  const src = rawPose && typeof rawPose === 'object' ? rawPose : {};
  const clampFrac = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : d;
  };
  const ang = Number(src.flagAngle);
  return {
    anchorX: clampFrac(src.anchorX, fallbackPose.anchorX),
    anchorY: clampFrac(src.anchorY, fallbackPose.anchorY),
    flagAngle: Number.isFinite(ang) ? ang : fallbackPose.flagAngle,
  };
}

async function loadGameVisualConfig() {
  try {
    const res = await fetch('/game/config.json');
    if (res.ok) {
      const data = await res.json();
      const poses = data?.characterPoses || {};
      characterPoses = {
        run: mergePoseConfig(poses.run, DEFAULT_CHARACTER_POSES.run),
        jump: mergePoseConfig(poses.jump, DEFAULT_CHARACTER_POSES.jump),
        celebrate: mergePoseConfig(poses.celebrate, DEFAULT_CHARACTER_POSES.celebrate),
      };
    }
  } catch {
    // Fall back gracefully to DEFAULT_CHARACTER_POSES
  }
}

// Asset availability map (fetched once so missing files never throw or log 404s)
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
  if (availableAssets.images?.finishLine) {
    finishLineEl.style.backgroundImage = 'url("/assets/finish-line.png")';
    finishLineEl.classList.add('has-asset');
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

// Code-drawn particle FX (sparkles & stars) using requestAnimationFrame
const particles = [];
let fxRafId = null;

function spawnParticles(x, y, isLarge) {
  const count = isLarge ? 42 : 14;
  const colors = isLarge
    ? ['#ffe27a', '#ffd700', '#ffffff', '#ff9f1c', '#f59e0b']
    : ['#ffe27a', '#f0c954', '#ffffff'];

  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const speed = (isLarge ? 3.5 : 1.8) + Math.random() * (isLarge ? 7 : 3.5);
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - (isLarge ? 2.5 : 1.2),
      size: (isLarge ? 5 : 3) + Math.random() * (isLarge ? 7 : 4),
      alpha: 1,
      decay: 0.018 + Math.random() * 0.018,
      color: colors[i % colors.length],
      isStar: Math.random() > 0.35,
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

function createAvatarEl(viewer, className) {
  const url = viewer?.profilePictureUrl;
  const fallbackLetter = (viewer?.displayName || 'م').trim().charAt(0) || 'م';

  if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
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

// Faceless Arab character placeholder SVG (thobe + ghutra + agal, bare pole with gold ball on top)
function createCharacterSvgPlaceholder() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 80 100');
  svg.setAttribute('class', 'character-img');

  svg.innerHTML = `
    <!-- Shadow -->
    <ellipse cx="40" cy="94" rx="20" ry="4" fill="rgba(0,0,0,0.45)" />
    <!-- White Thobe -->
    <path d="M26 44 L54 44 L59 90 L21 90 Z" fill="#f9f5eb" stroke="#d9cbb0" stroke-width="1.5" />
    <!-- Bisht/Collar Gold Trim -->
    <path d="M36 44 L44 44 L42 66 L38 66 Z" fill="#e2b842" opacity="0.7" />
    <!-- Faceless Head Silhouette -->
    <ellipse cx="40" cy="27" rx="12" ry="14" fill="#3a2318" />
    <!-- Ghutra (Red & White Shemagh drape) -->
    <path d="M24 22 C24 10, 56 10, 56 22 L61 52 L50 50 L49 34 L31 34 L30 50 L19 52 Z" fill="#f8fafc" stroke="#b91c1c" stroke-width="1.5" />
    <path d="M27 18 L53 18 L55 25 L25 25 Z" fill="#b91c1c" opacity="0.82" />
    <!-- Black Agal -->
    <rect x="26" y="13" width="28" height="5" rx="2.5" fill="#111111" stroke="#333333" stroke-width="0.8" />
    <!-- Arm holding bare pole with gold ball on top -->
    <path d="M52 48 L63 40" stroke="#f9f5eb" stroke-width="6" stroke-linecap="round" />
    <line x1="60" y1="54" x2="72" y2="4" stroke="#b45309" stroke-width="3" stroke-linecap="round" />
    <circle cx="72" cy="4" r="3.8" fill="#ffe27a" stroke="#b45309" stroke-width="1" />
  `;
  return svg;
}

const POSE_ASSET_KEYS = {
  run: 'characterRun',
  jump: 'characterJump',
  celebrate: 'characterCelebrate',
};

const POSE_ASSET_URLS = {
  run: '/assets/character-run.png',
  jump: '/assets/character-jump.png',
  celebrate: '/assets/character-celebrate.png',
};

const activeLanePoseControllers = new Set();
let activeChampionPoseController = null;
let debugPreviewPoseController = null;

function fitPoseFrameToAspect(frameEl, boxW, boxH, natW, natH) {
  if (!natW || !natH) return;
  const scale = Math.min(boxW / natW, boxH / natH);
  frameEl.style.width = `${(natW * scale).toFixed(2)}px`;
  frameEl.style.height = `${(natH * scale).toFixed(2)}px`;
}

function createAnchoredCharacterVisual({
  tribeName,
  initialPose = 'run',
  boxW = 66,
  boxH = 82,
  showDebugTag = false,
  flagClass = '',
}) {
  const frameEl = document.createElement('div');
  frameEl.className = 'character-pose-frame';

  let charImg = null;
  const assetKey = POSE_ASSET_KEYS[initialPose] || 'characterRun';
  if (availableAssets.images?.[assetKey]) {
    charImg = document.createElement('img');
    charImg.className = 'character-img';
    charImg.alt = tribeName || '';
    charImg.addEventListener('load', () => {
      fitPoseFrameToAspect(frameEl, boxW, boxH, charImg.naturalWidth, charImg.naturalHeight);
    });
    charImg.src = POSE_ASSET_URLS[initialPose] || POSE_ASSET_URLS.run;
    if (charImg.complete && charImg.naturalWidth > 0) {
      fitPoseFrameToAspect(frameEl, boxW, boxH, charImg.naturalWidth, charImg.naturalHeight);
    }
    frameEl.appendChild(charImg);
  } else {
    fitPoseFrameToAspect(frameEl, boxW, boxH, 80, 100);
    frameEl.appendChild(createCharacterSvgPlaceholder());
  }

  const pivotEl = document.createElement('div');
  pivotEl.className = 'flag-anchor-pivot';

  const flagEl = document.createElement('div');
  flagEl.className = flagClass ? `tribe-flag-attached ${flagClass}` : 'tribe-flag-attached';
  if (availableAssets.images?.flagRed) {
    flagEl.style.backgroundImage = 'url("/assets/flag-red.png")';
    flagEl.classList.add('has-asset');
  }

  const flagText = document.createElement('span');
  flagText.className = 'tribe-flag-text';
  flagText.textContent = tribeName || '';
  flagEl.appendChild(flagText);
  pivotEl.appendChild(flagEl);
  frameEl.appendChild(pivotEl);

  let debugMarkerEl = null;
  let debugTagEl = null;
  if (isDebug) {
    debugMarkerEl = document.createElement('div');
    debugMarkerEl.className = 'debug-anchor-marker';

    const dot = document.createElement('div');
    dot.className = 'debug-anchor-dot';
    debugMarkerEl.appendChild(dot);

    if (showDebugTag) {
      debugTagEl = document.createElement('div');
      debugTagEl.className = 'debug-anchor-tag';
      debugMarkerEl.appendChild(debugTagEl);
    }

    frameEl.appendChild(debugMarkerEl);
  }

  const ctrl = {
    frameEl,
    charImg,
    pivotEl,
    debugMarkerEl,
    debugTagEl,
    currentPose: initialPose,
    applyPose(poseName) {
      const resolvedPose = characterPoses[poseName] ? poseName : 'run';
      ctrl.currentPose = resolvedPose;
      const cfg = characterPoses[resolvedPose] || DEFAULT_CHARACTER_POSES.run;

      pivotEl.style.setProperty('--anchor-x', String(cfg.anchorX));
      pivotEl.style.setProperty('--anchor-y', String(cfg.anchorY));
      pivotEl.style.setProperty('--flag-angle', `${cfg.flagAngle}deg`);

      if (charImg) {
        const poseAssetKey = POSE_ASSET_KEYS[resolvedPose] || 'characterRun';
        const targetUrl = availableAssets.images?.[poseAssetKey]
          ? POSE_ASSET_URLS[resolvedPose]
          : availableAssets.images?.characterRun
            ? POSE_ASSET_URLS.run
            : '';
        if (targetUrl && charImg.getAttribute('src') !== targetUrl) {
          charImg.src = targetUrl;
          if (charImg.complete && charImg.naturalWidth > 0) {
            fitPoseFrameToAspect(frameEl, boxW, boxH, charImg.naturalWidth, charImg.naturalHeight);
          }
        }
      }

      if (debugMarkerEl) {
        debugMarkerEl.style.setProperty('--anchor-x', String(cfg.anchorX));
        debugMarkerEl.style.setProperty('--anchor-y', String(cfg.anchorY));
      }
      if (debugTagEl) {
        debugTagEl.textContent = `${resolvedPose} (${cfg.anchorX.toFixed(3)}, ${cfg.anchorY.toFixed(3)}) ${cfg.flagAngle}°`;
      }
    },
  };

  ctrl.applyPose(initialPose);
  return ctrl;
}

// Persistent lane DOM registry keyed by tribeId to avoid layout thrashing
const laneStateMap = new Map();
let activeLanesSignature = '';
let currentLaneStepPx = 132;
let currentSnapshot = null;

function buildLaneElement(laneData) {
  const row = document.createElement('div');
  row.className = 'lane-row';
  if (availableAssets.images?.laneStrip) {
    row.style.backgroundImage = 'url("/assets/lane-strip.png")';
    row.classList.add('has-strip-asset');
  }

  const info = document.createElement('div');
  info.className = 'lane-info';

  const rankNum = document.createElement('div');
  rankNum.className = 'rank-num';

  const meta = document.createElement('div');
  meta.className = 'tribe-meta';

  const nameLine = document.createElement('div');
  nameLine.className = 'tribe-name-line';

  const numBadge = document.createElement('span');
  numBadge.className = 'tribe-number';
  numBadge.textContent = `#${laneData.number}`;

  const nameText = document.createElement('span');
  nameText.textContent = laneData.officialName;

  nameLine.append(numBadge, nameText);

  const ptsText = document.createElement('div');
  ptsText.className = 'tribe-points';

  meta.append(nameLine, ptsText);
  info.append(rankNum, meta);

  const corridor = document.createElement('div');
  corridor.className = 'lane-corridor';

  const runner = document.createElement('div');
  runner.className = 'runner-actor';

  const popups = document.createElement('div');
  popups.className = 'gift-popups';

  const runnerBody = document.createElement('div');
  runnerBody.className = 'runner-body';

  const charVis = document.createElement('div');
  charVis.className = 'character-visual';

  const poseCtrl = createAnchoredCharacterVisual({
    tribeName: laneData.officialName,
    initialPose: 'run',
    boxW: 66,
    boxH: 82,
    showDebugTag: laneData.rank === 1,
  });
  activeLanePoseControllers.add(poseCtrl);
  charVis.appendChild(poseCtrl.frameEl);

  runnerBody.append(charVis);
  runner.append(popups, runnerBody);
  corridor.appendChild(runner);
  row.append(info, corridor);

  return {
    row,
    rankNum,
    ptsText,
    corridor,
    runner,
    popups,
    poseCtrl,
    jumpTimer: null,
    jumpToggle: false,
    rankIndex: 0,
    travelPx: 0,
    rank: laneData.rank,
  };
}

let cachedContainerH = 1290;
let cachedCorridorW = 635;

function refreshLaneGeometryCache() {
  cachedContainerH = lanesContainer.clientHeight || 1290;
  const firstEntry = laneStateMap.values().next().value;
  if (firstEntry?.corridor?.clientWidth) {
    cachedCorridorW = firstEntry.corridor.clientWidth;
  }
}
window.addEventListener('resize', refreshLaneGeometryCache);

function renderLanes(lanes) {
  const sig = lanes
    .map((l) => l.tribeId)
    .sort((a, b) => a - b)
    .join(',');

  if (sig !== activeLanesSignature) {
    activeLanesSignature = sig;
    lanesContainer.replaceChildren();
    laneStateMap.clear();
    activeLanePoseControllers.clear();
    for (const lane of lanes) {
      const els = buildLaneElement(lane);
      laneStateMap.set(lane.tribeId, els);
      lanesContainer.appendChild(els.row);
    }
    refreshLaneGeometryCache();
  }

  const count = Math.max(1, lanes.length);
  const gap = count <= 2 ? 28 : count <= 5 ? 18 : 10;
  const laneH = Math.min(260, Math.floor((cachedContainerH - gap * (count - 1)) / count));
  currentLaneStepPx = laneH + gap;
  lanesContainer.style.setProperty('--lane-h', `${laneH}px`);

  // Update positions & scores via GPU transforms only (zero layout reads)
  const travelRange = Math.max(40, cachedCorridorW - 150);
  for (let i = 0; i < lanes.length; i += 1) {
    const lane = lanes[i];
    const els = laneStateMap.get(lane.tribeId);
    if (!els) continue;

    els.rankIndex = i;
    els.rank = lane.rank;
    els.rankNum.textContent = String(lane.rank);
    els.ptsText.textContent = `${lane.points.toLocaleString('en-US')} ${STRINGS_AR.currencyUnit}`;
    els.row.classList.toggle('is-leader', lane.rank === 1);

    const yOffset = i * currentLaneStepPx;
    els.row.style.transform = `translate3d(0, ${yOffset}px, 0)`;

    const travelPx = Math.round(lane.progress * travelRange);
    els.travelPx = travelPx;
    els.runner.style.transform = `translate3d(${-travelPx}px, 0, 0)`;
  }
}

function triggerGiftVisual(gift) {
  const els = laneStateMap.get(gift.tribeId);
  if (!els) return;

  // Alternate animation class to avoid forced synchronous reflow (offsetWidth)
  els.jumpToggle = !els.jumpToggle;
  els.runner.classList.remove('is-jumping-a', 'is-jumping-b', 'is-large-gift');
  els.runner.classList.add(els.jumpToggle ? 'is-jumping-a' : 'is-jumping-b');
  if (gift.isLarge) {
    els.runner.classList.add('is-large-gift');
  }

  els.poseCtrl.applyPose('jump');

  clearTimeout(els.jumpTimer);
  els.jumpTimer = setTimeout(() => {
    els.runner.classList.remove('is-jumping-a', 'is-jumping-b', 'is-large-gift');
    els.poseCtrl.applyPose('run');
  }, 550);

  // Floating popup with +points, viewer name & picture
  const popup = document.createElement('div');
  popup.className = gift.isLarge ? 'gift-popup large' : 'gift-popup';

  const avatar = createAvatarEl(gift.viewer, 'gift-popup-avatar');
  const nameSpan = document.createElement('span');
  nameSpan.className = 'gift-popup-name';
  nameSpan.textContent = gift.viewer.displayName;

  const ptsSpan = document.createElement('span');
  ptsSpan.className = 'gift-popup-pts';
  ptsSpan.textContent = `+${gift.points}`;

  popup.append(avatar, nameSpan, ptsSpan);
  els.popups.appendChild(popup);
  setTimeout(() => popup.remove(), 1800);

  // Compute particle spawn coordinates from cached virtual 1080x1920 geometry (zero layout thrash)
  const laneH = currentLaneStepPx;
  const fxX = Math.max(120, 725 - els.travelPx);
  const fxY = 235 + els.rankIndex * currentLaneStepPx + laneH * 0.45;
  spawnParticles(fxX, fxY, Boolean(gift.isLarge));
}

function renderSupportersFeed(supporters) {
  supportersFeedEl.replaceChildren();
  const items = (supporters || []).slice(0, 3);
  for (const s of items) {
    const row = document.createElement('div');
    row.className = 'supporter-item';

    const text = document.createElement('span');
    text.textContent = `${s.viewer.displayName} ${STRINGS_AR.game.supporterAction} ${s.giftName} ${STRINGS_AR.game.supporterToTribe} ${s.tribeName}`;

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
      activeChampionPoseController = null;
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
      grid.className = 'draw-groups-grid';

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
        supName.textContent = `${r.topSupporter.displayName} (+${r.topSupporter.points})`;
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

      const faceoff = document.createElement('div');
      faceoff.className = 'faceoff-row';

      const makeFinalist = (t) => {
        const box = document.createElement('div');
        box.className = 'faceoff-tribe';
        const flag = document.createElement('div');
        flag.className = 'tribe-flag';
        if (availableAssets.images?.flagRed) {
          flag.style.backgroundImage = 'url("/assets/flag-red.png")';
          flag.classList.add('has-asset');
        }
        flag.style.margin = '0';
        flag.style.width = '180px';
        flag.style.height = '84px';
        const ft = document.createElement('span');
        ft.className = 'tribe-flag-text';
        ft.style.fontSize = '30px';
        ft.style.maxWidth = '160px';
        ft.textContent = t?.officialName || '';
        flag.appendChild(ft);

        const num = document.createElement('div');
        num.style.fontSize = '26px';
        num.style.color = 'var(--gold-primary)';
        num.textContent = t ? `#${t.number}` : '';
        box.append(flag, num);
        return box;
      };

      const vs = document.createElement('div');
      vs.className = 'faceoff-vs';
      vs.textContent = 'VS';

      faceoff.append(makeFinalist(finalists[0]), vs, makeFinalist(finalists[1]));

      const prize = document.createElement('div');
      prize.className = 'prize-banner';
      prize.textContent = STRINGS_AR.game.finalPrizeAnnouncement;

      overlayRefs = { countdown };
      phaseOverlayEl.append(title, countdown, faceoff, prize);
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

    const celebWrap = document.createElement('div');
    celebWrap.className = 'champion-celebrate-wrap';
    activeChampionPoseController = createAnchoredCharacterVisual({
      tribeName: c.tribe.officialName,
      initialPose: 'celebrate',
      boxW: 150,
      boxH: 150,
      showDebugTag: true,
      flagClass: 'is-celebrate',
    });
    celebWrap.appendChild(activeChampionPoseController.frameEl);

    const name = document.createElement('div');
    name.className = 'champion-name';
    name.textContent = c.tribe.officialName;

    const pts = document.createElement('div');
    pts.className = 'overlay-subtitle';
    pts.textContent = `${c.tribe.points.toLocaleString('en-US')} ${STRINGS_AR.currencyUnit}`;

    frame.append(title, celebWrap, name, pts);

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
        sn.textContent = s.displayName;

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
  const viewerName = hint?.viewer?.displayName ? `${hint.viewer.displayName}: ` : '';
  hintToastEl.textContent = `${viewerName}${hint?.message || STRINGS_AR.game.outsideRoundHint}`;
  hintToastEl.classList.add('visible');
  clearTimeout(hintTimeout);
  hintTimeout = setTimeout(() => {
    hintToastEl.classList.remove('visible');
  }, 4200);
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;
  currentSnapshot = snapshot;

  // Toggle golden Final theme
  const useFinalTheme = Boolean(snapshot.isFinal || snapshot.phase === 'champion');
  stageCanvas.classList.toggle('theme-final', useFinalTheme);

  roundNameEl.textContent = snapshot.roundNameAr || STRINGS_AR.appTitle;
  leaderNameEl.textContent = snapshot.leader ? snapshot.leader.officialName : '—';
  remainingCountEl.textContent = String(snapshot.remainingTribesCount ?? 20);
  roundTimerEl.textContent = formatTimer(snapshot.remainingSeconds);

  x2BannerEl.classList.toggle('visible', Boolean(snapshot.isDoublePoints));
  pausedBadgeEl.classList.toggle('visible', Boolean(snapshot.isPaused));

  renderLanes(snapshot.lanes || []);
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
      triggerGiftVisual(msg.data);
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

function refreshVisibleAnchors() {
  for (const ctrl of activeLanePoseControllers) {
    ctrl.applyPose(ctrl.currentPose);
  }
  if (activeChampionPoseController) {
    activeChampionPoseController.applyPose(activeChampionPoseController.currentPose);
  }
  if (debugPreviewPoseController) {
    debugPreviewPoseController.applyPose(debugPreviewPoseController.currentPose);
  }
}

function initDebugOverlay() {
  if (!isDebug) return;

  let selectedPose = 'run';
  const hud = document.createElement('aside');
  hud.className = 'debug-hud';

  const header = document.createElement('div');
  header.className = 'debug-hud-title';
  const hTitle = document.createElement('span');
  hTitle.textContent = 'Anchor Debug (?debug=1)';
  header.appendChild(hTitle);

  const tabs = document.createElement('div');
  tabs.className = 'debug-pose-tabs';
  const tabBtns = {};
  for (const pose of ['run', 'jump', 'celebrate']) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'debug-pose-btn';
    btn.textContent = pose;
    btn.addEventListener('click', () => {
      selectedPose = pose;
      syncInputs();
      debugPreviewPoseController.applyPose(selectedPose);
      for (const p of ['run', 'jump', 'celebrate']) {
        tabBtns[p].classList.toggle('active', p === selectedPose);
      }
    });
    tabBtns[pose] = btn;
    tabs.appendChild(btn);
  }
  tabBtns.run.classList.add('active');

  const previewStage = document.createElement('div');
  previewStage.className = 'debug-preview-stage';
  const previewWrap = document.createElement('div');
  previewWrap.className = 'debug-preview-wrap';
  debugPreviewPoseController = createAnchoredCharacterVisual({
    tribeName: 'عتيبة',
    initialPose: 'run',
    boxW: 112,
    boxH: 136,
    showDebugTag: true,
  });
  previewWrap.appendChild(debugPreviewPoseController.frameEl);
  previewStage.appendChild(previewWrap);

  const controls = document.createElement('div');
  controls.className = 'debug-controls-grid';

  const makeSliderRow = (labelText, key, min, max, step) => {
    const row = document.createElement('div');
    row.className = 'debug-control-row';

    const lbl = document.createElement('span');
    lbl.textContent = labelText;

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);

    const num = document.createElement('input');
    num.type = 'number';
    num.min = String(min);
    num.max = String(max);
    num.step = String(step);

    const onChange = (rawVal) => {
      const parsed = Number(rawVal);
      if (!Number.isFinite(parsed)) return;
      characterPoses[selectedPose][key] = key === 'flagAngle'
        ? Math.round(parsed)
        : Math.min(1, Math.max(0, Number(parsed.toFixed(3))));
      syncInputs();
      refreshVisibleAnchors();
    };

    range.addEventListener('input', () => onChange(range.value));
    num.addEventListener('input', () => onChange(num.value));

    row.append(lbl, range, num);
    controls.appendChild(row);
    return { range, num };
  };

  const xInputs = makeSliderRow('anchorX', 'anchorX', 0, 1, 0.005);
  const yInputs = makeSliderRow('anchorY', 'anchorY', 0, 1, 0.005);
  const angleInputs = makeSliderRow('flagAngle', 'flagAngle', -180, 180, 1);

  const jsonBox = document.createElement('pre');
  jsonBox.className = 'debug-json-box';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'debug-copy-btn';
  copyBtn.textContent = 'Copy characterPoses JSON';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(jsonBox.textContent);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyBtn.textContent = 'Copy characterPoses JSON';
      }, 1400);
    } catch {
      copyBtn.textContent = 'Select & copy JSON above';
    }
  });

  function syncInputs() {
    const p = characterPoses[selectedPose];
    xInputs.range.value = String(p.anchorX);
    xInputs.num.value = String(p.anchorX);
    yInputs.range.value = String(p.anchorY);
    yInputs.num.value = String(p.anchorY);
    angleInputs.range.value = String(p.flagAngle);
    angleInputs.num.value = String(p.flagAngle);
    jsonBox.textContent = JSON.stringify({ characterPoses }, null, 2);
  }

  syncInputs();
  hud.append(header, tabs, previewStage, controls, jsonBox, copyBtn);
  stageCanvas.appendChild(hud);
}

await Promise.all([loadGameVisualConfig(), loadAssetAvailability()]);
initDebugOverlay();
connectWebSocket();
