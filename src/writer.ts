import {
  closeSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { currentClockSeconds, formatMatchdayClock, type MatchdayState } from "./domain/matchday";

export interface TxtFileNames {
  homeName: string;
  homeScore: string;
  awayName: string;
  awayScore: string;
  clock: string;
}

export const DEFAULT_TXT_FILES: TxtFileNames = {
  homeName: "Home Name.txt",
  homeScore: "Home Score.txt",
  awayName: "Away Name.txt",
  awayScore: "Away Score.txt",
  clock: "Clock.txt",
};

export interface TxtWriterOptions {
  /** Minimum delay before retrying the same failed output. */
  failureRetryMs?: number;
  /** Injectable monotonic-enough wall clock for deterministic tests. */
  now?: () => number;
}

const DEFAULT_FAILURE_RETRY_MS = 1_000;
const MAX_EXPECTED_OUTPUT_BYTES = 64 * 1024;
const TXT_FILE_KEYS: readonly (keyof TxtFileNames)[] = [
  "homeName",
  "homeScore",
  "awayName",
  "awayScore",
  "clock",
];

/**
 * Grava os 5 ficheiros `.txt` do marcador:
 * UTF-8, sem janela de truncagem visível aos leitores, e só quando o valor muda.
 */
export class TxtWriter {
  private readonly outputDir: string;
  private readonly files: TxtFileNames;
  private readonly last = new Map<string, string>();
  private readonly failed = new Set<keyof TxtFileNames>();
  private readonly retryAfter = new Map<keyof TxtFileNames, number>();
  private readonly failureRetryMs: number;
  private readonly now: () => number;
  private lastErrorValue: string | null = null;
  private lastWriteAtValue: number | null = null;
  private lastStateRef: MatchdayState | null = null;
  private lastClockSeconds = -1;

  constructor(
    outputDir: string,
    files: TxtFileNames = DEFAULT_TXT_FILES,
    options: TxtWriterOptions = {},
  ) {
    this.outputDir = outputDir;
    this.files = files;
    this.failureRetryMs = Math.max(0, options.failureRetryMs ?? DEFAULT_FAILURE_RETRY_MS);
    this.now = options.now ?? Date.now;
    try {
      mkdirSync(outputDir, { recursive: true });
    } catch {
      // Pasta inválida/não escrevível: o probe/escritas reportam o erro.
    }
  }

  /** Verifica (e cria) a pasta de saída. Lança se não for escrevível. */
  probe(): void {
    const probePath = join(this.outputDir, ".matchday-write-test");
    try {
      writeFileSync(probePath, "ok", { encoding: "utf8", flag: "w" });
      unlinkSync(probePath);
      this.lastErrorValue = null;
    } catch (error) {
      this.lastErrorValue = `Pasta de saída indisponível (${this.outputDir}): ${error instanceof Error ? error.message : String(error)}`;
      throw error;
    }
  }

  get hasPendingRetries(): boolean {
    return this.failed.size > 0;
  }

  get lastError(): string | null {
    return this.lastErrorValue;
  }

  get lastWriteAt(): number | null {
    return this.lastWriteAtValue;
  }

  /** Último valor que nós escrevemos para um ficheiro (undefined = nunca). */
  lastValue(key: keyof TxtFileNames): string | undefined {
    return this.last.get(key);
  }

  /** Reescreve os ficheiros cujo valor mudou; force=true reescreve todos. */
  writeState(state: MatchdayState, nowMs = Date.now(), force = false): boolean {
    const clockSeconds = currentClockSeconds(state, nowMs);
    if (!force && this.failed.size === 0 && this.lastStateRef === state && this.lastClockSeconds === clockSeconds) {
      return true;
    }
    const values: Record<keyof TxtFileNames, string> = {
      homeName: state.homeTeam,
      homeScore: String(state.homeScore),
      awayName: state.awayTeam,
      awayScore: String(state.awayScore),
      clock: formatMatchdayClock(clockSeconds),
    };
    let ok = true;
    let attemptAt: number | null = null;
    for (const key of TXT_FILE_KEYS) {
      const isFailed = this.failed.has(key);
      if (!force && !isFailed && this.last.get(key) === values[key]) continue;
      if (attemptAt === null) attemptAt = this.now();
      if (!force && isFailed && attemptAt < (this.retryAfter.get(key) ?? 0)) {
        ok = false;
        continue;
      }
      if (!this.write(key, values[key])) {
        this.failed.add(key);
        const retryDelay = key === "clock" ? Math.min(50, this.failureRetryMs) : this.failureRetryMs;
        this.retryAfter.set(key, attemptAt + retryDelay);
        ok = false;
      } else {
        this.failed.delete(key);
        this.retryAfter.delete(key);
      }
    }
    if (this.failed.size > 0) ok = false;
    if (ok) {
      this.lastErrorValue = null;
      this.lastStateRef = state;
      this.lastClockSeconds = clockSeconds;
    } else {
      this.lastStateRef = null;
      this.lastClockSeconds = -1;
    }
    return ok;
  }

  private write(key: keyof TxtFileNames, value: string): boolean {
    const target = join(this.outputDir, this.files[key]);
    try {
      // Abre sem O_TRUNC: o OBS nunca observa um ficheiro vazio entre o open e
      // o write. Quando o novo valor é menor, escreve primeiro espaços sobre o
      // sufixo antigo e só depois encurta o ficheiro.
      this.writeExistingFileInPlace(target, value);
      this.last.set(key, value);
      this.lastWriteAtValue = this.now();
      return true;
    } catch {
      const temp = `${target}.${process.pid}.tmp`;
      try {
        writeFileSync(temp, value, { encoding: "utf8", flag: "w" });
        renameSync(temp, target);
        this.last.set(key, value);
        this.lastWriteAtValue = this.now();
        return true;
      } catch (error) {
        try {
          unlinkSync(temp);
        } catch {
          // No temporary file was created, or it is already gone.
        }
        this.lastErrorValue = `Falha a escrever ${this.files[key]}: ${error instanceof Error ? error.message : String(error)}`;
        return false;
      }
    }
  }

  private writeExistingFileInPlace(target: string, value: string): void {
    const handle = openSync(target, "r+");
    try {
      const previousSize = fstatSync(handle).size;
      if (previousSize > MAX_EXPECTED_OUTPUT_BYTES) {
        throw new Error(`Output file is unexpectedly large (${previousSize} bytes).`);
      }

      const content = Buffer.from(value, "utf8");
      const next = previousSize > content.length
        ? Buffer.concat([content, Buffer.alloc(previousSize - content.length, 0x20)])
        : content;
      const written = writeSync(handle, next, 0, next.length, 0);
      if (written !== next.length) {
        throw new Error(`Incomplete output write (${written}/${next.length} bytes).`);
      }
      if (previousSize !== content.length) ftruncateSync(handle, content.length);
    } finally {
      closeSync(handle);
    }
  }
}
