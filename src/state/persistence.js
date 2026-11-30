import fs from 'node:fs';
import path from 'node:path';

function safeStringify(data) {
  return JSON.stringify(
    data,
    (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    2
  );
}

/**
 * Atomic, debounced JSON state persistence with backup rotation.
 * Writes through a temporary file + rename and keeps previous save in backupPath.
 */
export class StatePersistence {
  constructor({ stateFile, backupFile, debounceMs = 250 }) {
    this.stateFile = stateFile;
    this.backupFile = backupFile;
    this.debounceMs = debounceMs;
    this._timer = null;
    this._pendingState = null;
    this._writeQueue = Promise.resolve();
  }

  scheduleSave(state) {
    this._pendingState = state;
    if (this._timer) {
      clearTimeout(this._timer);
    }
    this._timer = setTimeout(() => {
      this._timer = null;
      const toWrite = this._pendingState;
      this._pendingState = null;
      if (toWrite !== null) {
        this.saveNow(toWrite).catch((err) => {
          console.error('[Persistence] Scheduled save failed:', err.message);
        });
      }
    }, this.debounceMs);
  }

  async flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._pendingState !== null) {
      const toWrite = this._pendingState;
      this._pendingState = null;
      await this.saveNow(toWrite);
    }
    await this._writeQueue;
  }

  saveNow(state) {
    this._writeQueue = this._writeQueue.then(() => this._performAtomicWrite(state));
    return this._writeQueue;
  }

  async _performAtomicWrite(state) {
    const dir = path.dirname(this.stateFile);
    await fs.promises.mkdir(dir, { recursive: true });

    const serialized = safeStringify(state);

    // Preserve previous valid save as backup before overwriting.
    if (this.backupFile && fs.existsSync(this.stateFile)) {
      try {
        const existingRaw = await fs.promises.readFile(this.stateFile, 'utf8');
        if (existingRaw.trim().length > 0) {
          JSON.parse(existingRaw);
          const backupTmp = `${this.backupFile}.tmp.${process.pid}.${Date.now()}`;
          await fs.promises.writeFile(backupTmp, existingRaw, 'utf8');
          await fs.promises.rename(backupTmp, this.backupFile);
        }
      } catch {
        // If current stateFile is unreadable/corrupted, do not overwrite a good backup.
      }
    }

    const tmpFile = `${this.stateFile}.tmp.${process.pid}.${Date.now()}`;
    await fs.promises.writeFile(tmpFile, serialized, 'utf8');
    await fs.promises.rename(tmpFile, this.stateFile);
  }

  loadState() {
    const tryRead = (filePath) => {
      if (!filePath || !fs.existsSync(filePath)) return { found: false, data: null };
      const raw = fs.promises ? fs.readFileSync(filePath, 'utf8') : '';
      const parsed = JSON.parse(raw);
      return { found: true, data: parsed };
    };

    try {
      const primary = tryRead(this.stateFile);
      if (primary.found) {
        return { state: primary.data, recoveredFromBackup: false };
      }
    } catch (err) {
      console.error(`[Persistence] Primary state file corrupted (${err.message}); trying backup...`);
      try {
        const backup = tryRead(this.backupFile);
        if (backup.found) {
          return { state: backup.data, recoveredFromBackup: true };
        }
      } catch (backupErr) {
        console.error(`[Persistence] Backup state file also unreadable (${backupErr.message}).`);
      }
      return { state: null, recoveredFromBackup: false, error: err.message };
    }

    // Primary missing; check if backup exists anyway.
    try {
      const backup = tryRead(this.backupFile);
      if (backup.found) {
        return { state: backup.data, recoveredFromBackup: true };
      }
    } catch {
      // Ignore corrupt backup when primary is missing.
    }

    return { state: null, recoveredFromBackup: false };
  }

  async clearState() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._pendingState = null;
    await this._writeQueue;
    for (const file of [this.stateFile, this.backupFile]) {
      if (file && fs.existsSync(file)) {
        await fs.promises.unlink(file);
      }
    }
  }
}
