import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

export const DEFAULT_CONFIG = {
  host: '127.0.0.1',
  port: 3000,
  broadcasterUsername: '',
  tiktok: {
    debugRawGifts: true,
    enableExtendedGiftInfo: true,
    reconnectMinDelayMs: 2000,
    reconnectMaxDelayMs: 30000,
  },
  points: {
    largeGiftThreshold: 100,
  },
  characterPoses: {
    run: { anchorX: 0.905, anchorY: 0.032, flagAngle: 12 },
    jump: { anchorX: 0.9, anchorY: 0.042, flagAngle: 8 },
    celebrate: { anchorX: 0.805, anchorY: 0.032, flagAngle: 0 },
  },
  tournament: {
    roundDurationSeconds: 300,
    doublePointsLastSeconds: 60,
    finalDurationSeconds: 600,
    finalDoublePointsLastSeconds: 120,
    tieBreakerDurationSeconds: 60,
    resultsDisplaySeconds: 10,
    drawDurationSeconds: 15,
    finalSuspenseSeconds: 10,
    outsideRoundHintCooldownSeconds: 60,
  },
  paths: {
    tribesCsv: 'data/tribes.csv',
    stateFile: 'data/state.json',
    stateBackupFile: 'data/state.backup.json',
  },
};

function sanitizePoseConfig(rawPose, fallbackPose) {
  const src = rawPose && typeof rawPose === 'object' ? rawPose : {};
  const clampFraction = (val, def) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return def;
    return Math.min(1, Math.max(0, num));
  };
  const numAngle = Number(src.flagAngle);
  return {
    anchorX: clampFraction(src.anchorX, fallbackPose.anchorX),
    anchorY: clampFraction(src.anchorY, fallbackPose.anchorY),
    flagAngle: Number.isFinite(numAngle) ? numAngle : fallbackPose.flagAngle,
  };
}

export function resolveProjectPath(relativeOrAbsPath, rootDir = PROJECT_ROOT) {
  if (path.isAbsolute(relativeOrAbsPath)) {
    return relativeOrAbsPath;
  }
  return path.resolve(rootDir, relativeOrAbsPath);
}

export function loadConfig(configPath = path.join(PROJECT_ROOT, 'config.json')) {
  let raw = {};
  if (fs.existsSync(configPath)) {
    const content = fs.readFileSync(configPath, 'utf8');
    try {
      raw = JSON.parse(content);
    } catch (err) {
      throw new Error(`Invalid JSON in ${configPath}: ${err.message}`);
    }
  }

  const rawPoses = raw.characterPoses && typeof raw.characterPoses === 'object' ? raw.characterPoses : {};
  const characterPoses = {
    run: sanitizePoseConfig(rawPoses.run, DEFAULT_CONFIG.characterPoses.run),
    jump: sanitizePoseConfig(rawPoses.jump, DEFAULT_CONFIG.characterPoses.jump),
    celebrate: sanitizePoseConfig(rawPoses.celebrate, DEFAULT_CONFIG.characterPoses.celebrate),
  };

  const merged = {
    host: process.env.APP_HOST || raw.host || DEFAULT_CONFIG.host,
    port: Number(process.env.APP_PORT || raw.port || process.env.PORT || DEFAULT_CONFIG.port),
    broadcasterUsername: String(raw.broadcasterUsername ?? DEFAULT_CONFIG.broadcasterUsername)
      .trim()
      .replace(/^@/, ''),
    tiktok: {
      ...DEFAULT_CONFIG.tiktok,
      ...(raw.tiktok || {}),
    },
    points: {
      ...DEFAULT_CONFIG.points,
      ...(raw.points || {}),
    },
    characterPoses,
    tournament: {
      ...DEFAULT_CONFIG.tournament,
      ...(raw.tournament || {}),
    },
    paths: {
      ...DEFAULT_CONFIG.paths,
      ...(raw.paths || {}),
    },
  };

  if (!Number.isInteger(merged.port) || merged.port <= 0 || merged.port > 65535) {
    throw new Error(`Invalid port in config: ${merged.port}`);
  }

  // Optional signing API key is read from environment only (never logged or saved to config).
  const signApiKey = process.env.TIKTOK_SIGN_API_KEY?.trim() || undefined;

  return {
    ...merged,
    signApiKey,
  };
}
