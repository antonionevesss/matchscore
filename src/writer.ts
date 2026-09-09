import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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

/**
 * Grava os 5 ficheiros `.txt` do marcador:
 * UTF-8, escrita atómica (temp + rename), só escreve quando o valor muda.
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
    writeFileSync(probePath, "ok", { encoding: "utf8", flag: "w" });
    unlinkSync(probePath);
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
    const values: Record<keyof TxtFileNames, string> = {
      homeName: state.homeTeam,
      homeScore: String(state.homeScore),
      awayName: state.awayTeam,
      awayScore: String(state.awayScore),
      clock: formatMatchdayClock(currentClockSeconds(state, nowMs)),
    };
    let ok = true;
    const attemptAt = this.now();
    for (const key of Object.keys(values) as Array<keyof TxtFileNames>) {
      if (!force && !this.failed.has(key) && this.last.get(key) === values[key]) continue;
      if (!force && this.failed.has(key) && attemptAt < (this.retryAfter.get(key) ?? 0)) {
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
    if (ok) this.lastErrorValue = null;
    return ok;
  }

  private write(key: keyof TxtFileNames, value: string): boolean {
    const target = join(this.outputDir, this.files[key]);
    try {
      // Escrita direta in-place: no Windows, o CreateFile com FILE_SHARE_READ | FILE_SHARE_WRITE
      // tem sucesso mesmo com o OBS a ler o ficheiro. Para ficheiros minúsculos (<=48 bytes),
      // a escrita é atómica no buffer do SO e evita colisões EPERM de renameSync.
      writeFileSync(target, value, { encoding: "utf8", flag: "w" });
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
}
