// Forced wins, found by following forcing moves only.
//
// A critical group is five of the six cells of a winning shape held by one player, with
// the sixth cell empty. A forcing move leaves its player a critical group they could
// complete on their next turn, and leaves the opponent exactly one way to stop that:
// putting a piece on the sixth cell. The opponent must have no winning move of their own,
// and no other way out, such as discarding part of the group in the moving phase. A forced
// win is a chain of forcing moves ending in a winning move. In the moving phase the
// opponent may block with any of their pieces, and the chain has to work for every choice.
//
// Since only forcing moves are followed, this search is narrow and can look much further
// ahead than the main one. Before the main search, `analyse` uses it three ways: to find a
// forced win, to find the moves that let the opponent force a win, and to find quiet moves
// that leave forced wins the opponent cannot stop all of.

import { CELLS, DRAW, EngineBoard, LOSS, MAX_MOVES, NONE, WIN, adjacent, destinationOf } from './board.ts';

/** In the moving phase, how many different pieces to try picking up to make the same critical group. */
const PICK_UPS = 2;
/** The longest forced win looked for, in the winner's own moves. Placing is cheap; moving is not. */
const MAX_LENGTH_PLACING = 21;
const MAX_LENGTH_MOVING = 3;
/** In the moving phase, how many destinations the root analysis considers. */
const ROOT_DESTINATIONS = 20;
/** Stands for "searched completely": no forced win of any length. */
const NO_LIMIT = 1000;

export interface ForcedWin {
  /** The first move, in the board's encoding. */
  move: number;
  /** The winner's own moves until the shape is complete, counting this one. */
  length: number;
}

/** What a move threatens: the moves that would then complete a shape, and the cells they complete it on. */
interface Threat {
  /** Those whose piece can never split the board when picked up come first. */
  wins: number[];
  cells: number[];
}

/** What is known about a position for the player to move. */
interface Entry {
  /** The shortest forced win found, in own moves, or 0. */
  length: number;
  /** Its first move. */
  move: number;
  /** The longest length searched without finding one (NO_LIMIT: there is none). */
  limit: number;
}

export class ForcingSearch {
  private board!: EngineBoard;
  private deadline = Infinity;
  private timedOut = false;
  /** Whether the search began while pieces were still being placed. */
  private startedPlacing = true;
  /** Set when a line was cut off by the length limit, so a higher limit might find more. */
  private cutShort = false;
  private nodes = 0;
  /** Positions already searched, so each is only searched once. */
  private readonly table = new Map<string, Entry>();
  private readonly moveBufs: Float64Array[] = [];
  private readonly gainBufs: Int8Array[] = [];

  /** Forgets the positions searched so far. */
  clear(): void {
    this.table.clear();
  }

  /**
   * Looks for a forced win for `player`, as if it were their turn. Returns null if there
   * is none within the length limit, or if the deadline passes first.
   */
  find(board: EngineBoard, player: number, deadline: number): ForcedWin | null {
    this.board = board;
    this.deadline = deadline;
    this.timedOut = performance.now() > deadline;
    this.startedPlacing = board.placing;
    const saved = board.stm;
    board.stm = player;
    const maxLength = board.placing ? MAX_LENGTH_PLACING : MAX_LENGTH_MOVING;
    let found: ForcedWin | null = null;
    // Raising the limit one move at a time finds the shortest win first.
    for (let limit = 1; limit <= maxLength && !this.timedOut; limit++) {
      this.cutShort = false;
      const length = this.win(limit, 0);
      if (this.timedOut) break;
      if (length > 0) {
        found = { move: this.table.get(this.key())!.move, length };
        break;
      }
      // Nothing was cut off by the limit, so a higher one would find nothing more.
      if (!this.cutShort) break;
    }
    board.stm = saved;
    return found;
  }

  /**
   * Settles what it can about the moves of the player to move, before the main search,
   * and returns the moves whose outcome it proves: a positive number is a forced win in
   * that many of their own moves (counting this one), a negative number a forced win for
   * the opponent in that many of theirs. It looks for:
   *  1. a forced win for the player;
   *  2. when the opponent threatens a forced win, the moves that do not stop it;
   *  3. quiet moves that leave forced wins the opponent cannot stop all of.
   */
  analyse(board: EngineBoard, deadline: number): Map<number, number> {
    this.clear();
    this.board = board;
    const me = board.stm;
    const them = 1 - me;
    const proven = new Map<number, number>();

    const win = this.find(board, me, deadline);
    if (win) {
      // Every first move that wins as quickly is shown as a win, not just the one found.
      const quick = win.length === 1 ? board.winningMoves() : this.byDestination(0, true);
      for (const move of quick) {
        const length = win.length === 1 ? 1 : this.winStartingWith(move, win.length);
        if (this.timedOut) break;
        if (length > 0) proven.set(move, length);
      }
      proven.set(win.move, win.length);
      return proven;
    }

    // Moves that let the opponent force a win are only marked as lost: in the moving phase
    // not every move is checked, and the main search still needs to weigh the others.
    const candidates = this.rootCandidates();
    if (this.find(board, them, deadline)) {
      for (const move of candidates) {
        board.make(move);
        const theirs = board.outcome() === NONE ? this.find(board, them, deadline) : null;
        board.unmake();
        if (this.timedOut) return proven;
        if (theirs) proven.set(move, -theirs.length);
      }
    }

    for (const move of candidates) {
      if (proven.has(move)) continue;
      board.make(move);
      const length = board.outcome() === NONE ? this.unstoppable(me, deadline) : 0;
      board.unmake();
      if (this.timedOut) break;
      if (length > 0) {
        proven.set(move, length + 1);
        break;
      }
    }
    return proven;
  }

  /** The length of a forced win within `limit` moves that starts with the side to move playing `move`, or 0. */
  private winStartingWith(move: number, limit: number): number {
    const board = this.board;
    board.make(move);
    const threat = board.outcome() === NONE ? this.threat() : null;
    const length = threat ? this.answer(threat, limit, 1) : 0;
    board.unmake();
    return length;
  }

  /**
   * With the opponent to move: the length of the longest of `player`'s forced wins if
   * every reply leaves one, otherwise 0.
   */
  private unstoppable(player: number, deadline: number): number {
    const board = this.board;
    // Every reply needs checking only if there is something for the opponent to stop.
    if (!this.find(board, player, deadline)) return 0;
    let longest = 0;
    // The replies most likely to stop it come first.
    for (const reply of this.byDestination(0, false)) {
      board.make(reply);
      const outcome = board.outcome();
      const win = outcome === NONE ? this.find(board, player, deadline) : null;
      board.unmake();
      if (outcome === LOSS) continue;
      if (!win) return 0;
      longest = Math.max(longest, win.length);
    }
    return longest;
  }

  /**
   * The moves worth settling at the root: all of them while placing; while moving, a few
   * pieces for each of the most promising destinations.
   */
  private rootCandidates(): number[] {
    const moves = this.byDestination(0, false);
    if (this.board.placing) return moves;
    const perDestination = new Map<number, number>();
    return moves.filter((move) => {
      const to = destinationOf(move);
      const count = perDestination.get(to) ?? 0;
      if (count === PICK_UPS || (count === 0 && perDestination.size === ROOT_DESTINATIONS)) return false;
      perDestination.set(to, count + 1);
      return true;
    });
  }

  // -------------------------------------------------------------------------
  // The search. The attacker is always the side to move in `win`.

  /** The length of a forced win for the side to move within `maxLength` of their moves, or 0. */
  private win(maxLength: number, ply: number): number {
    const board = this.board;
    if ((++this.nodes & 63) === 0 && performance.now() > this.deadline) this.timedOut = true;
    if (this.timedOut) return 0;

    const key = this.key();
    const winning = board.winningMove();
    if (winning >= 0) {
      this.remember(key, 1, winning, maxLength);
      return 1;
    }
    // Lines in the moving phase are costly to follow, so they are kept short. Lines that
    // began while placing reach many different positions there, so in those only a
    // winning move is looked for.
    const moving = this.startedPlacing ? 1 : Math.min(maxLength, MAX_LENGTH_MOVING);
    const limit = board.placing ? maxLength : moving;
    if (limit <= 1) {
      this.cutShort = true;
      return 0;
    }
    const entry = this.table.get(key);
    if (entry && entry.length > 0 && entry.length <= limit) return entry.length;
    if (entry && entry.limit >= limit) {
      if (entry.limit < NO_LIMIT) this.cutShort = true;
      return 0;
    }

    const outerCutShort = this.cutShort;
    this.cutShort = false;
    let length = 0;
    let move = -1;
    let destination = -1;
    let tries = 0;
    for (const candidate of this.byDestination(ply, true)) {
      if (destinationOf(candidate) !== destination) {
        destination = destinationOf(candidate);
        tries = 0;
      }
      if (tries === PICK_UPS) continue;
      board.make(candidate);
      const threat = board.outcome() === NONE ? this.threat() : null;
      if (threat) {
        tries++;
        length = this.answer(threat, limit, ply + 1);
      }
      board.unmake();
      if (length > 0) {
        move = candidate;
        break;
      }
    }
    this.remember(key, length, move, limit);
    this.cutShort ||= outerCutShort;
    return length;
  }

  /** After the attacker's move: the length of the forced win if every way to stop it loses, else 0. */
  private answer(threat: Threat, limit: number, ply: number): number {
    const blocks = this.blocks(threat, ply);
    if (blocks === null) return 0;
    // With nothing able to block, the winning move comes next.
    let longest = 1;
    for (const block of blocks) {
      this.board.make(block);
      const length = this.win(limit - 1, ply + 1);
      this.board.unmake();
      if (length === 0) return 0;
      longest = Math.max(longest, length);
    }
    return longest + 1;
  }

  /**
   * After a move by the attacker (the side not to move): the cells that would complete
   * one of their shapes on their next turn, or null if there are none.
   */
  private threat(): Threat | null {
    const board = this.board;
    const attacker = 1 - board.stm;
    if (board.placing) {
      if (board.reserve[attacker] === 0 || board.threatCells[attacker] === 0) return null;
      const n = board.collectFrontier();
      const cells: number[] = [];
      for (let i = 0; i < n; i++) {
        if (board.threatAt[attacker * CELLS + board.frontier[i]] > 0) cells.push(board.frontier[i]);
      }
      return { wins: cells, cells };
    }

    if (board.threatCells[attacker] === 0) return null;
    const defender = board.stm;
    board.stm = attacker;
    // Only wins by completing a shape count; winning by removing pieces is not a critical group.
    const completes = (move: number) => board.threatAt[attacker * CELLS + destinationOf(move)] > 0;
    const wins = board.winningMoves().filter(completes);
    board.stm = defender;
    if (wins.length === 0) return null;
    const clean = (move: number) => (board.liftsCleanly(move % CELLS) ? 0 : 1);
    return { wins: wins.sort((a, b) => clean(a) - clean(b)), cells: [...new Set(wins.map(destinationOf))] };
  }

  /**
   * The defender's replies to a threat that put a piece on a completion cell, if that
   * is the only way to stop it; null if the defender can win, draw or stop it otherwise.
   * (A block that also removes some of the attacker's pieces counts as another way out:
   * such lines are not followed.)
   */
  private blocks(threat: Threat, ply: number): number[] | null {
    const board = this.board;
    const defender = board.stm;
    const attacker = 1 - defender;
    if (board.placing) {
      if (board.threatCells[defender] > 0) return null;
      return threat.cells.length > 1 ? [] : [threat.cells[0]];
    }

    // Replies that remove pieces, complete a shape of the defender's or land on a
    // completion cell can change anything. Any other reply leaves the critical groups
    // as they are; it can only stop the attacker's winning move by making its piece
    // split the board when picked up, which needs a change next to a piece whose
    // neighbours form one unbroken run.
    const spare = threat.wins[0] % CELLS;
    const clean = board.liftsCleanly(spare);
    const pieces = board.count[attacker];
    const { moves, gains } = this.buffers(ply);
    const n = board.genMoves(moves, gains);
    const blocks: number[] = [];
    let from = -1;
    let removes = false;
    for (let i = 0; i < n; i++) {
      const reply = moves[i];
      const to = destinationOf(reply);
      if (reply % CELLS !== from) {
        from = reply % CELLS;
        removes = board.splits(from);
      }
      const decisive = removes || threat.cells.includes(to) || board.threatAt[defender * CELLS + to] > 0;
      if (!decisive && clean && !adjacent(from, spare) && !adjacent(to, spare)) continue;
      board.make(reply);
      const outcome = board.outcome();
      if (outcome === WIN || outcome === DRAW) {
        board.unmake();
        return null;
      }
      const stopped = outcome === NONE && !this.stillWins(threat) && board.winningMove() < 0;
      const discarded = board.count[attacker] < pieces;
      board.unmake();
      if (!stopped) continue;
      if (discarded || !threat.cells.includes(to)) return null;
      blocks.push(reply);
    }
    return blocks;
  }

  // -------------------------------------------------------------------------
  // Helpers.

  /** After the defender's reply: whether one of the threat's winning moves still wins. */
  private stillWins(threat: Threat): boolean {
    const board = this.board;
    for (const move of threat.wins) {
      const from = move % CELLS;
      const to = destinationOf(move);
      // Still legal: the piece is there, the cell empty and still next to the board once
      // the piece is picked up, and picking it up splits nothing.
      if (board.cells[from] !== board.stm + 1 || board.cells[to] !== 0) continue;
      if ((board.adj[to] === 1 && adjacent(to, from)) || board.splits(from)) continue;
      board.make(move);
      const won = board.outcome() === WIN;
      board.unmake();
      if (won) return true;
    }
    return false;
  }

  /**
   * Moves of the side to move, grouped by destination: the most promising destinations
   * first, and for each the pieces best picked up first (those that can never split the
   * board, then the least useful where they stand). With `forcingOnly`, just the moves
   * that could leave a critical group: those making five of a shape, or removing pieces.
   */
  private byDestination(ply: number, forcingOnly: boolean): number[] {
    const board = this.board;
    const me = board.stm;
    const { moves, gains } = this.buffers(ply);
    const n = board.genMoves(moves, gains);
    const promise = new Map<number, number>();
    const chosen: number[] = [];
    for (let i = 0; i < n; i++) {
      const to = destinationOf(moves[i]);
      if (forcingOnly && gains[i] <= 0 && !board.formsFive(to, me)) continue;
      chosen.push(moves[i]);
      if (!promise.has(to)) promise.set(to, board.cellScore(to, me));
    }
    if (board.placing) return chosen.sort((a, b) => promise.get(b)! - promise.get(a)! || a - b);

    const pieces = new Map<number, { clean: number; value: number }>();
    const piece = (move: number) => {
      const from = move % CELLS;
      let known = pieces.get(from);
      if (!known) {
        known = { clean: board.liftsCleanly(from) ? 0 : 1, value: board.pieceValue(from, me) };
        pieces.set(from, known);
      }
      return known;
    };
    return chosen.sort((a, b) => {
      const ta = destinationOf(a);
      const tb = destinationOf(b);
      const pa = piece(a);
      const pb = piece(b);
      return promise.get(tb)! - promise.get(ta)! || ta - tb || pa.clean - pb.clean || pa.value - pb.value;
    });
  }

  private remember(key: string, length: number, move: number, limit: number): void {
    if (this.timedOut) return;
    const entry = this.table.get(key) ?? { length: 0, move: -1, limit: 0 };
    if (length > 0 && (entry.length === 0 || length < entry.length)) {
      entry.length = length;
      entry.move = move;
    } else if (length === 0) {
      entry.limit = Math.max(entry.limit, this.cutShort ? limit : NO_LIMIT);
    }
    this.table.set(key, entry);
  }

  private key(): string {
    const board = this.board;
    return `${board.hashLo},${board.hashHi},${board.stm},${board.placing ? 1 : 0}`;
  }

  private buffers(ply: number): { moves: Float64Array; gains: Int8Array } {
    while (this.moveBufs.length <= ply) {
      this.moveBufs.push(new Float64Array(MAX_MOVES));
      this.gainBufs.push(new Int8Array(MAX_MOVES));
    }
    return { moves: this.moveBufs[ply], gains: this.gainBufs[ply] };
  }
}
