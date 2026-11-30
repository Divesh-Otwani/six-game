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
import type { EngineInfo, EngineLimits } from './engine/index.ts';
import { PanZoom } from './panzoom.ts';
import { parseSave, saveFileName, serializeGame } from './save.ts';
import type { ComputerOpponent, Level, SavedGame } from './save.ts';

const HEX_SIZE = 32;
const SVG_NS = 'http://www.w3.org/2000/svg';
const PIECE_POINTS = hexPolygonPoints(HEX_SIZE - 1.5);
const TARGET_POINTS = hexPolygonPoints(HEX_SIZE - 4);
const PLAYERS: readonly Player[] = ['red', 'black'];
const NAMES: Record<Player, string> = { red: 'Red', black: 'Black' };
const MAX_SAVE_BYTES = 1_000_000;
const SHOW_SPOTS_KEY = 'six.showSpots';

/** How long and how far ahead the computer thinks at each level. */
const LEVEL_LIMITS: Record<Level, EngineLimits> = {
  easy: { maxDepth: 1 },
  medium: { maxDepth: 3, timeMs: 2000 },
  hard: { timeMs: 3000 },
};
/** The computer never answers faster than this, so its moves can be followed. */
const MIN_THINKING_MS = 600;
const ANALYSIS_LIMITS: EngineLimits = { timeMs: 2000 };

/** A piece picked up during the movement phase that has not been put down yet. */
interface Selection {
  from: Hex;
  lift: LiftAnalysis;
  /** A piece of the group chosen to stay, once the player has chosen. */
  keep: Hex | null;
}

/** A finished or unfinished game opened for stepping through, move by move. */
interface Analysis {
  /** The position after each number of moves: `states[0]` is the empty board. */
  states: GameState[];
  index: number;
  /** The engine's latest report on each position, once it has been asked. */
  scores: (EngineInfo | undefined)[];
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

/** The game being played. It is kept while another game is open for analysis. */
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
/** Set while the game screen shows a game for analysis instead of the game being played. */
let analysis: Analysis | null = null;
/** What the next file chosen in the file dialog is for. */
let loadPurpose: 'play' | 'analysis' = 'play';
/** True while the board view is still framed for an analysed game. */
let viewFramedForAnalysis = false;
/** True when the game has moves that have not been saved to a file. */
let unsaved = false;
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

const panZoom = new PanZoom(boardSvg, boardLayer, (x, y) =>
  onCellClick(pixelToHex(x, y, HEX_SIZE)),
);

// ---------------------------------------------------------------------------
// Game flow

/** The position on screen: a step of the analysed game, or the game being played. */
const shownState = (): GameState => (analysis ? analysis.states[analysis.index] : game);

function showHome(): void {
  stopThinking();
  analysis = null;
  selection = null;
  toastBox.classList.remove('raised');
  homeScreen.hidden = false;
  gameScreen.hidden = true;
  continueButton.hidden = !hasGame;
}

function continueGame(): void {
  showGame();
  if (viewFramedForAnalysis) fitBoard();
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
  analysis = null;
  unsaved = false;
  showGame();
  fitBoard();
  computerTurn();
}

function startAnalysis(finalState: GameState): void {
  stopThinking();
  const states = [createGame(finalState.firstPlayer)];
  for (const move of finalState.moves) states.push(applyMove(states[states.length - 1], move));
  analysis = { states, index: 0, scores: [] };
  selection = null;
  showGame();
  fitBoard();
  scorePosition();
}

function stepTo(index: number): void {
  if (!analysis) return;
  analysis.index = Math.min(Math.max(index, 0), analysis.states.length - 1);
  render();
  scorePosition();
}

/** Asks the engine to score the position shown in analysis mode, unless it already has. */
function scorePosition(): void {
  const current = analysis;
  if (!current) return;
  const index = current.index;
  if (current.states[index].result || current.scores[index]?.done) {
    engine.cancel();
    return;
  }
  engine.request(current.states[index], ANALYSIS_LIMITS, (info) => {
    if (analysis !== current) return;
    current.scores[index] = info;
    if (current.index === index) renderScore();
  });
}

const isComputerTurn = (): boolean =>
  computer !== null && !game.result && game.turn === computer.plays;

/** Lets the computer move if it is its turn in the game being played. */
function computerTurn(): void {
  if (analysis || thinking || !computer || !isComputerTurn()) return;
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
  try {
    game = applyMove(game, move);
  } catch (error) {
    if (!(error instanceof IllegalMoveError)) throw error;
    toast(error.message, true);
    return;
  }
  selection = null;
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
  for (const key of game.board.keys()) {
    if (!safe.has(key) && key !== hexKey(sel.from)) doomed.add(key);
  }
  return doomed;
}

function currentTargets(): Hex[] {
  if (game.result) return [];
  if (phaseOf(game) === 'placement') return placementTargets(game);
  if (!selection || needsChoice(selection)) return [];
  return destinationTargets(game, selection.from, selection.keep ?? undefined);
}

/** Why a piece cannot be placed on an empty cell that is not a legal spot. */
function placementProblem(cell: Hex): string {
  if (game.board.size === 0) return 'Place the first piece on the outlined spot.';
  const touchesOwn = neighborsOf(cell).some((n) => game.board.get(hexKey(n)) === game.turn);
  if (game.moves.length === 2 && touchesOwn) {
    return 'Your second piece may not touch your first piece.';
  }
  return 'A piece must touch a piece already on the board.';
}

function pickUp(cell: Hex): void {
  selection = { from: cell, lift: analyzeLift(game, cell), keep: null };
  render();
}

function onCellClick(cell: Hex): void {
  if (analysis || game.result || thinking || isComputerTurn()) return;
  const key = hexKey(cell);
  const isTarget = currentTargets().some((t) => hexKey(t) === key);

  // With the outlines hidden, a click on a spot that is not allowed explains why.
  const explain = !showSpots && !isTarget && !game.board.has(key);

  if (phaseOf(game) === 'placement') {
    if (isTarget) commit({ type: 'place', to: cell });
    else if (explain) toast(placementProblem(cell));
    return;
  }

  const ownPiece = game.board.get(key) === game.turn;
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

/** Describes the move that led to the position shown in analysis mode. */
function analysisText({ states, index }: Analysis): string {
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
  if (analysis) return analysisText(analysis);
  if (game.result) return resultText(game.result);
  if (isComputerTurn()) return `${NAMES[game.turn]} (computer) is thinking…`;
  const who = NAMES[game.turn];
  if (phaseOf(game) === 'placement') {
    if (game.moves.length === 2) return `${who}: place a piece. It may not touch your first piece.`;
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
  if (analysis) {
    if (analysis.index === 0) return 'Analysis · Start';
    return `Analysis · Move ${analysis.index} of ${analysis.states.length - 1}`;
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
    const isComputer = !analysis && computer?.plays === player;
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
  undoButton.disabled = ownMoves() === 0 && selection === null;

  gameScreen.classList.toggle('analysing', analysis !== null);
  toastBox.classList.toggle('raised', analysis !== null);
  if (analysis) {
    const last = analysis.states.length - 1;
    stepCounter.textContent = `${analysis.index} / ${last}`;
    stepButtons.first.disabled = stepButtons.back.disabled = analysis.index === 0;
    stepButtons.forward.disabled = stepButtons.last.disabled = analysis.index === last;
    renderScore();
  }
}

/** The engine's score as text: "+1.3" when red is ahead, "-M2" when black wins in two moves. */
function scoreText(info: EngineInfo): string {
  if (info.mate !== null) return `${info.mate > 0 ? '+' : '−'}M${Math.abs(info.mate)}`;
  const value = (Math.abs(info.score) / 100).toFixed(1);
  if (value === '0.0') return '0.0';
  return `${info.score > 0 ? '+' : '−'}${value}`;
}

function scoreNote(info: EngineInfo): string {
  const depth = info.done ? `looked ${info.depth} turns ahead` : 'thinking…';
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

/** Shows the engine's score for the position on screen in analysis mode. */
function renderScore(): void {
  if (!analysis) return;
  const result = analysis.states[analysis.index].result;
  const info = analysis.scores[analysis.index];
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

/** In analysis mode: where the last moved piece came from, and the pieces that move removed. */
function moveTraces({ states, index }: Analysis): SVGElement[] {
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
  // Nothing on the board invites a click in analysis mode or on the computer's turn.
  const interactive = !analysis && !isComputerTurn();
  const moving = interactive && !result && phaseOf(state) === 'movement';
  const choosing = selection !== null && needsChoice(selection);
  const liftedKey = selection ? hexKey(selection.from) : null;
  const doomed = selection ? doomedKeys(selection) : new Set<string>();
  const winCells = new Set(
    result?.kind === 'win' && result.reason === 'shape' ? result.cells.map(hexKey) : [],
  );
  const lastMove = state.moves[state.moves.length - 1];
  const lastKey = lastMove ? hexKey(lastMove.to) : null;

  const targets: SVGElement[] = [];
  const pieces: SVGElement[] = analysis ? moveTraces(analysis) : [];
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
    }
    if (moving && !choosing && player === state.turn && key !== liftedKey) {
      classes.push('selectable');
    }
    const cell = parseHexKey(key);
    const group = onTop ? outlined : pieces;
    group.push(hexElement(cell, classes.join(' '), PIECE_POINTS));

    if (key === lastKey && !selection) {
      const marker = document.createElementNS(SVG_NS, 'circle');
      const { x, y } = hexToPixel(cell, HEX_SIZE);
      marker.setAttribute('cx', x.toFixed(2));
      marker.setAttribute('cy', y.toFixed(2));
      marker.setAttribute('r', '5');
      marker.setAttribute('class', 'marker');
      outlined.push(marker);
    }
  }

  // Outlined pieces are drawn last so their borders are not covered by neighbours.
  boardLayer.replaceChildren(...targets, ...pieces, ...outlined);
}

function render(): void {
  renderPanels();
  renderBoard();
}

function fitBoard(): void {
  // In analysis mode the view covers every cell used during the game, so that
  // stepping through the moves never runs off the screen.
  const cells = analysis
    ? [...new Set(analysis.states.flatMap((state) => [...state.board.keys()]))].map(parseHexKey)
    : [...game.board.keys()].map(parseHexKey).concat(currentTargets());
  if (cells.length === 0) cells.push({ q: 0, r: 0 });
  viewFramedForAnalysis = analysis !== null;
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
    level: level === 'easy' || level === 'hard' ? level : 'medium',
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
  // Analysing a file leaves the game being played untouched, so there is nothing to confirm.
  if (loadPurpose === 'analysis') {
    startAnalysis(loaded.state);
    toast(`Analyzing ${file.name}`);
    return;
  }
  if (unsaved) {
    confirmMessage.textContent = `Load ${file.name}? The current game has unsaved moves and will be discarded.`;
    if ((await ask(confirmDialog)) !== 'ok') return;
  }
  startGame(loaded.state, loaded.computer);
  toast(`Loaded ${file.name}`);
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
onClick('step-back', () => stepTo((analysis?.index ?? 0) - 1));
onClick('step-forward', () => stepTo((analysis?.index ?? 0) + 1));
onClick('step-last', () => stepTo(Infinity));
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
  if (analysis) {
    const steps = new Map([
      ['ArrowLeft', analysis.index - 1],
      ['ArrowRight', analysis.index + 1],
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
