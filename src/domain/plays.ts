import { MATCHDAY_PERIODS, type MatchdayPeriod } from "./matchday";

export const MATCH_PLAY_TYPES = [
  "SAVE",
  "TACKLE",
  "ATTACK",
  "SHOT",
  "GOAL",
  "FOUL",
  "CARD",
  "SUB",
  "NOTE",
] as const;

export type MatchPlayType = (typeof MATCH_PLAY_TYPES)[number];

export const MATCH_PLAY_SIDES = ["home", "away", "neutral"] as const;
export type MatchPlaySide = (typeof MATCH_PLAY_SIDES)[number];

export interface MatchPlay {
  id: number;
  type: MatchPlayType;
  side: MatchPlaySide;
  period: MatchdayPeriod;
  clockSeconds: number;
  note: string;
  createdAt: string;
}

export function isMatchPlayType(value: unknown): value is MatchPlayType {
  return typeof value === "string" && (MATCH_PLAY_TYPES as readonly string[]).includes(value);
}

export function isMatchPlaySide(value: unknown): value is MatchPlaySide {
  return typeof value === "string" && (MATCH_PLAY_SIDES as readonly string[]).includes(value);
}

export function isMatchPlayPeriod(value: unknown): value is MatchdayPeriod {
  return typeof value === "string" && (MATCHDAY_PERIODS as readonly string[]).includes(value);
}

export function normalizePlayNote(note: unknown): string {
  if (typeof note !== "string") return "";
  return note.trim().replace(/\s+/g, " ").slice(0, 120);
}

export function formatPlayClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
