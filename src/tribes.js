import fs from 'node:fs';

export class TribeCsvError extends Error {
  constructor(message, lineNumber = null) {
    super(message);
    this.name = 'TribeCsvError';
    this.lineNumber = lineNumber;
  }
}

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL_RE = /\u0640/g;
const ALEF_VARIANTS_RE = /[أإآٱ]/g;
const TEH_MARBUTA_RE = /ة/g;
const YEH_VARIANTS_RE = /[ىئ\u06CC]/g;
const ARABIC_INDIC_DIGITS_RE = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_DIGITS_RE = /[\u06F0-\u06F9]/g;
const MULTI_SPACE_RE = /\s+/g;

/**
 * Normalizes Arabic and Latin text according to project rules:
 * - Convert Arabic-Indic digits to ASCII digits
 * - Remove Arabic diacritics and tatweel
 * - Unify alef variants (أ إ آ ٱ -> ا)
 * - Unify teh marbuta and heh (ة -> ه)
 * - Unify yeh variants (ى ئ ی -> ي)
 * - Lowercase Latin letters and trim/collapse spaces
 */
export function normalizeText(input) {
  if (input === null || input === undefined) {
    return '';
  }
  return String(input)
    .replace(ARABIC_INDIC_DIGITS_RE, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_DIGITS_RE, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(TATWEEL_RE, '')
    .replace(ALEF_VARIANTS_RE, 'ا')
    .replace(TEH_MARBUTA_RE, 'ه')
    .replace(YEH_VARIANTS_RE, 'ي')
    .toLowerCase()
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

export function tokenizeNormalized(normalizedText) {
  if (!normalizedText) {
    return [];
  }
  return normalizedText.match(/[\p{L}\p{N}]+/gu) || [];
}

function parseCsvRow(line, lineNumber) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      if (current.length > 0) {
        throw new TribeCsvError(`Line ${lineNumber}: unexpected quote inside unquoted field`, lineNumber);
      }
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  if (inQuotes) {
    throw new TribeCsvError(`Line ${lineNumber}: unclosed double quote`, lineNumber);
  }

  fields.push(current);
  return fields;
}

/**
 * Parses and validates tribes CSV content.
 * Expected header: official_name,aliases
 * Valid tribe counts: exactly 20 or 40.
 */
export function parseTribesCsv(csvText) {
  if (typeof csvText !== 'string') {
    throw new TribeCsvError('CSV content must be a string', 1);
  }

  const cleanText = csvText.replace(/^\uFEFF/, '');
  const rawLines = cleanText.split(/\r?\n/);

  let headerChecked = false;
  const tribes = [];
  const seenNames = new Map();

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNumber = idx + 1;
    const rawLine = rawLines[idx];

    if (rawLine.trim() === '') {
      if (!headerChecked && idx === 0) {
        throw new TribeCsvError('Line 1: CSV file is empty; expected header "official_name,aliases"', 1);
      }
      continue;
    }

    const fields = parseCsvRow(rawLine, lineNumber);

    if (!headerChecked) {
      headerChecked = true;
      if (fields.length !== 2) {
        throw new TribeCsvError(
          `Line ${lineNumber}: expected 2 header columns ("official_name,aliases"), found ${fields.length}`,
          lineNumber
        );
      }
      const col0 = fields[0].trim();
      const col1 = fields[1].trim();
      if (col0 !== 'official_name' || col1 !== 'aliases') {
        throw new TribeCsvError(
          `Line ${lineNumber}: invalid header "${col0},${col1}"; expected "official_name,aliases"`,
          lineNumber
        );
      }
      continue;
    }

    if (fields.length !== 2) {
      throw new TribeCsvError(
        `Line ${lineNumber}: expected 2 columns (official_name,aliases), found ${fields.length}`,
        lineNumber
      );
    }

    const officialName = fields[0].trim();
    if (!officialName) {
      throw new TribeCsvError(`Line ${lineNumber}: official_name is empty`, lineNumber);
    }

    const normalizedOfficial = normalizeText(officialName);
    if (!normalizedOfficial) {
      throw new TribeCsvError(`Line ${lineNumber}: official_name has no searchable characters`, lineNumber);
    }

    if (seenNames.has(normalizedOfficial)) {
      const firstLine = seenNames.get(normalizedOfficial);
      throw new TribeCsvError(
        `Line ${lineNumber}: duplicate tribe official_name "${officialName}" (already defined on line ${firstLine})`,
        lineNumber
      );
    }
    seenNames.set(normalizedOfficial, lineNumber);

    const aliasesRaw = fields[1].trim();
    const aliases = aliasesRaw
      ? aliasesRaw
          .split('|')
          .map((a) => a.trim())
          .filter(Boolean)
      : [];

    const number = tribes.length + 1;
    tribes.push({
      id: number,
      number,
      officialName,
      aliases,
      normalizedOfficial,
      normalizedAliases: aliases.map((a) => normalizeText(a)).filter(Boolean),
    });
  }

  if (!headerChecked) {
    throw new TribeCsvError('Line 1: CSV file is empty; expected header "official_name,aliases"', 1);
  }

  if (tribes.length !== 20 && tribes.length !== 40) {
    throw new TribeCsvError(
      `Invalid tribe count: found ${tribes.length} tribes, but count must be exactly 20 or 40.`,
      null
    );
  }

  return tribes;
}

export function loadTribesFromFile(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new TribeCsvError(`Failed to read tribes CSV at "${filePath}": ${err.message}`);
  }
  return parseTribesCsv(content);
}

/**
 * Builds a fast, safe tribe matcher for viewer chat comments.
 * Matches:
 * - Official name (normalized)
 * - Any alias (normalized)
 * - Tribe number (1..N)
 * Only matches whole comments or clear token-bounded sequences.
 * Ambiguous comments matching multiple distinct tribes are ignored (return null).
 */
export function createTribeMatcher(tribes) {
  const byId = new Map();
  const singleTokenMap = new Map();
  const multiTokenPhrases = [];
  const exactNormalizedMap = new Map();

  const registerPhrase = (phrase, tribeId) => {
    const tokens = tokenizeNormalized(phrase);
    if (tokens.length === 0) return;

    const joined = tokens.join(' ');
    if (!exactNormalizedMap.has(joined)) {
      exactNormalizedMap.set(joined, new Set());
    }
    exactNormalizedMap.get(joined).add(tribeId);

    if (tokens.length === 1) {
      const tok = tokens[0];
      if (!singleTokenMap.has(tok)) {
        singleTokenMap.set(tok, new Set());
      }
      singleTokenMap.get(tok).add(tribeId);
    } else {
      multiTokenPhrases.push({ tokens, joined, tribeId });
    }
  };

  for (const tribe of tribes) {
    byId.set(tribe.id, tribe);
    registerPhrase(tribe.normalizedOfficial, tribe.id);
    for (const aliasNorm of tribe.normalizedAliases) {
      registerPhrase(aliasNorm, tribe.id);
    }
    registerPhrase(String(tribe.number), tribe.id);
  }

  // Sort longer multi-token phrases first.
  multiTokenPhrases.sort((a, b) => b.tokens.length - a.tokens.length);

  function matchComment(rawComment) {
    const normalized = normalizeText(rawComment);
    if (!normalized) return null;

    const tokens = tokenizeNormalized(normalized);
    if (tokens.length === 0) return null;

    const joined = tokens.join(' ');
    const exactMatches = exactNormalizedMap.get(joined);
    if (exactMatches && exactMatches.size === 1) {
      const [tribeId] = exactMatches;
      return byId.get(tribeId) || null;
    }

    const matchedIds = new Set();

    // Check multi-word phrases at token boundaries.
    for (const phrase of multiTokenPhrases) {
      const len = phrase.tokens.length;
      if (tokens.length < len) continue;
      for (let i = 0; i <= tokens.length - len; i += 1) {
        let allEqual = true;
        for (let j = 0; j < len; j += 1) {
          if (tokens[i + j] !== phrase.tokens[j]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          matchedIds.add(phrase.tribeId);
          break;
        }
      }
    }

    // Check single tokens (words or tribe numbers).
    for (const tok of tokens) {
      const directSet = singleTokenMap.get(tok);
      if (directSet) {
        for (const id of directSet) matchedIds.add(id);
      } else if (/^\d+$/.test(tok)) {
        const num = Number.parseInt(tok, 10);
        if (num >= 1 && num <= tribes.length && byId.has(num)) {
          matchedIds.add(num);
        }
      }
    }

    if (matchedIds.size !== 1) {
      return null;
    }

    const [onlyId] = matchedIds;
    return byId.get(onlyId) || null;
  }

  return {
    tribes,
    byId,
    matchComment,
  };
}
