// Saved games are JSON: the starting player plus the full move list.
// Loading replays the moves through the rules engine, so a file can never
// produce an impossible position.

import { IllegalMoveError, applyMove, createGame } from './game.ts';
import type { GameState, Move, Player } from './game.ts';
import type { Hex } from './hex.ts';

export const SAVE_FORMAT = 'six-game';
export const SAVE_VERSION = 1;

type Status = 'in-progress' | 'red-won' | 'black-won' | 'draw';

/** The computer's levels, easiest first. */
const LEVELS = ['easy', 'medium', 'hard'] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (value: unknown): value is Level => (LEVELS as readonly unknown[]).includes(value);

/** Set when one side of the game is played by the computer. */
export interface ComputerOpponent {
  plays: Player;
  level: Level;
}

export interface SavedGame {
  state: GameState;
  computer: ComputerOpponent | null;
}

function statusOf(state: GameState): Status {
  if (!state.result) return 'in-progress';
  return state.result.kind === 'draw' ? 'draw' : `${state.result.winner}-won`;
}

export function serializeGame(
  state: GameState,
  computer: ComputerOpponent | null = null,
  savedAt: Date = new Date(),
): string {
  return JSON.stringify(
    {
      format: SAVE_FORMAT,
      version: SAVE_VERSION,
      savedAt: savedAt.toISOString(),
      firstPlayer: state.firstPlayer,
      ...(computer ? { computer } : {}),
      // Informational only: the status is recomputed from the moves when loading.
      status: statusOf(state),
      moves: state.moves,
    },
    null,
    2,
  );
}

export function saveFileName(date: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  return `six-${day}-${time}.json`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseHex(value: unknown, label: string): Hex {
  if (!isObject(value) || !Number.isSafeInteger(value.q) || !Number.isSafeInteger(value.r)) {
    throw new Error(`${label} must be a cell like {"q": 0, "r": 0}.`);
  }
  return { q: value.q as number, r: value.r as number };
}

function parseMove(value: unknown, label: string): Move {
  if (!isObject(value)) throw new Error(`${label} is not an object.`);
  if (value.type === 'place') {
    return { type: 'place', to: parseHex(value.to, `${label} "to"`) };
  }
  if (value.type === 'move') {
    const from = parseHex(value.from, `${label} "from"`);
    const to = parseHex(value.to, `${label} "to"`);
    if (value.keep === undefined) return { type: 'move', from, to };
    return { type: 'move', from, to, keep: parseHex(value.keep, `${label} "keep"`) };
  }
  throw new Error(`${label} has an unknown type.`);
}

function parseComputer(value: unknown): ComputerOpponent | null {
  if (value === undefined || value === null) return null;
  if (
    !isObject(value) ||
    (value.plays !== 'red' && value.plays !== 'black') ||
    !isLevel(value.level)
  ) {
    throw new Error('"computer" must give the colour it plays and a level.');
  }
  return { plays: value.plays, level: value.level as Level };
}

/** Parses a saved game, throwing an Error with a readable message if it is not valid. */
export function parseSave(text: string): SavedGame {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isObject(data) || data.format !== SAVE_FORMAT) {
    throw new Error('The file is not a Six saved game.');
  }
  if (data.version !== SAVE_VERSION) {
    throw new Error(`Unsupported save version: ${String(data.version)}.`);
  }
  if (data.firstPlayer !== 'red' && data.firstPlayer !== 'black') {
    throw new Error('"firstPlayer" must be "red" or "black".');
  }
  if (!Array.isArray(data.moves)) throw new Error('"moves" must be a list.');
  const computer = parseComputer(data.computer);

  let state = createGame(data.firstPlayer as Player);
  data.moves.forEach((raw, index) => {
    const label = `Move ${index + 1}`;
    const move = parseMove(raw, label);
    try {
      state = applyMove(state, move);
    } catch (error) {
      if (error instanceof IllegalMoveError) {
        throw new Error(`${label} is not legal: ${error.message}`);
      }
      throw error;
    }
  });
  return { state, computer };
}
