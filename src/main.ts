import { hexKey, hexPolygonPoints, hexToPixel, neighborsOf, parseHexKey, pixelToHex } from './hex.ts';
import type { Hex } from './hex.ts';
import {
  IllegalMoveError,
  PIECES_PER_PLAYER,
  analyzeLift,
  applyMove,
  countPieces,
  createGame,
  destinationTargets,
  otherPlayer,
  phaseOf,
  placementTargets,
  replay,
} from './game.ts';
import type { GameState, LiftAnalysis, Move, Player, Result } from './game.ts';
import { EngineClient } from './engineClient.ts';
import type { EngineInfo, EngineLimits, EngineLine } from './engine/index.ts';
import { cellLabels, moveLabel } from './hints.ts';
import { PanZoom } from './panzoom.ts';
import { canRedo, canUndo, movesAhead, movesTried, playMove, redoMove, startTree, undoMove } from './exploreTree.ts';
import type { ExploreTree } from './exploreTree.ts';
import { EVALUATION_DEPTHS, EVALUATION_LIMIT_MS, LEVEL_LIMITS } from './levels.ts';
import { isLevel, parseSave, saveFileName, serializeGame } from './save.ts';
import type { ComputerOpponent, SavedGame } from './save.ts';

const HEX_SIZE = 32;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PIECE_POINTS = hexPolygonPoints(HEX_SIZE - 1.5);
const TARGET_POINTS = hexPolygonPoints(HEX_SIZE - 4);
const HINT_POINTS = hexPolygonPoints(HEX_SIZE - 3);
const PLAYERS: readonly Player[] = ['red', 'black'];
const NAMES: Record<Player, string> = { red: 'Red', black: 'Black' };
const MAX_SAVE_BYTES = 1_000_000;

/** The computer never answers faster than this, so its moves can be followed. */
const MIN_THINKING_MS = 600;
/** How many of the best next moves the engine ranks when it evaluates a position. */
const SUGGESTED_MOVES = 4;

/** A piece picked up during the movement phase that has not been put down yet. */
interface Selection {
  from: Hex;
  lift: LiftAnalysis;
  /** A piece of the group chosen to stay, once the player has chosen. */
  keep: Hex | null;
}

/**
 * A saved game opened for stepping through, move by move: to look back over it, to try
 * out other moves in explore mode, or to choose the position to play on from.
 */
interface Review {
  /** The position after each number of moves: `states[0]` is the empty board. */
  states: GameState[];
  index: number;
  /** Whether the evaluation bar is switched on, so that positions stepped to are scored. */
  evaluation: boolean;
  /** The computer opponent recorded in the file, kept for "Play from here". */
  computer: ComputerOpponent | null;
  /** The engine's latest report on each position, for each depth setting, once it has been asked. */
  scores: (EngineInfo | undefined)[][];
}

function byId<T extends Element = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as unknown as T;
}

const homeScreen = byId('home');
const gameScreen = byId('game');
const continueButton = byId<HTMLButtonElement>('home-continue');
const undoButton = byId<HTMLButtonElement>('btn-undo');
const cancelButton = byId<HTMLButtonElement>('btn-cancel');
const phaseLabel = byId('phase');
const statusLabel = byId('status');
const boardSvg = byId<SVGSVGElement>('board');
const boardLayer = byId<SVGGElement>('layer');
const fileInput = byId<HTMLInputElement>('file-input');
const newDialog = byId<HTMLDialogElement>('new-dialog');
const newWarning = byId('new-warning');
const playDialog = byId<HTMLDialogElement>('play-dialog');
const playForm = byId<HTMLFormElement>('play-form');
const playWarning = byId('play-warning');
const playTurn = byId('play-turn');
const exploreButton = byId<HTMLButtonElement>('btn-explore');
const evaluationSwitch = byId<HTMLInputElement>('evaluation');
const exploreEvaluationSwitch = byId<HTMLInputElement>('explore-evaluation');
const playHereButton = byId<HTMLButtonElement>('btn-play-here');
const movesPanel = byId('moves-panel');
const movesTitle = byId('moves-title');
const movesRows = byId('moves-rows');
const movesNote = byId('moves-note');
const engineStatus = byId('engine-status');
const engineStatusText = byId('engine-status-text');
const depthPanel = byId('depth-panel');
const depthExplained = byId('depth-explained');
const depthThinking = byId('depth-thinking');
const depthButtons = EVALUATION_DEPTHS.map(({ name, placing, moving }, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = `${name} Depth`;
  button.title = `Look ${placing} turns ahead while pieces are placed, ${moving} while they are moved`;
  button.addEventListener('click', () => setDepth(index));
  byId('depth-buttons').append(button);
  return button;
});
const toastBox = byId('toast');
const showSpotsToggle = byId<HTMLInputElement>('show-spots');
const showLabelsToggle = byId<HTMLInputElement>('show-labels');
const computerDialog = byId<HTMLDialogElement>('computer-dialog');
const computerForm = byId<HTMLFormElement>('computer-form');
const computerWarning = byId('computer-warning');
const evalScore = byId('eval-score');
const evalFill = byId('eval-fill');
const evalNote = byId('eval-note');
const stepCounter = byId('step-counter');
const historyCounter = byId('history-counter');
const historyUndo = byId<HTMLButtonElement>('history-undo');
const historyRedo = byId<HTMLButtonElement>('history-redo');
const stepButtons = {
  first: byId<HTMLButtonElement>('step-first'),
  back: byId<HTMLButtonElement>('step-back'),
  forward: byId<HTMLButtonElement>('step-forward'),
  last: byId<HTMLButtonElement>('step-last'),
};

/** The game being played. It is kept while a saved game is open for stepping through. */
let game: GameState = createGame();
let hasGame = false;
let selection: Selection | null = null;
/** Set when one side of the game being played belongs to the computer. */
let computer: ComputerOpponent | null = null;
/** True while the computer is working out its move. */
let thinking = false;
/** Changes whenever the computer's current thinking should be thrown away. */
let thinkingTicket = 0;
const engine = new EngineClient();
/** Set while the game screen shows a saved game instead of the game being played. */
let review: Review | null = null;
/**
 * Set in explore mode: the moves tried for both sides (see exploreTree.ts), from a position
 * of the saved game on screen or of the game being played against the computer.
 */
let explore: ExploreTree | null = null;
/** True while the board view is still framed for a saved game rather than the game being played. */
let viewFramedForReview = false;
/** True when the game has moves that have not been saved to a file. */
let unsaved = false;
/** How far ahead the engine looks when it evaluates: an index into EVALUATION_DEPTHS. */
let depthSetting = 0;
/** Whether explore mode shows the evaluation bar and the best next moves. */
let exploreEvaluation = true;
/** Whether the spots where a piece can go are outlined on the board. */
let showSpots = true;
/** Whether the pieces and the open cells are labelled (R1, B1, E1, ...) outside explore mode. */
let showLabels = false;

/** While explore mode evaluates, the labels cannot be turned off: its list of best moves is written in them. */
const labelsForced = (): boolean => explore !== null && exploreEvaluation;
const labelling = (): boolean => showLabels || labelsForced();

function setShowSpots(show: boolean): void {
  showSpots = show;
  render();
}

/** The 21 slots of each player's tray of pieces still to place, in three staggered rows. */
const TRAYS: Record<Player, SVGPolygonElement[]> = { red: [], black: [] };
for (const player of PLAYERS) {
  const tray = byId<SVGSVGElement>(`${player}-tray`);
  for (let i = 0; i < PIECES_PER_PLAYER; i++) {
    const row = Math.floor(i / 7);
    const slot = document.createElementNS(SVG_NS, 'polygon');
    slot.setAttribute('points', hexPolygonPoints(4.8));
    slot.setAttribute('transform', `translate(${5.2 + (i % 7) * 10.4 + (row % 2) * 5.2} ${6 + row * 9})`);
    TRAYS[player].push(slot);
    tray.append(slot);
  }
}

const panZoom = new PanZoom(boardSvg, boardLayer, (x, y) =>
  onCellClick(pixelToHex(x, y, HEX_SIZE)),
);

// ---------------------------------------------------------------------------
// Game flow

/** The position on screen: the explored line, a step of a saved game, or the game being played. */
function shownState(): GameState {
  if (explore) return explore.at.state;
  return review ? review.states[review.index] : game;
}

/** True when clicking the board makes moves: while playing (on your turn) or exploring. */
const canMove = (): boolean => explore !== null || (!review && !thinking && !isComputerTurn());

/** True when explore mode is on offer: from a saved game, or when playing the computer. */
const canExplore = (): boolean => review !== null || computer !== null;

/**
 * True when the engine scores the position on screen and the evaluation bar shows: in
 * explore mode, and while stepping through a saved game, each if its own evaluation is
 * switched on. A game being played is not scored.
 */
const scoring = (): boolean => (explore ? exploreEvaluation : (review?.evaluation ?? false));

function showHome(): void {
  stopThinking();
  review = null;
  explore = null;
  selection = null;
  toastBox.classList.remove('raised');
  homeScreen.hidden = false;
  gameScreen.hidden = true;
  continueButton.hidden = !hasGame;
}

function continueGame(): void {
  showGame();
  if (viewFramedForReview) fitBoard();
  computerTurn();
}

function showGame(): void {
  homeScreen.hidden = true;
  gameScreen.hidden = false;
  render();
}

function startGame(state: GameState, opponent: ComputerOpponent | null): void {
  stopThinking();
  game = state;
  computer = opponent;
  hasGame = true;
  selection = null;
  review = null;
  explore = null;
  unsaved = false;
  showGame();
  fitBoard();
  computerTurn();
}

/** Opens a saved game for stepping through, from its start and without the evaluation bar. */
function startReview(saved: SavedGame): void {
  stopThinking();
  const states = [createGame(saved.state.firstPlayer)];
  for (const move of saved.state.moves) {
    const next = applyMove(states[states.length - 1], move);
    previousStates.set(next, states[states.length - 1]);
    states.push(next);
  }
  review = {
    states,
    index: 0,
    evaluation: false,
    computer: saved.computer,
    scores: EVALUATION_DEPTHS.map(() => []),
  };
  explore = null;
  selection = null;
  showGame();
  fitBoard();
  scorePosition();
}

function stepTo(index: number): void {
  if (!review || explore) return;
  review.index = Math.min(Math.max(index, 0), review.states.length - 1);
  render();
  scorePosition();
}

function enterExplore(): void {
  if (explore || !canExplore()) return;
  const start = shownState();
  if (start.result) return;
  // In a game against the computer, its move waits until explore mode is left.
  if (!review) stopThinking();
  explore = startTree(start);
  // The saved game's evaluation is the same search, so what it has worked out carries over.
  if (review) explore.root.reports = review.scores.map((list) => list[review!.index]);
  selection = null;
  // With its evaluation switched off explore mode works nothing out, so a search under way stops.
  if (!scoring()) engine.cancel();
  render();
  scorePosition();
}

/** Leaves explore mode, back to the position it was entered from. */
function exitExplore(): void {
  if (!explore) return;
  const reports = explore.root.reports;
  explore = null;
  selection = null;
  // Whatever the engine was still working out for explore mode is no longer wanted.
  engine.cancel();
  // Keep what was worked out for the starting position while exploring.
  if (review) {
    const index = review.index;
    reports.forEach((report, setting) => {
      if (report?.done) review!.scores[setting][index] = report;
    });
  }
  render();
  if (review) scorePosition();
  else computerTurn();
}

/** Sets which option of a group of radio buttons in a form is chosen. */
function setChoice(form: HTMLFormElement, name: string, value: string): void {
  (form.elements.namedItem(name) as RadioNodeList).value = value;
}

/** In the "Play from here" dialog, the computer's settings show only when it is the opponent. */
function showPlayChoices(): void {
  const againstPerson = new FormData(playForm).get('opponent') !== 'computer';
  byId('play-colour').hidden = againstPerson;
  byId('play-level').hidden = againstPerson;
}

/**
 * Starts a game from the position on screen, against another person or the computer.
 * From a saved game it replaces the game being played; from explore mode in a game
 * against the computer, that game carries on along the moves that were tried.
 */
async function playFromHere(): Promise<void> {
  if (!review && !explore) return;
  const state = shownState();
  if (state.result) return;
  const explored = explore !== null && movesTried(explore) > 0;
  if (!review && !explored) return;

  // The dialog starts from the opponent the game had; otherwise you play the side to move.
  const before = review ? review.computer : computer;
  setChoice(playForm, 'opponent', before ? 'computer' : 'person');
  setChoice(playForm, 'colour', before ? otherPlayer(before.plays) : state.turn);
  setChoice(playForm, 'level', before?.level ?? 'medium');
  showPlayChoices();
  playWarning.hidden = !review || !unsaved;
  playTurn.textContent = `${NAMES[state.turn]} is to move.`;
  if ((await ask(playDialog)) !== 'start') return;

  const form = new FormData(playForm);
  const level = form.get('level');
  const opponent: ComputerOpponent | null =
    form.get('opponent') === 'computer'
      ? { plays: form.get('colour') === 'black' ? 'red' : 'black', level: isLevel(level) ? level : 'medium' }
      : null;
  if (review) {
    startGame(state, opponent);
    // Moves tried in explore mode exist nowhere else, so they count as unsaved.
    unsaved = explored;
    return;
  }
  engine.cancel();
  game = state;
  computer = opponent;
  explore = null;
  selection = null;
  unsaved = true;
  render();
  computerTurn();
}

interface ScoreStore {
  get(): EngineInfo | undefined;
  set(info: EngineInfo): void;
}

/**
 * Where the engine's report on the position now on screen is kept: null for a position
 * of a game being played, which is not scored.
 */
function scoreStore(): ScoreStore | null {
  const setting = depthSetting;
  if (explore) {
    const reports = explore.at.reports;
    return { get: () => reports[setting], set: (info) => void (reports[setting] = info) };
  }
  if (!review) return null;
  const scores = review.scores[setting];
  const slot = review.index;
  return { get: () => scores[slot], set: (info) => void (scores[slot] = info) };
}

/** How many turns ahead the engine looks at a position, at the depth setting chosen. */
function targetDepth(state: GameState): number {
  const depths = EVALUATION_DEPTHS[depthSetting];
  return phaseOf(state) === 'placement' ? depths.placing : depths.moving;
}

/**
 * Asks the engine to evaluate the position on screen, unless it already has. A saved game
 * and explore mode ask for exactly the same search (a set look-ahead, the best moves
 * ranked, nothing remembered from earlier searches), so they give a position the same score.
 */
function scorePosition(): void {
  const store = scoreStore();
  if (!scoring() || !store) return;
  const forReview = review;
  const explored = explore;
  const state = shownState();
  if (state.result || store.get()?.done) {
    engine.cancel();
    return;
  }
  const limits: EngineLimits = {
    maxDepth: targetDepth(state),
    timeMs: EVALUATION_LIMIT_MS,
    lines: SUGGESTED_MOVES,
    forcing: true,
    fresh: true,
  };
  // A report left unfinished stays on screen until the new search has looked as far ahead.
  const earlier = store.get();
  engine.request(state, limits, (info) => {
    if (review !== forReview || explore !== explored) return;
    if (!info.done && earlier && info.depth < earlier.depth) return;
    store.set(info);
    if (shownState() !== state) return;
    // In explore mode the report also changes the suggestions drawn on the board.
    if (explored) render();
    else renderScore();
  });
}

/** Switches the evaluation bar of the saved game on screen on or off. */
function setEvaluation(show: boolean): void {
  if (!review) return;
  review.evaluation = show;
  // Switched off, nothing is scored while stepping, so a search under way is dropped.
  if (!scoring()) engine.cancel();
  render();
  scorePosition();
}

/** Switches explore mode's evaluation bar and best moves on or off. */
function setExploreEvaluation(show: boolean): void {
  exploreEvaluation = show;
  // Switched off, nothing is worked out in explore mode, so a search under way is dropped.
  if (explore && !show) engine.cancel();
  render();
  scorePosition();
}

/** Changes how far ahead the engine looks, and evaluates the position on screen at that depth. */
function setDepth(index: number): void {
  if (index === depthSetting) return;
  depthSetting = index;
  engine.cancel();
  render();
  scorePosition();
}

interface Suggestions {
  lines: EngineLine[];
  /** The table entry for each move, such as "E5" or "R3-E2". */
  rows: string[];
  /** The cells those moves use, by cell key. */
  cells: Set<string>;
}

/** The engine's best next moves for the position being explored, with their labels. */
function suggestions(): Suggestions | null {
  if (!explore || !exploreEvaluation || shownState().result) return null;
  const seen = new Set<string>();
  // Two moves that differ only in which group stays would get the same labels.
  const lines = (scoreStore()?.get()?.lines ?? []).filter(({ move }) => {
    const name = move.type === 'place' ? hexKey(move.to) : `${hexKey(move.from)}>${hexKey(move.to)}`;
    return !seen.has(name) && seen.add(name);
  });
  if (lines.length === 0) return null;
  const labels = cellLabels(shownState());
  const cells = new Set<string>();
  for (const { move } of lines) {
    if (move.type === 'move') cells.add(hexKey(move.from));
    cells.add(hexKey(move.to));
  }
  return { lines, rows: lines.map((line) => moveLabel(line.move, labels)), cells };
}

const isComputerTurn = (): boolean =>
  computer !== null && !game.result && game.turn === computer.plays;

/** Lets the computer move if it is its turn in the game being played. */
function computerTurn(): void {
  if (review || explore || thinking || !computer || !isComputerTurn()) return;
  thinking = true;
  const ticket = ++thinkingTicket;
  const started = performance.now();
  render();
  engine.request(game, LEVEL_LIMITS[computer.level], (info) => {
    if (!info.done || ticket !== thinkingTicket) return;
    window.setTimeout(() => {
      if (ticket !== thinkingTicket) return;
      thinking = false;
      if (info.best) commit(info.best);
      else render();
    }, Math.max(0, MIN_THINKING_MS - (performance.now() - started)));
  });
}

function stopThinking(): void {
  thinkingTicket++;
  thinking = false;
  engine.cancel();
}

function commit(move: Move): void {
  const current = shownState();
  let next: GameState;
  try {
    next = applyMove(current, move);
  } catch (error) {
    if (!(error instanceof IllegalMoveError)) throw error;
    toast(error.message, true);
    return;
  }
  previousStates.set(next, current);
  selection = null;
  if (explore) {
    playMove(explore, next);
    render();
    scorePosition();
    return;
  }
  game = next;
  unsaved = true;
  render();
  computerTurn();
}

/** How many of the moves played so far were made by a person. */
function ownMoves(): number {
  if (!computer) return game.moves.length;
  const half = game.moves.length / 2;
  return computer.plays === game.firstPlayer ? Math.floor(half) : Math.ceil(half);
}

function undo(): void {
  if (selection) {
    selection = null;
    render();
    return;
  }
  if (explore) {
    if (!undoMove(explore)) return;
    render();
    scorePosition();
    return;
  }
  if (review || ownMoves() === 0) return;
  stopThinking();
  let count = game.moves.length - 1;
  // Against the computer, its reply is taken back too, so that it is your turn again.
  const computerMovesAfter = (moves: number): boolean =>
    computer !== null && (moves % 2 === 0) === (computer.plays === game.firstPlayer);
  while (count > 0 && computerMovesAfter(count)) count--;
  game = replay(game.firstPlayer, game.moves.slice(0, count));
  unsaved = true;
  render();
  computerTurn();
}

/** In explore mode: plays again the move most recently taken back from the position on screen. */
function redo(): void {
  if (!explore) return;
  selection = null;
  if (redoMove(explore)) scorePosition();
  render();
}

const needsChoice = (sel: Selection): boolean => sel.lift.largest.length > 1 && sel.keep === null;

function keptGroup(sel: Selection): readonly Hex[] | null {
  if (sel.lift.largest.length === 1) return sel.lift.largest[0];
  const keep = sel.keep;
  if (!keep) return null;
  const keepKey = hexKey(keep);
  return sel.lift.largest.find((group) => group.some((c) => hexKey(c) === keepKey)) ?? null;
}

/** Pieces that will be removed from the game if the picked-up piece is put down. */
function doomedKeys(sel: Selection): Set<string> {
  const kept = keptGroup(sel);
  const safe = new Set((kept ? [kept] : sel.lift.largest).flat().map(hexKey));
  const doomed = new Set<string>();
  for (const key of shownState().board.keys()) {
    if (!safe.has(key) && key !== hexKey(sel.from)) doomed.add(key);
  }
  return doomed;
}

/** The spots where the player to move may put a piece right now. */
function currentTargets(): Hex[] {
  const state = shownState();
  if (state.result || !canMove()) return [];
  if (phaseOf(state) === 'placement') return placementTargets(state);
  if (!selection || needsChoice(selection)) return [];
  return destinationTargets(state, selection.from, selection.keep ?? undefined);
}

/** Why a piece cannot be placed on an empty cell that is not a legal spot. */
function placementProblem(state: GameState, cell: Hex): string {
  if (state.board.size === 0) return 'Place the first piece on the outlined spot.';
  const touchesOwn = neighborsOf(cell).some((n) => state.board.get(hexKey(n)) === state.turn);
  if (state.moves.length === 2 && touchesOwn) {
    return 'Your second piece may not touch your first piece.';
  }
  return 'A piece must touch a piece already on the board.';
}

function pickUp(cell: Hex): void {
  selection = { from: cell, lift: analyzeLift(shownState(), cell), keep: null };
  render();
}

function onCellClick(cell: Hex): void {
  const state = shownState();
  if (state.result || !canMove()) return;
  const key = hexKey(cell);
  const isTarget = currentTargets().some((t) => hexKey(t) === key);

  // With the outlines hidden, a click on a spot that is not allowed explains why.
  const explain = !showSpots && !isTarget && !state.board.has(key);

  if (phaseOf(state) === 'placement') {
    if (isTarget) commit({ type: 'place', to: cell });
    else if (explain) toast(placementProblem(state, cell));
    return;
  }

  const ownPiece = state.board.get(key) === state.turn;
  if (!selection) {
    if (ownPiece) pickUp(cell);
    return;
  }
  if (key === hexKey(selection.from)) {
    selection = null;
    render();
    return;
  }
  if (needsChoice(selection)) {
    if (selection.lift.largest.some((group) => group.some((c) => hexKey(c) === key))) {
      selection.keep = cell;
      render();
    }
    return;
  }
  if (isTarget) {
    const { from, keep } = selection;
    commit(keep ? { type: 'move', from, to: cell, keep } : { type: 'move', from, to: cell });
  } else if (ownPiece) {
    pickUp(cell);
  } else if (explain) {
    toast('The piece must touch a piece that stays on the board.');
  }
}

// ---------------------------------------------------------------------------
// Rendering

function resultText(result: Result): string {
  if (result.kind === 'draw') return 'Draw — both players have fewer than 6 pieces.';
  const winner = NAMES[result.winner];
  if (result.reason === 'shape') return `${winner} wins with a ${result.shape}!`;
  return `${winner} wins — ${NAMES[otherPlayer(result.winner)]} has fewer than 6 pieces.`;
}

/** Describes the move that led to the position shown while stepping through a saved game. */
function moveText({ states, index }: Review): string {
  const state = states[index];
  if (index === 0) {
    if (states.length === 1) return 'This saved game has no moves yet.';
    return `Start of the game. ${NAMES[state.turn]} places first.`;
  }
  const before = states[index - 1];
  const who = NAMES[before.turn];
  let text = `${who} placed a piece.`;
  if (state.moves[index - 1].type === 'move') {
    text = `${who} moved a piece.`;
    const removed = before.board.size - state.board.size;
    if (removed > 0) {
      text += ` ${removed} faded ${removed === 1 ? 'piece was' : 'pieces were'} removed.`;
    }
  }
  return state.result ? `${text} ${resultText(state.result)}` : text;
}

function statusText(): string {
  if (review && !explore) return moveText(review);
  const state = shownState();
  if (state.result) return resultText(state.result);
  if (!review && !explore && isComputerTurn()) return `${NAMES[state.turn]} (computer) is thinking…`;
  const who = NAMES[state.turn];
  if (phaseOf(state) === 'placement') {
    if (state.moves.length === 2) return `${who}: place a piece. It may not touch your first piece.`;
    return `${who}: place a piece.`;
  }
  if (!selection) return `${who}: pick up one of your pieces.`;
  if (needsChoice(selection)) {
    return `${who}: the board splits into equal groups. Click the group that should stay.`;
  }
  const removed = doomedKeys(selection).size;
  const where = showSpots
    ? `${who}: put the piece down on a highlighted spot.`
    : `${who}: put the piece down in a new spot.`;
  if (removed === 0) return where;
  return `${where} ${removed} faded ${removed === 1 ? 'piece' : 'pieces'} will be removed.`;
}

function phaseText(): string {
  if (explore) {
    const tried = movesTried(explore);
    return tried === 0 ? 'Explore mode' : `Explore mode · ${tried} ${tried === 1 ? 'move' : 'moves'} tried`;
  }
  if (review) {
    if (review.index === 0) return 'Saved game · Start';
    return `Saved game · Move ${review.index} of ${review.states.length - 1}`;
  }
  if (game.result) return 'Game over';
  return phaseOf(game) === 'placement' ? 'Phase 1 · Placing pieces' : 'Phase 2 · Moving pieces';
}

function renderPanels(): void {
  const state = shownState();
  const result = state.result;
  for (const player of PLAYERS) {
    const inHand = state.reserve[player];
    const onBoard = countPieces(state.board, player);
    const removed = PIECES_PER_PLAYER - inHand - onBoard;
    byId(`${player}-hand`).textContent = String(inHand);
    byId(`${player}-board`).textContent = String(onBoard);
    byId(`${player}-removed`).textContent = String(removed);
    byId(`${player}-removed-wrap`).hidden = removed === 0;
    TRAYS[player].forEach((slot, i) => slot.classList.toggle('used', i >= inHand));
    const isComputer = !review && computer?.plays === player;
    byId(`${player}-name`).textContent = isComputer ? `${NAMES[player]} (computer)` : NAMES[player];

    const toMove = !result && state.turn === player;
    const winner = result?.kind === 'win' && result.winner === player;
    const card = byId(`card-${player}`);
    card.classList.toggle('active', toMove);
    card.classList.toggle('winner', winner);
    const badge = byId(`${player}-badge`);
    badge.hidden = !toMove && !winner;
    badge.textContent = winner ? 'Winner' : 'To move';
  }
  phaseLabel.textContent = phaseText();
  statusLabel.textContent = statusText();
  statusLabel.classList.toggle('over', result !== null);
  cancelButton.hidden = selection === null;

  // Which controls there are depends on the mode: playing, stepping through a saved
  // game, or exploring.
  const stepping = review !== null && !explore;
  const playing = !review && !explore;
  const tried = explore ? movesTried(explore) : 0;
  for (const id of ['btn-save', 'btn-load', 'btn-new']) byId(id).hidden = !playing;
  // Explore mode has its own Undo and Redo, under the board.
  undoButton.hidden = !playing;
  undoButton.disabled = selection === null && ownMoves() === 0;
  exploreButton.hidden = explore !== null || !canExplore();
  exploreButton.disabled = result !== null;
  byId('btn-exit-explore').hidden = !explore;
  playHereButton.hidden = playing;
  // From a game being played there is nothing to carry on from until a move has been tried.
  playHereButton.disabled = result !== null || (!review && tried === 0);
  byId('eval').hidden = !scoring();
  // In explore mode the bar always shows, so there is nothing to switch.
  byId('evaluation-switch').hidden = !stepping;
  evaluationSwitch.checked = review?.evaluation ?? false;
  // Explore mode's own switch is on view wherever explore mode can be entered, and inside it.
  byId('explore-evaluation-switch').hidden = !canExplore();
  showLabelsToggle.checked = labelling();
  showLabelsToggle.disabled = labelsForced();
  byId('show-labels-switch').classList.toggle('locked', labelsForced());
  exploreEvaluationSwitch.checked = exploreEvaluation;
  byId('stepper').hidden = !stepping;
  byId('history').hidden = !explore;
  if (explore) {
    // How far along the line being looked at: moves tried so far, of those that Redo would reach.
    historyCounter.textContent = `${tried} / ${tried + movesAhead(explore)}`;
    historyUndo.disabled = selection === null && !canUndo(explore);
    historyRedo.disabled = !canRedo(explore);
  }
  gameScreen.classList.toggle('exploring', explore !== null);
  toastBox.classList.toggle('raised', !playing);
  if (review && stepping) {
    const last = review.states.length - 1;
    stepCounter.textContent = `${review.index} / ${last}`;
    stepButtons.first.disabled = stepButtons.back.disabled = review.index === 0;
    stepButtons.forward.disabled = stepButtons.last.disabled = review.index === last;
  }
  // The depth panel goes with the evaluation bar: it is there only while positions are
  // being evaluated. It is the same panel with a saved game and in explore mode, and the
  // depth chosen in one stays in the other.
  depthPanel.hidden = !scoring();
  depthExplained.textContent = `Looks ${turns(targetDepth(state))} ahead`;
  depthButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === depthSetting)));
  renderScore();
  renderMovesPanel();
}

/** The table of the engine's best next moves, shown beside the board in explore mode. */
function renderMovesPanel(): void {
  const shown = explore !== null && exploreEvaluation;
  movesPanel.hidden = !shown;
  engineStatus.hidden = !shown;
  // Messages appear above whatever is under the board.
  toastBox.classList.toggle('lifted', shown);
  if (!explore || !exploreEvaluation) return;
  const state = explore.at.state;
  const info = scoreStore()?.get();
  const suggested = suggestions();
  movesTitle.textContent = `Best moves for ${NAMES[state.turn]}`;
  movesRows.replaceChildren(
    ...(suggested?.lines ?? []).map((line, i) => {
      const row = document.createElement('tr');
      const label = document.createElement('td');
      const score = document.createElement('td');
      label.textContent = suggested!.rows[i];
      score.textContent = scoreText(line);
      row.append(label, score);
      return row;
    }),
  );
  // Until the engine has finished at the look-ahead setting chosen (or has proved a win),
  // the moves listed may still change, and the panel under the board says so.
  const busy = !state.result && !info?.done;
  movesPanel.classList.toggle('busy', busy);
  engineStatus.classList.toggle('busy', busy);
  if (busy) engineStatusText.textContent = 'Engine calculating best moves…';
  else engineStatusText.textContent = state.result ? 'The game is over.' : 'Best moves ready.';
  const winner = info?.mate ? NAMES[info.mate > 0 ? 'red' : 'black'] : null;
  if (state.result) movesNote.textContent = 'The game is over.';
  else if (info?.done && winner) movesNote.textContent = `${winner} can force a win.`;
  else if (info?.done) movesNote.textContent = `Looked ${lookedAhead(info, state)}.`;
  else {
    const soFar = suggested && info ? `${info.depth} of ` : '';
    movesNote.textContent = `Thinking… ${soFar}${turns(targetDepth(state))} ahead${soFar ? ' so far' : ''}.`;
  }
}

const turns = (count: number): string => `${count} ${count === 1 ? 'turn' : 'turns'}`;

/** How far a finished evaluation looked, saying so if the time limit stopped it short. */
function lookedAhead(info: EngineInfo, state: GameState): string {
  const target = targetDepth(state);
  if (info.depth >= target) return `${turns(info.depth)} ahead`;
  return `${info.depth} of ${turns(target)} ahead (stopped by the time limit)`;
}

/** The engine's score as text: "+1.3" when red is ahead, "-M2" when black wins in two moves. */
function scoreText(info: { score: number; mate: number | null }): string {
  if (info.mate !== null) return `${info.mate > 0 ? '+' : '−'}M${Math.abs(info.mate)}`;
  const value = (Math.abs(info.score) / 100).toFixed(1);
  if (value === '0.0') return '0.0';
  return `${info.score > 0 ? '+' : '−'}${value}`;
}

function scoreNote(info: EngineInfo, state: GameState): string {
  const depth = info.done ? `looked ${lookedAhead(info, state)}` : 'thinking…';
  if (info.mate !== null) {
    const moves = Math.abs(info.mate);
    return `${NAMES[info.mate > 0 ? 'red' : 'black']} can force a win in ${moves} ${moves === 1 ? 'move' : 'moves'}`;
  }
  const size = Math.abs(info.score);
  if (size < 30) return `About even · ${depth}`;
  const leader = NAMES[info.score > 0 ? 'red' : 'black'];
  const lead = size < 150 ? 'is slightly ahead' : size < 400 ? 'is ahead' : 'is winning';
  return `${leader} ${lead} · ${depth}`;
}

/** Shows the engine's score for the position on screen. */
function renderScore(): void {
  const result = shownState().result;
  const info = scoreStore()?.get();
  // "Thinking", in the depth panel, for as long as a saved game's position is being worked out.
  const thinkingNow = review !== null && !explore && scoring() && !result && !info?.done;
  depthThinking.classList.toggle('idle', !thinkingNow);
  depthThinking.setAttribute('aria-hidden', String(!thinkingNow));
  if (!scoring()) return;
  let share = 0.5;
  if (result) {
    share = result.kind === 'draw' ? 0.5 : result.winner === 'red' ? 1 : 0;
    evalScore.textContent = result.kind === 'draw' ? 'Draw' : result.winner === 'red' ? 'Red' : 'Black';
    evalNote.textContent = result.kind === 'draw' ? 'The game is over' : 'won the game';
  } else if (info) {
    share = info.mate !== null ? (info.mate > 0 ? 1 : 0) : 1 / (1 + Math.exp(-info.score / 100));
    evalScore.textContent = scoreText(info);
    evalNote.textContent = scoreNote(info, shownState());
  } else {
    evalScore.textContent = '…';
    evalNote.textContent = 'Engine is thinking…';
  }
  evalFill.style.width = `${(100 * share).toFixed(1)}%`;
}

function hexElement(cell: Hex, className: string, points: string): SVGPolygonElement {
  const polygon = document.createElementNS(SVG_NS, 'polygon');
  const { x, y } = hexToPixel(cell, HEX_SIZE);
  polygon.setAttribute('points', points);
  polygon.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
  polygon.setAttribute('class', className);
  return polygon;
}

/** The position before the last move of a position, worked out once for each. */
const previousStates = new WeakMap<GameState, GameState>();

function stateBefore(state: GameState): GameState | null {
  if (state.moves.length === 0) return null;
  let before = previousStates.get(state);
  if (!before) {
    before = replay(state.firstPlayer, state.moves.slice(0, -1));
    previousStates.set(state, before);
  }
  return before;
}

/**
 * What the last move left behind, if it moved a piece: an outline where the piece came
 * from, and, faded, the pieces the move removed. Shown in every mode.
 */
function moveTraces(state: GameState): SVGElement[] {
  const move = state.moves[state.moves.length - 1];
  const before = move?.type === 'move' ? stateBefore(state) : null;
  if (move?.type !== 'move' || !before) return [];
  const fromKey = hexKey(move.from);
  const traces: SVGElement[] = [];
  for (const [key, player] of before.board) {
    if (key === fromKey) {
      traces.push(hexElement(move.from, `piece ${player} origin`, PIECE_POINTS));
    } else if (!state.board.has(key)) {
      traces.push(hexElement(parseHexKey(key), `piece ${player} doomed`, PIECE_POINTS));
    }
  }
  return traces;
}

function renderBoard(): void {
  const state = shownState();
  const result = state.result;
  // Nothing on the board invites a click while stepping or on the computer's turn.
  const interactive = canMove();
  const moving = interactive && !result && phaseOf(state) === 'movement';
  const choosing = selection !== null && needsChoice(selection);
  const liftedKey = selection ? hexKey(selection.from) : null;
  const doomed = selection ? doomedKeys(selection) : new Set<string>();
  const winCells = new Set(
    result?.kind === 'win' && result.reason === 'shape' ? result.cells.map(hexKey) : [],
  );
  const lastMove = state.moves[state.moves.length - 1];
  const lastKey = lastMove ? hexKey(lastMove.to) : null;
  // Suggested moves are hidden while a piece is picked up, to keep its landing spots clear.
  const hints = selection ? null : (suggestions()?.cells ?? null);
  const labels = labelling() ? cellLabels(state) : null;

  const targets: SVGElement[] = [];
  // The last move's traces give way while a piece is picked up, which has markings of its own.
  const pieces: SVGElement[] = selection ? [] : moveTraces(state);
  const outlined: SVGElement[] = [];

  // The single starting spot is always outlined: there is nothing else to click on.
  const landing = currentTargets();
  if (interactive && (showSpots || state.board.size === 0)) {
    for (const cell of landing) {
      targets.push(hexElement(cell, `target ${state.turn}`, TARGET_POINTS));
    }
  }
  // The open cells that are labelled: all of them, or, with a piece picked up, the ones
  // it can go to. Those not outlined above as spots to click get a plain outline.
  const landingKeys = new Set(landing.map(hexKey));
  const open = [...(labels ?? [])].filter(
    ([key]) => !state.board.has(key) && (!selection || landingKeys.has(key)),
  );
  if (showSpots && targets.length === 0) {
    for (const [key] of open) {
      if (!hints?.has(key)) targets.push(hexElement(parseHexKey(key), 'target plain', TARGET_POINTS));
    }
  }
  const labelElement = (key: string, label: string): SVGElement => {
    const text = document.createElementNS(SVG_NS, 'text');
    const { x, y } = hexToPixel(parseHexKey(key), HEX_SIZE);
    text.setAttribute('x', x.toFixed(2));
    text.setAttribute('y', y.toFixed(2));
    text.setAttribute('class', state.board.has(key) ? 'cell-label on-piece' : 'cell-label');
    text.textContent = label;
    return text;
  };

  for (const [key, player] of state.board) {
    const classes = ['piece', player];
    let onTop = false;
    if (key === liftedKey) {
      classes.push('lifted');
    } else if (doomed.has(key)) {
      classes.push('doomed');
    } else if (choosing) {
      classes.push('choice');
      onTop = true;
    } else if (winCells.has(key)) {
      classes.push('win');
      onTop = true;
    } else if (hints?.has(key)) {
      classes.push('hinted');
      onTop = true;
    }
    if (moving && !choosing && player === state.turn && key !== liftedKey) {
      classes.push('selectable');
    }
    const cell = parseHexKey(key);
    const group = onTop ? outlined : pieces;
    group.push(hexElement(cell, classes.join(' '), PIECE_POINTS));

    if (key === lastKey && !selection) {
      // The dot that marks the last move sits under the label, if the piece has one.
      const labelled = labels?.has(key) ?? false;
      const marker = document.createElementNS(SVG_NS, 'circle');
      const { x, y } = hexToPixel(cell, HEX_SIZE);
      marker.setAttribute('cx', x.toFixed(2));
      marker.setAttribute('cy', (y + (labelled ? 14 : 0)).toFixed(2));
      marker.setAttribute('r', labelled ? '3' : '5');
      marker.setAttribute('class', 'marker');
      outlined.push(marker);
    }
  }

  // An empty cell that a suggested move uses is drawn as a grey cell bordered in the
  // colour of the piece that would go there.
  for (const key of hints ?? []) {
    if (!state.board.has(key)) outlined.push(hexElement(parseHexKey(key), `hint ${state.turn}`, HINT_POINTS));
  }
  for (const [key, label] of labels ?? []) {
    if (state.board.has(key)) outlined.push(labelElement(key, label));
  }
  for (const [key, label] of open) outlined.push(labelElement(key, label));

  // Outlined pieces are drawn last so their borders are not covered by neighbours.
  boardLayer.replaceChildren(...targets, ...pieces, ...outlined);
}

function render(): void {
  renderPanels();
  renderBoard();
}

function fitBoard(): void {
  // For a saved game the view covers every cell used during the game, so that
  // stepping through the moves never runs off the screen.
  const shown = shownState();
  const keys = review ? review.states.flatMap((state) => [...state.board.keys()]) : [];
  // Pieces the last move removed are still drawn, faded, so they count too.
  const lastMove = shown.moves[shown.moves.length - 1];
  if (lastMove?.type === 'move') keys.push(...(stateBefore(shown)?.board.keys() ?? []));
  const cells = [...new Set([...keys, ...shown.board.keys()])]
    .map(parseHexKey)
    .concat(currentTargets());
  if (cells.length === 0) cells.push({ q: 0, r: 0 });
  viewFramedForReview = review !== null;
  // Wide enough that the ring of empty spots around the board is visible too.
  const margin = HEX_SIZE * 2.7;
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const cell of cells) {
    const { x, y } = hexToPixel(cell, HEX_SIZE);
    bounds.minX = Math.min(bounds.minX, x - margin);
    bounds.minY = Math.min(bounds.minY, y - margin);
    bounds.maxX = Math.max(bounds.maxX, x + margin);
    bounds.maxY = Math.max(bounds.maxY, y + margin);
  }
  panZoom.fit(bounds);
}

let toastTimer = 0;

function toast(message: string, isError = false): void {
  toastBox.textContent = message;
  toastBox.classList.toggle('error', isError);
  toastBox.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastBox.hidden = true;
  }, isError ? 6000 : 3000);
}

// ---------------------------------------------------------------------------
// New game, save and load

/** Shows a modal dialog and resolves with the value of the button that closed it. */
function ask(dialog: HTMLDialogElement): Promise<string> {
  return new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
    dialog.showModal();
  });
}

async function newGame(): Promise<void> {
  newWarning.hidden = !unsaved;
  const choice = await ask(newDialog);
  if (choice === 'red' || choice === 'black') startGame(createGame(choice), null);
}

async function newComputerGame(): Promise<void> {
  computerWarning.hidden = !unsaved;
  if ((await ask(computerDialog)) !== 'start') return;
  const form = new FormData(computerForm);
  const you: Player = form.get('colour') === 'black' ? 'black' : 'red';
  const level = form.get('level');
  const opponent: ComputerOpponent = {
    plays: otherPlayer(you),
    level: isLevel(level) ? level : 'medium',
  };
  startGame(createGame(form.get('first') === 'computer' ? opponent.plays : you), opponent);
}

function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

interface SaveFileHandle {
  name: string;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<SaveFileHandle>;

async function saveGame(): Promise<void> {
  const text = serializeGame(game, computer);
  let fileName = saveFileName();
  let written = false;

  // Chromium browsers can show a real "Save as" dialog; others download the file.
  const picker = (window as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(window, {
        suggestedName: fileName,
        types: [{ description: 'Six saved game', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      fileName = handle.name;
      written = true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  if (!written) download(fileName, text);
  unsaved = false;
  toast(`Game saved as ${fileName}`);
}

async function loadFile(file: File): Promise<void> {
  let loaded: SavedGame;
  try {
    if (file.size > MAX_SAVE_BYTES) throw new Error('The file is too large to be a saved game.');
    loaded = parseSave(await file.text());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    toast(`Could not load ${file.name}. ${reason}`, true);
    return;
  }
  // Opening a file leaves the game being played untouched until "Play from here" is
  // pressed, so there is nothing to confirm yet.
  startReview(loaded);
  toast(`Loaded ${file.name}. Step through it, explore, or press Play from here.`);
}

// ---------------------------------------------------------------------------
// Wiring

const onClick = (id: string, handler: () => void): void =>
  byId(id).addEventListener('click', handler);

onClick('home-continue', continueGame);
onClick('home-new', () => void newGame());
onClick('home-computer', () => void newComputerGame());
onClick('home-load', () => fileInput.click());
onClick('brand-home', showHome);
onClick('btn-home', showHome);
// "New game" starts the same kind of game as the one being played.
onClick('btn-new', () => void (computer ? newComputerGame() : newGame()));
onClick('btn-save', () => void saveGame());
onClick('btn-load', () => fileInput.click());
onClick('step-first', () => stepTo(0));
onClick('step-back', () => stepTo((review?.index ?? 0) - 1));
onClick('step-forward', () => stepTo((review?.index ?? 0) + 1));
onClick('step-last', () => stepTo(Infinity));
onClick('btn-explore', enterExplore);
onClick('btn-exit-explore', exitExplore);
onClick('btn-play-here', () => void playFromHere());
onClick('btn-undo', undo);
onClick('history-undo', undo);
onClick('history-redo', redo);
onClick('btn-cancel', undo);
onClick('zoom-in', () => panZoom.zoomBy(1.3));
onClick('zoom-out', () => panZoom.zoomBy(1 / 1.3));
onClick('zoom-fit', fitBoard);

showSpotsToggle.checked = showSpots;
showSpotsToggle.addEventListener('change', () => setShowSpots(showSpotsToggle.checked));
showLabelsToggle.addEventListener('change', () => {
  showLabels = showLabelsToggle.checked;
  render();
});
evaluationSwitch.addEventListener('change', () => setEvaluation(evaluationSwitch.checked));
exploreEvaluationSwitch.addEventListener('change', () =>
  setExploreEvaluation(exploreEvaluationSwitch.checked),
);
playForm.addEventListener('change', showPlayChoices);

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  // Clearing the input lets the same file be chosen again later.
  fileInput.value = '';
  if (file) void loadFile(file);
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if (review && !explore) {
    const steps = new Map([
      ['ArrowLeft', review.index - 1],
      ['ArrowRight', review.index + 1],
      ['Home', 0],
      ['End', Infinity],
    ]);
    const target = steps.get(event.key);
    if (target === undefined) return;
    event.preventDefault();
    stepTo(target);
  } else if (explore && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    if (event.key === 'ArrowLeft') undo();
    else redo();
  } else if (event.key === 'Escape' && selection) {
    selection = null;
    render();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (unsaved) event.preventDefault();
});

showHome();
