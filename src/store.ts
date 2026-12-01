import { Database } from "bun:sqlite";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { isMatchdayState, type MatchdayState } from "./domain/matchday";
import {
  isMatchPlayPeriod,
  isMatchPlaySide,
  isMatchPlayType,
  normalizePlayNote,
  type MatchPlay,
  type MatchPlaySide,
  type MatchPlayType,
} from "./domain/plays";

interface PersistedSession {
  state: MatchdayState | null;
  history: MatchdayState[];
}

export class ConflictError extends Error {
  constructor() {
    super("The state changed on another device.");
    this.name = "ConflictError";
  }
}

const BACKUP_DEBOUNCE_MS = 2_500;

export class MatchdayStore {
  private readonly backupPaths: [string, string];
  private db: Database;
  private backupTimer: ReturnType<typeof setTimeout> | null = null;
  private backupPending = false;
  private closed = false;

  private constructor(dbPath: string, backupPaths: [string, string]) {
    this.backupPaths = backupPaths;
    this.db = openDatabase(dbPath);
    migrate(this.db);
  }

  static open(dbPath: string): { store: MatchdayStore; restoredFromBackup: boolean; startupError: string | null } {
    const backupPaths: [string, string] = [`${dbPath}.bak`, `${dbPath}.bak2`];
    mkdirSync(dirname(dbPath), { recursive: true });

    let startupError: string | null = null;
    let restoredFromBackup = false;
    if (!isDatabaseUsable(dbPath)) {
      startupError = "Database is corrupt or persisted state is invalid.";
      if (restoreFromBackup(dbPath, backupPaths)) {
        restoredFromBackup = true;
        console.warn(`[store] ${startupError} Restored from backup.`);
      } else {
        console.error(`[store] ${startupError} No valid backup; starting empty.`);
        // Não apaga nada: guarda o ficheiro corrompido à parte para diagnóstico.
        try {
          renameSync(dbPath, `${dbPath}.corrupt`);
        } catch {
          try {
            unlinkSync(dbPath);
          } catch {
            // já não existe
          }
        }
        for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
          try {
            unlinkSync(sidecar);
          } catch {
            // não existe
          }
        }
      }
    }

    return { store: new MatchdayStore(dbPath, backupPaths), restoredFromBackup, startupError };
  }

  load(): PersistedSession {
    const row = this.db.query("SELECT state_json, history_json, version FROM state WHERE id = 1").get() as StoredSessionRow | null;
    if (!row) return { state: null, history: [] };
    const session = parsePersistedSession(row);
    if (!session) throw new Error("The persisted match session is invalid.");
    return session;
  }

  /**
   * Persiste o próximo estado numa transação. O estado passado deve ter
   * version = version persistida + 1; caso contrário lança ConflictError.
   */
  commit(state: MatchdayState, history: MatchdayState[]): void {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const row = this.db.query("SELECT version FROM state WHERE id = 1").get() as { version: number } | null;
      if (row && row.version !== state.version - 1) {
        throw new ConflictError();
      }
      if (row) {
        this.db
          .query(
            `UPDATE state
             SET state_json = ?, history_json = ?, version = ?, updated_at = ?
             WHERE id = 1`,
          )
          .run(JSON.stringify(state), JSON.stringify(history), state.version, now);
      } else {
        this.db
          .query(
            `INSERT INTO state (id, state_json, history_json, version, updated_at)
             VALUES (1, ?, ?, ?, ?)`,
          )
          .run(JSON.stringify(state), JSON.stringify(history), state.version, now);
      }
    })();
    this.scheduleBackup();
  }

  listPlays(limit = 500): MatchPlay[] {
    const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
    const rows = this.db
      .query(
        `SELECT id, type, side, period, clock_seconds, note, created_at
         FROM match_plays
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(safeLimit) as StoredPlayRow[];
    return rows.map((row) => ({
      id: row.id,
      type: isMatchPlayType(row.type) ? row.type : "NOTE",
      side: isMatchPlaySide(row.side) ? row.side : "neutral",
      period: isMatchPlayPeriod(row.period) ? row.period : "PRE_MATCH",
      clockSeconds: Math.max(0, Math.floor(row.clock_seconds)),
      note: row.note ?? "",
      createdAt: row.created_at,
    }));
  }

  addPlay(input: {
    type: MatchPlayType;
    side: MatchPlaySide;
    period: MatchdayState["period"];
    clockSeconds: number;
    note?: string;
  }): MatchPlay {
    const createdAt = new Date().toISOString();
    const note = normalizePlayNote(input.note);
    const clockSeconds = Math.max(0, Math.floor(input.clockSeconds));
    const info = this.db
      .query(
        `INSERT INTO match_plays (type, side, period, clock_seconds, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.type, input.side, input.period, clockSeconds, note, createdAt);
    this.scheduleBackup();
    return {
      id: Number(info.lastInsertRowid),
      type: input.type,
      side: input.side,
      period: input.period,
      clockSeconds,
      note,
      createdAt,
    };
  }

  updatePlayNote(id: number, note: string): MatchPlay | null {
    const normalized = normalizePlayNote(note);
    const result = this.db
      .query("UPDATE match_plays SET note = ? WHERE id = ?")
      .run(normalized, id);
    if (result.changes === 0) return null;
    this.scheduleBackup();
    const row = this.db
      .query("SELECT id, type, side, period, clock_seconds, note, created_at FROM match_plays WHERE id = ?")
      .get(id) as StoredPlayRow | null;
    if (!row) return null;
    return {
      id: row.id,
      type: isMatchPlayType(row.type) ? row.type : "NOTE",
      side: isMatchPlaySide(row.side) ? row.side : "neutral",
      period: isMatchPlayPeriod(row.period) ? row.period : "PRE_MATCH",
      clockSeconds: Math.max(0, Math.floor(row.clock_seconds)),
      note: row.note ?? "",
      createdAt: row.created_at,
    };
  }

  deletePlay(id: number): boolean {
    const result = this.db.query("DELETE FROM match_plays WHERE id = ?").run(id);
    if (result.changes === 0) return false;
    this.scheduleBackup();
    return true;
  }

  clearPlays(): void {
    this.db.query("DELETE FROM match_plays").run();
    this.scheduleBackup();
  }

  /** Agenda uma rotação de backup debounced para não bloquear o event loop a cada commit. */
  private scheduleBackup(): void {
    if (this.closed) return;
    this.backupPending = true;
    if (this.backupTimer) clearTimeout(this.backupTimer);
    this.backupTimer = setTimeout(() => {
      this.backupTimer = null;
      if (!this.closed && this.backupPending) {
        this.backupPending = false;
        this.rotateBackup();
      }
    }, BACKUP_DEBOUNCE_MS);
    this.backupTimer.unref?.();
  }

  /** Executa de imediato qualquer rotação de backup pendente. */
  flushBackup(): void {
    if (this.backupTimer) {
      clearTimeout(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.closed || !this.backupPending) return;
    this.backupPending = false;
    this.rotateBackup();
  }

  /** Snapshot VACUUM INTO (seguro com WAL) para o backup rotativo. */
  private rotateBackup(): void {
    const temp = `${this.backupPaths[0]}.${process.pid}.tmp`;
    try {
      const [primary, secondary] = this.backupPaths;
      try {
        if (existsSync(temp)) unlinkSync(temp);
      } catch {
        // Um temporário antigo não deve impedir uma nova cópia de segurança.
      }
      this.db.query(`VACUUM INTO '${temp.replaceAll("'", "''")}'`).run();
      if (existsSync(secondary)) unlinkSync(secondary);
      if (existsSync(primary)) renameSync(primary, secondary);
      renameSync(temp, primary);
    } catch (error) {
      // Backup falhou: o estado principal já está persistido; não derruba o processo.
      console.warn(
        `[store] Backup rotation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        if (existsSync(temp)) unlinkSync(temp);
      } catch {
        // Melhor esforço de limpeza.
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.flushBackup();
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // já fechada
    }
  }
}

function openDatabase(path: string): Database {
  const db = new Database(path);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA busy_timeout = 5000");
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Melhor esforço: preserva o erro original da abertura.
    }
    throw error;
  }
}

function hasValidPersistedSession(db: Database): boolean {
  const row = db.query("SELECT state_json, history_json, version FROM state WHERE id = 1").get() as StoredSessionRow | null;
  if (!row) return true;
  return parsePersistedSession(row) !== null;
}

interface StoredSessionRow {
  state_json: string;
  history_json: string;
  version: number;
}

interface StoredPlayRow {
  id: number;
  type: string;
  side: string;
  period: string;
  clock_seconds: number;
  note: string;
  created_at: string;
}

function parsePersistedSession(row: Pick<StoredSessionRow, "state_json" | "history_json"> & Partial<Pick<StoredSessionRow, "version">>): PersistedSession | null {
  try {
    const state = JSON.parse(row.state_json) as unknown;
    const history = JSON.parse(row.history_json) as unknown;
    if (!isMatchdayState(state) || !Array.isArray(history) || !history.every(isMatchdayState)) return null;
    if (row.version !== undefined && row.version !== state.version) return null;
    return { state, history };
  } catch {
    return null;
  }
}

function passesQuickCheck(db: Database): boolean {
  const rows = db.query("PRAGMA quick_check").all() as Array<{ quick_check?: unknown }>;
  return rows.length === 1 && rows[0]?.quick_check === "ok";
}

function isDatabaseUsable(dbPath: string): boolean {
  if (!existsSync(dbPath)) return true; // primeiro arranque: cria de raiz
  if (!looksLikeSqlite(dbPath)) return false;
  let probe: Database | null = null;
  try {
    probe = openDatabase(dbPath);
    if (!passesQuickCheck(probe)) return false;
    migrate(probe);
    return hasValidPersistedSession(probe);
  } catch {
    return false;
  } finally {
    probe?.close();
  }
}

function migrate(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS state (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      state_json  TEXT NOT NULL,
      history_json TEXT NOT NULL DEFAULT '[]',
      version     INTEGER NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS match_plays (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      type          TEXT NOT NULL,
      side          TEXT NOT NULL,
      period        TEXT NOT NULL,
      clock_seconds INTEGER NOT NULL,
      note          TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL
    );
  `);
}

function restoreFromBackup(dbPath: string, backups: [string, string]): boolean {
  for (const backup of backups) {
    if (!existsSync(backup)) continue;
    if (!looksLikeSqlite(backup)) continue;
    let candidate: Database | null = null;
    try {
      candidate = new Database(backup, { readonly: true, strict: true });
      if (!passesQuickCheck(candidate) || !hasValidPersistedSession(candidate)) continue;
      candidate.close();
      candidate = null;
      const restoreTemp = `${dbPath}.${process.pid}.restore.tmp`;
      try {
        try {
          if (existsSync(restoreTemp)) unlinkSync(restoreTemp);
        } catch {
          // Melhor esforço de limpeza.
        }
        copyFileSync(backup, restoreTemp);
        // Remove sidecars WAL antigos para não contaminarem o ficheiro restaurado.
        for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
          try {
            unlinkSync(sidecar);
          } catch {
            // não existe
          }
        }
        renameSync(restoreTemp, dbPath);
        return true;
      } catch {
        try {
          if (existsSync(restoreTemp)) unlinkSync(restoreTemp);
        } catch {
          // Melhor esforço de limpeza.
        }
        continue;
      }
    } catch {
      continue;
    } finally {
      candidate?.close();
    }
  }
  return false;
}

/**
 * Previne a abertura de ficheiros que não são SQLite: o bun:sqlite no Windows
 * deixa um handle aberto quando o construtor falha em ficheiros corrompidos.
 */
function looksLikeSqlite(path: string): boolean {
  try {
    const stat = statSync(path);
    if (stat.size < 16) return false;
    const handle = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(16);
      const bytes = readSync(handle, buffer, 0, 16, 0);
      return bytes === 16 && buffer.toString("latin1") === "SQLite format 3\u0000";
    } finally {
      closeSync(handle);
    }
  } catch {
    return false;
  }
}
