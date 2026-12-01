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
  connector: 'tiksync',
  tiktok: {
    connector: 'tiksync',
    debugRawGifts: true,
    enableExtendedGiftInfo: false,
    reconnectMinDelayMs: 2000,
    reconnectMaxDelayMs: 30000,
  },
  points: {
    largeGiftThreshold: 100,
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

export function resolveProjectPath(relativeOrAbsPath, rootDir = PROJECT_ROOT) {
  if (path.isAbsolute(relativeOrAbsPath)) {
    return relativeOrAbsPath;
  }
  return path.resolve(rootDir, relativeOrAbsPath);
}

const VALID_CONNECTORS = new Set(['tiksync', 'tiktok-live-connector']);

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

  const rawConnector = raw.connector ?? raw.tiktok?.connector ?? DEFAULT_CONFIG.connector;
  const connector = String(rawConnector || DEFAULT_CONFIG.connector).trim();
  if (!VALID_CONNECTORS.has(connector)) {
    throw new Error(
      `Invalid connector "${connector}" in config. Expected "tiksync" or "tiktok-live-connector".`
    );
  }

  const sanitizedRawTiktok = { ...(raw.tiktok || {}) };
  delete sanitizedRawTiktok.apiKey;
  delete sanitizedRawTiktok.tiksyncApiKey;

  const merged = {
    host: process.env.APP_HOST || raw.host || DEFAULT_CONFIG.host,
    port: Number(process.env.APP_PORT || raw.port || process.env.PORT || DEFAULT_CONFIG.port),
    broadcasterUsername: String(raw.broadcasterUsername ?? DEFAULT_CONFIG.broadcasterUsername)
      .trim()
      .replace(/^@/, ''),
    connector,
    tiktok: {
      ...DEFAULT_CONFIG.tiktok,
      ...sanitizedRawTiktok,
      connector,
    },
    points: {
      ...DEFAULT_CONFIG.points,
      ...(raw.points || {}),
    },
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
  const signApiKey = (process.env.TIKTOK_SIGN_API_KEY || process.env.SIGN_API_KEY)?.trim() || undefined;

  return {
    ...merged,
    signApiKey,
  };
}
