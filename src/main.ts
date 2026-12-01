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
import { labelMoves } from './hints.ts';
import type { MoveLabels } from './hints.ts';
import { PanZoom } from './panzoom.ts';
import { LEVEL_LIMITS } from './levels.ts';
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
const SHOW_SPOTS_KEY = 'six.showSpots';

/** The computer never answers faster than this, so its moves can be followed. */
const MIN_THINKING_MS = 600;
/** Analysis also looks for forced wins, which makes its "M" scores quick to find. */
const ANALYSIS_LIMITS: EngineLimits = { timeMs: 2000, forcing: true };
/** How many of the best next moves the engine ranks in explore mode. */
const SUGGESTED_MOVES = 4;
/** The choices for how long the engine may think about those moves. */
const EFFORTS = [
  { name: 'Low', timeMs: 3_000, limit: 'up to 3 seconds' },
  { name: 'Medium', timeMs: 15_000, limit: 'up to 15 seconds' },
  { name: 'High', timeMs: 60_000, limit: 'up to 1 minute' },
];

/** A piece picked up during the movement phase that has not been put down yet. */
interface Selection {
  from: Hex;
  lift: LiftAnalysis;
  /** A piece of the group chosen to stay, once the player has chosen. */
  keep: Hex | null;
}

/**
 * A saved game opened for stepping through, move by move: either to analyse it, or
 * (after "Load saved game") to choose the position to play on from.
 */
interface Review {
  /** The position after each number of moves: `states[0]` is the empty board. */
  states: GameState[];
  index: number;
  /** True for "Analyze saved game": positions are scored and explore mode is offered. */
  analysed: boolean;
  /** The computer opponent recorded in the file, kept for "Play from here". */
  computer: ComputerOpponent | null;
  /** The engine's latest report on each position, once it has been asked. */
  scores: (EngineInfo | undefined)[];
  explore: Explore | null;
}

/** Explore mode: trying out moves for both sides from a position of the analysed game. */
interface Explore {
  /** The position explore mode was entered from. */
  start: GameState;
  state: GameState;
  /** The engine's reports, by number of moves tried since `start`. */
  scores: (EngineInfo | undefined)[];
  /** The look-ahead setting (an index into EFFORTS) each report was made with. */
  efforts: number[];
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
const confirmDialog = byId<HTMLDialogElement>('confirm-dialog');
const confirmMessage = byId('confirm-message');
const confirmOk = byId('confirm-ok');
const exploreButton = byId<HTMLButtonElement>('btn-explore');
const playHereButton = byId<HTMLButtonElement>('btn-play-here');
const movesPanel = byId('moves-panel');
const movesTitle = byId('moves-title');
const movesRows = byId('moves-rows');
const movesNote = byId('moves-note');
const effortButtons = EFFORTS.map(({ name, limit }, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = name;
  button.title = `Think for ${limit} about each position`;
  button.addEventListener('click', () => setEffort(index));
  byId('effort-buttons').append(button);
  return button;
});
const toastBox = byId('toast');
const showSpotsToggle = byId<HTMLInputElement>('show-spots');
const computerDialog = byId<HTMLDialogElement>('computer-dialog');
const computerForm = byId<HTMLFormElement>('computer-form');
const computerWarning = byId('computer-warning');
const evalScore = byId('eval-score');
const evalFill = byId('eval-fill');
const evalNote = byId('eval-note');
const stepCounter = byId('step-counter');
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
/** What the next file chosen in the file dialog is for. */
let loadPurpose: 'play' | 'analysis' = 'play';
/** True while the board view is still framed for a saved game rather than the game being played. */
let viewFramedForReview = false;
/** True when the game has moves that have not been saved to a file. */
let unsaved = false;
/** How long the engine thinks in explore mode: an index into EFFORTS. */
let effort = 0;
/** Whether the spots where a piece can go are outlined on the board. */
let showSpots = readShowSpots();

// The setting is remembered between visits where the browser allows it.
function readShowSpots(): boolean {
  try {
    return localStorage.getItem(SHOW_SPOTS_KEY) !== 'off';
  } catch {
    return true;
  }
}

function setShowSpots(show: boolean): void {
  showSpots = show;
  try {
    localStorage.setItem(SHOW_SPOTS_KEY, show ? 'on' : 'off');
  } catch {
    // Without storage the setting simply lasts until the page is closed.
  }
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
  if (!review) return game;
  return review.explore ? review.explore.state : review.states[review.index];
}

/** True when clicking the board makes moves: while playing (on your turn) or exploring. */
const canMove = (): boolean =>
  review ? review.explore !== null : !thinking && !isComputerTurn();

function showHome(): void {
  stopThinking();
  review = null;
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
  unsaved = false;
  showGame();
  fitBoard();
  computerTurn();
}

/** Opens a saved game for stepping through: at its start to analyse it, at its end to play on. */
function startReview(saved: SavedGame, analysed: boolean): void {
  stopThinking();
  const states = [createGame(saved.state.firstPlayer)];
  for (const move of saved.state.moves) states.push(applyMove(states[states.length - 1], move));
  review = {
    states,
    index: analysed ? 0 : states.length - 1,
    analysed,
    computer: saved.computer,
    scores: [],
    explore: null,
  };
  selection = null;
  showGame();
  fitBoard();
  scorePosition();
}

function stepTo(index: number): void {
  if (!review || review.explore) return;
  review.index = Math.min(Math.max(index, 0), review.states.length - 1);
  render();
  scorePosition();
}

function enterExplore(): void {
  if (!review || review.explore) return;
  const start = review.states[review.index];
  // The score already worked out is shown until the engine has ranked the next moves too.
  const known = review.scores[review.index];
  review.explore = {
    start,
    state: start,
    scores: [known && { ...known, lines: [], done: false }],
    efforts: [],
  };
  selection = null;
  render();
  scorePosition();
}

/** Leaves explore mode, back to the position it was entered from. */
function exitExplore(): void {
  if (!review?.explore) return;
  // Keep the score worked out for the starting position while exploring.
  if (review.explore.scores[0]?.done) review.scores[review.index] = review.explore.scores[0];
  review.explore = null;
  selection = null;
  render();
  scorePosition();
}

/** Number of moves tried so far in explore mode. */
const exploreDepth = (explore: Explore): number =>
  explore.state.moves.length - explore.start.moves.length;

/** Starts a game from the position on screen, replacing the game being played. */
async function playFromHere(): Promise<void> {
  if (!review) return;
  const state = shownState();
  if (state.result) return;
  if (unsaved) {
    confirmMessage.textContent =
      'Play from here? The game you were playing has unsaved moves and will be discarded.';
    confirmOk.textContent = 'Play from here';
    if ((await ask(confirmDialog)) !== 'ok') return;
  }
  // Moves tried in explore mode exist nowhere else, so they count as unsaved.
  const explored = review.explore !== null && exploreDepth(review.explore) > 0;
  startGame(state, review.computer);
  unsaved = explored;
}

/** The engine's report on the position on screen, and where to store a new one. */
function scoreSlot(current: Review): { scores: (EngineInfo | undefined)[]; slot: number } {
  return current.explore
    ? { scores: current.explore.scores, slot: exploreDepth(current.explore) }
    : { scores: current.scores, slot: current.index };
}

/** Asks the engine to score the position shown while analysing, unless it already has. */
function scorePosition(): void {
  const current = review;
  if (!current || !current.analysed) return;
  const explore = current.explore;
  const state = shownState();
  const { scores, slot } = scoreSlot(current);
  // In explore mode a finished report is redone if more look-ahead has been asked for since.
  const settled = scores[slot]?.done && (!explore || explore.efforts[slot] >= effort);
  if (state.result || settled) {
    engine.cancel();
    return;
  }
  const limits = explore
    ? { ...ANALYSIS_LIMITS, timeMs: EFFORTS[effort].timeMs, lines: SUGGESTED_MOVES }
    : ANALYSIS_LIMITS;
  if (explore) explore.efforts[slot] = effort;
  // An earlier report stays on screen, marked unfinished, until the new search has
  // looked at least as far ahead; a search always starts again from one turn ahead.
  const earlier = scores[slot];
  if (earlier?.done) {
    scores[slot] = { ...earlier, done: false };
    renderPanels();
  }
  engine.request(state, limits, (info) => {
    if (review !== current || current.explore !== explore) return;
    if (!info.done && earlier && earlier.lines.length > 0 && info.depth < earlier.depth) return;
    scores[slot] = info;
    if (shownState() !== state) return;
    // In explore mode the report also changes the suggestions drawn on the board.
    if (explore) render();
    else renderScore();
  });
}

/** Changes how long the engine thinks in explore mode, and thinks again if that is longer. */
function setEffort(index: number): void {
  effort = index;
  render();
  scorePosition();
}

interface Suggestions {
  lines: EngineLine[];
  labels: MoveLabels;
}

/** The engine's best next moves for the position being explored, with their labels. */
function suggestions(): Suggestions | null {
  if (!review?.explore || shownState().result) return null;
  const { scores, slot } = scoreSlot(review);
  const seen = new Set<string>();
  // Two moves that differ only in which group stays would get the same labels.
  const lines = (scores[slot]?.lines ?? []).filter(({ move }) => {
    const name = move.type === 'place' ? hexKey(move.to) : `${hexKey(move.from)}>${hexKey(move.to)}`;
    return !seen.has(name) && seen.add(name);
  });
  if (lines.length === 0) return null;
  return { lines, labels: labelMoves(lines.map((line) => line.move)) };
}

const isComputerTurn = (): boolean =>
  computer !== null && !game.result && game.turn === computer.plays;

/** Lets the computer move if it is its turn in the game being played. */
function computerTurn(): void {
  if (review || thinking || !computer || !isComputerTurn()) return;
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
  let next: GameState;
  try {
    next = applyMove(shownState(), move);
  } catch (error) {
    if (!(error instanceof IllegalMoveError)) throw error;
    toast(error.message, true);
    return;
  }
  selection = null;
  const explore = review?.explore;
  if (explore) {
    explore.state = next;
    // Reports for moves that were taken back and replaced no longer apply.
    explore.scores.length = exploreDepth(explore);
    explore.efforts.length = exploreDepth(explore);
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
  if (review) {
    const explore = review.explore;
    if (!explore || exploreDepth(explore) === 0) return;
    explore.state = replay(explore.state.firstPlayer, explore.state.moves.slice(0, -1));
    render();
    scorePosition();
    return;
  }
  if (ownMoves() === 0) return;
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
  if (review && !review.explore) return moveText(review);
  const state = shownState();
  if (state.result) return resultText(state.result);
  if (!review && isComputerTurn()) return `${NAMES[state.turn]} (computer) is thinking…`;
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
  if (review?.explore) {
    const tried = exploreDepth(review.explore);
    return tried === 0 ? 'Explore mode' : `Explore mode · ${tried} ${tried === 1 ? 'move' : 'moves'} tried`;
  }
  if (review) {
    const mode = review.analysed ? 'Analysis' : 'Saved game';
    if (review.index === 0) return `${mode} · Start`;
    return `${mode} · Move ${review.index} of ${review.states.length - 1}`;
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
  const explore = review?.explore ?? null;
  const stepping = review !== null && !explore;
  for (const id of ['btn-save', 'btn-load', 'btn-new']) byId(id).hidden = review !== null;
  undoButton.hidden = stepping;
  undoButton.disabled =
    selection === null && (explore ? exploreDepth(explore) === 0 : ownMoves() === 0);
  exploreButton.hidden = !stepping || !review?.analysed;
  exploreButton.disabled = result !== null;
  byId('btn-exit-explore').hidden = !explore;
  playHereButton.hidden = !review;
  playHereButton.disabled = result !== null;
  byId('eval').hidden = !review?.analysed;
  byId('stepper').hidden = !stepping;
  gameScreen.classList.toggle('exploring', explore !== null);
  toastBox.classList.toggle('raised', stepping);
  if (review && stepping) {
    const last = review.states.length - 1;
    stepCounter.textContent = `${review.index} / ${last}`;
    stepButtons.first.disabled = stepButtons.back.disabled = review.index === 0;
    stepButtons.forward.disabled = stepButtons.last.disabled = review.index === last;
  }
  renderScore();
  renderMovesPanel();
}

/** The table of the engine's best next moves, shown beside the board in explore mode. */
function renderMovesPanel(): void {
  const explore = review?.explore;
  movesPanel.hidden = !explore;
  if (!review || !explore) return;
  const state = explore.state;
  const { scores, slot } = scoreSlot(review);
  const info = scores[slot];
  const suggested = suggestions();
  movesTitle.textContent = `Best moves for ${NAMES[state.turn]}`;
  effortButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === effort)));
  movesRows.replaceChildren(
    ...(suggested?.lines ?? []).map((line, i) => {
      const row = document.createElement('tr');
      const label = document.createElement('td');
      const score = document.createElement('td');
      label.textContent = suggested!.labels.rows[i];
      score.textContent = scoreText(line);
      row.append(label, score);
      return row;
    }),
  );
  const winner = info?.mate ? NAMES[info.mate > 0 ? 'red' : 'black'] : null;
  if (state.result) movesNote.textContent = 'The game is over.';
  else if (info?.done && winner) movesNote.textContent = `${winner} can force a win.`;
  else if (info?.done) movesNote.textContent = `Looked ${turns(info.depth)} ahead.`;
  else {
    const soFar = suggested && info ? ` ${turns(info.depth)} ahead so far,` : '';
    movesNote.textContent = `Thinking…${soFar} ${EFFORTS[effort].limit}.`;
  }
}

const turns = (count: number): string => `${count} ${count === 1 ? 'turn' : 'turns'}`;

/** The engine's score as text: "+1.3" when red is ahead, "-M2" when black wins in two moves. */
function scoreText(info: { score: number; mate: number | null }): string {
  if (info.mate !== null) return `${info.mate > 0 ? '+' : '−'}M${Math.abs(info.mate)}`;
  const value = (Math.abs(info.score) / 100).toFixed(1);
  if (value === '0.0') return '0.0';
  return `${info.score > 0 ? '+' : '−'}${value}`;
}

function scoreNote(info: EngineInfo): string {
  const depth = info.done ? `looked ${turns(info.depth)} ahead` : 'thinking…';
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

/** Shows the engine's score for the position on screen while analysing. */
function renderScore(): void {
  if (!review?.analysed) return;
  const result = shownState().result;
  const { scores, slot } = scoreSlot(review);
  const info = scores[slot];
  let share = 0.5;
  if (result) {
    share = result.kind === 'draw' ? 0.5 : result.winner === 'red' ? 1 : 0;
    evalScore.textContent = result.kind === 'draw' ? 'Draw' : result.winner === 'red' ? 'Red' : 'Black';
    evalNote.textContent = result.kind === 'draw' ? 'The game is over' : 'won the game';
  } else if (info) {
    share = info.mate !== null ? (info.mate > 0 ? 1 : 0) : 1 / (1 + Math.exp(-info.score / 100));
    evalScore.textContent = scoreText(info);
    evalNote.textContent = scoreNote(info);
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

/** While stepping: where the last moved piece came from, and the pieces that move removed. */
function moveTraces({ states, index }: Review): SVGElement[] {
  const state = states[index];
  const move = state.moves[index - 1];
  if (move?.type !== 'move') return [];
  const before = states[index - 1];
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
  const hints = selection ? null : (suggestions()?.labels.cells ?? null);

  const targets: SVGElement[] = [];
  const pieces: SVGElement[] = review && !review.explore ? moveTraces(review) : [];
  const outlined: SVGElement[] = [];

  // The single starting spot is always outlined: there is nothing else to click on.
  if (interactive && (showSpots || state.board.size === 0)) {
    for (const cell of currentTargets()) {
      targets.push(hexElement(cell, `target ${state.turn}`, TARGET_POINTS));
    }
  }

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

    if (key === lastKey && !selection && !hints?.has(key)) {
      const marker = document.createElementNS(SVG_NS, 'circle');
      const { x, y } = hexToPixel(cell, HEX_SIZE);
      marker.setAttribute('cx', x.toFixed(2));
      marker.setAttribute('cy', y.toFixed(2));
      marker.setAttribute('r', '5');
      marker.setAttribute('class', 'marker');
      outlined.push(marker);
    }
  }

  // Each suggested cell carries one label; an empty one is also drawn as a grey
  // cell bordered in the colour of the piece that would go there.
  for (const [key, label] of hints ?? []) {
    const cell = parseHexKey(key);
    const occupied = state.board.has(key);
    if (!occupied) outlined.push(hexElement(cell, `hint ${state.turn}`, HINT_POINTS));
    const text = document.createElementNS(SVG_NS, 'text');
    const { x, y } = hexToPixel(cell, HEX_SIZE);
    text.setAttribute('x', x.toFixed(2));
    text.setAttribute('y', y.toFixed(2));
    text.setAttribute('class', occupied ? 'hint-label on-piece' : 'hint-label');
    text.textContent = label;
    outlined.push(text);
  }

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
  const keys = review ? review.states.flatMap((state) => [...state.board.keys()]) : [];
  const cells = [...new Set([...keys, ...shownState().board.keys()])]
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
  startReview(loaded, loadPurpose === 'analysis');
  toast(
    loadPurpose === 'analysis'
      ? `Analyzing ${file.name}`
      : `Loaded ${file.name}. Step back if you like, then press Play from here.`,
  );
}

function chooseFile(purpose: 'play' | 'analysis'): void {
  loadPurpose = purpose;
  fileInput.click();
}

// ---------------------------------------------------------------------------
// Wiring

const onClick = (id: string, handler: () => void): void =>
  byId(id).addEventListener('click', handler);

onClick('home-continue', continueGame);
onClick('home-new', () => void newGame());
onClick('home-computer', () => void newComputerGame());
onClick('home-load', () => chooseFile('play'));
onClick('home-analyze', () => chooseFile('analysis'));
onClick('brand-home', showHome);
onClick('btn-home', showHome);
// "New game" starts the same kind of game as the one being played.
onClick('btn-new', () => void (computer ? newComputerGame() : newGame()));
onClick('btn-save', () => void saveGame());
onClick('btn-load', () => chooseFile('play'));
onClick('step-first', () => stepTo(0));
onClick('step-back', () => stepTo((review?.index ?? 0) - 1));
onClick('step-forward', () => stepTo((review?.index ?? 0) + 1));
onClick('step-last', () => stepTo(Infinity));
onClick('btn-explore', enterExplore);
onClick('btn-exit-explore', exitExplore);
onClick('btn-play-here', () => void playFromHere());
onClick('btn-undo', undo);
onClick('btn-cancel', undo);
onClick('zoom-in', () => panZoom.zoomBy(1.3));
onClick('zoom-out', () => panZoom.zoomBy(1 / 1.3));
onClick('zoom-fit', fitBoard);

showSpotsToggle.checked = showSpots;
showSpotsToggle.addEventListener('change', () => setShowSpots(showSpotsToggle.checked));

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  // Clearing the input lets the same file be chosen again later.
  fileInput.value = '';
  if (file) void loadFile(file);
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  if (review && !review.explore) {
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
  } else if (event.key === 'Escape' && selection) {
    selection = null;
    render();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (unsaved) event.preventDefault();
});

showHome();
