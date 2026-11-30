# Six

A browser version of [Six](https://steffen-spiele.com/products/six), the two-player
hexagon game by Steffen Mühlhäuser. Two people play on the same screen, taking turns,
or one person plays against the computer. Saved games can be replayed move by move
with the computer's opinion of who is winning.

The whole game builds to **one self-contained file, `dist/six.html`**, with no server
and no internet connection needed.

## Build and run

You need [Node.js](https://nodejs.org) 22.18 or newer (only for building; playing needs
just a browser).

```sh
cd ~/SixProject
npm install      # once, to fetch the build tools
npm run build    # type-checks, then writes dist/six.html
open dist/six.html
```

`open` is the macOS command; on other systems double-click `dist/six.html` or drag it
into a browser window. To play on another device, copy that one file across.

Other commands:

| Command             | What it does                                 |
| ------------------- | -------------------------------------------- |
| `npm test`          | Runs the unit tests                          |
| `npm run typecheck` | Type-checks without building                 |
| `npm run train`     | Trains the computer player (see below)       |
| `npm run match`     | Tests trained weights against the originals  |

## Playing

The home page offers:

- **New game**: two people on one screen; choose who places first.
- **Play against the computer**: choose your colour, who moves first, and a level.
  Easy looks one turn ahead, Medium three, and Hard thinks for three seconds a move.
  **Undo** takes back the computer's reply together with your move.
- **Load saved game**: opens a saved game at its last position. Step back and forward
  through its moves if you like, then press **Play from here** to carry on from the
  position shown. Playing on from an earlier position drops the later moves.
- **Analyze saved game**: step through a saved game move by move with the computer's
  score, and try out other moves in explore mode (see below).
- **Continue game**: appears when a game is in progress. **Home** in the game's toolbar
  brings you back here without losing it.
- **Show where pieces can go**: turn this switch off to hide the dashed outlines. You
  then click any empty cell next to the board, and a click on a spot that is not
  allowed tells you why. It can be changed mid-game and is remembered by the browser.

| Action              | How                                                              |
| ------------------- | ---------------------------------------------------------------- |
| Place a piece       | Click a dashed outline (or the empty cell, if outlines are off)  |
| Move a piece        | Click your piece to pick it up, then click where it should go    |
| Put a piece back    | Click it again, press `Esc`, or use **Put it back**              |
| Pan                 | Drag the board                                                   |
| Zoom                | Mouse wheel, trackpad pinch, two-finger pinch, or the +/− buttons |
| See the whole board | **Fit**                                                          |
| Take back a move    | **Undo**                                                         |

The panels at the top show whose turn it is and, for each player, how many pieces are
still to be placed, how many are on the board, and how many have been removed. The
pieces still to be placed are also drawn as a small tray of hexagons that empties as
they are used. A white dot marks the piece played last.

## Analysis mode

**Analyze saved game** opens a saved game, finished or not, for review, starting from
the empty board. The buttons under the board walk through the game:

| Button | Keyboard      | Goes to             |
| ------ | ------------- | ------------------- |
| ⏮      | `Home`        | Start of the game   |
| ◀      | `Left arrow`  | Previous move       |
| ▶      | `Right arrow` | Next move           |
| ⏭      | `End`         | End of the game     |

The status line says what the move was. For a move in the second phase, a dashed
outline shows where the piece came from and any pieces that move removed are shown
faded. Panning and zooming work as usual. A game you were playing is kept while you
analyze another one: go **Home**, then **Continue game**.

Under the player panels the computer scores the position, thinking for up to two
seconds:

- **Positive means red is ahead, negative means black is ahead**, and 0.0 is level.
  The number is on a winning-odds scale: +1.0 is odds of about 2.7 to 1 (a 73% chance)
  for red, +2.0 about 88%, +3.0 about 95%.
- **+M3** means red can force a win within three of its own moves whatever black
  does; **−M3** is the same for black.
- The bar shows the same thing as a share: the red part is red's winning chance.

The score is the computer's judgement, not a proof. Forced wins (the "M" scores) are
checked against every reply, but only as far ahead as it had time to look.

### Explore mode

**Explore** (in the toolbar while analyzing) lets you try out moves from the position
shown. The board turns light grey, and you play moves for both colours in turn under
the normal rules. The score keeps updating for each position you reach.

- **Undo** takes back the moves you tried, one at a time.
- **Exit explore mode** returns to the position of the saved game you started from.

A panel on the left lists the computer's best next moves (up to four) for the player
to move, each with the score of the position after that move. The same labels are
written on the board, in grey cells bordered in the colour of the piece that would go
there:

| Table entry | Meaning                                                                |
| ----------- | ---------------------------------------------------------------------- |
| `3`         | Placing phase: the 3rd best move is to place a piece on the cell marked 3 |
| `3a-3b`     | Moving phase: 3rd best is to pick up the piece on 3a and put it down on 3b |
| `4-s1`      | A cell used by several of the listed moves is shared and marked s1, s2, ...; the move's other cell then carries just the rank. Here: pick up from 4, put down on s1 |
| `s3-2`      | Pick up from the shared cell s3, put down on 2                          |
| `4[s3-s1]`  | 4th best: pick up from s3, put down on s1 (both cells shared)           |

Scores in the table follow the same rule as the bar whoever is to move: above 0 means
red is ahead, below 0 black. So red's best move is the one with the highest score and
black's best move the one with the lowest; either way the best move is listed first,
and its score is the one shown on the bar.

The **Look ahead** buttons in the panel set how long the computer may think about
each position. More time lets it look more turns ahead:

| Setting   | Thinks for       |
| --------- | ---------------- |
| Low       | up to 3 seconds  |
| Medium    | up to 15 seconds |
| High      | up to 1 minute   |
| Very high | up to 2 minutes  |

The table and the labels update while it thinks, and it stops early if it finds a
forced win. Raising the setting makes it think again about the position on screen;
lowering it keeps what it already worked out. Each extra turn of look-ahead costs
several times more thinking, so the higher settings add a turn or two, not many.

The labels disappear while you have a piece picked up. Ranking several moves costs
time, so in the moving phase the computer looks fewer turns ahead here than it does
when choosing a single move.

### Play from here

**Play from here** starts a real game from the position on screen: from a move of the
saved game or from a line you tried in explore mode. If the saved game was against the
computer, the new game is too. It replaces any game you were playing, after asking if
that game has unsaved moves.

## The computer player

The computer plays the way classical chess engines such as Stockfish do:

1. **Search.** It tries its moves, the replies to each, the replies to those, and so
   on, as far ahead as time allows, assuming both sides pick their best move.
2. **Scoring.** Positions at the end of that look-ahead get a score from a formula
   that counts things such as "my unblocked lines with 4 of 6 pieces" or "cells where
   the opponent would complete a shape", each multiplied by a weight.
3. **Training** finds good values for those weights.

Code: `src/engine/` (the search and the scoring), `train/` (the training).

### Training

```sh
npm run train -- --hours 2     # or --minutes 30
npm run build                  # puts the trained weights into dist/six.html
```

Training works by self-play, in rounds called generations:

1. The engine plays a few thousand games against itself, choosing at random among its
   better moves so that the games differ.
2. The weights are refitted so that each position's score predicts as well as
   possible who went on to win.
3. The new weights play a match against the old ones and replace them only if they
   do at least as well.

Things to know:

- **The result is `trained/weights.json`**, a small readable file that `npm run build`
  builds into the page. The copy in this folder came from a 14-minute run, so the game
  works without training anything. In a 400-game match those weights scored 87%
  against the hand-written ones they started from.
- **It can be stopped and continued.** Progress is saved after every generation in
  `training/`. Press Ctrl+C to stop; run the command again to carry on. Add `--fresh`
  to throw earlier training away and start from the hand-written weights.
- **It uses all CPU cores but one** by default (`--workers N` to change). One
  generation takes a few minutes with the default settings.
- **Most of the gain comes early.** There are only 70 weights, so the first few
  generations do most of the work and long runs refine rather than transform. A
  generation's match can swing by several points either way from luck alone, which
  is why some generations are rejected.
- `npm run train -- --help` lists the other options, such as how far ahead the
  engine looks during training games.

To check that training helped, play the trained weights against the hand-written
ones they started from:

```sh
npm run match
```

## Rules as implemented

1. Each player has 21 pieces. Players take turns placing one piece so that it touches a
   piece already on the board.
2. The second piece of the player who started may not touch their own first piece.
3. A player wins by forming one of three shapes from six of their own pieces:
   - a **line** of six in a straight row,
   - a **triangle** with rows of one, two and three pieces,
   - a **circle**: the six cells around one cell. What is in the middle does not matter.

   Extra pieces next to a shape do not spoil it (seven in a row still wins).
4. When all 42 pieces are down, players take turns picking up one of their pieces and
   putting it in a different spot that touches the board.
5. If picking up a piece splits the board into separate groups, only the largest group
   stays (the picked-up piece is not counted). The pieces in the other groups, of either
   colour, are removed from the game. If the largest groups are the same size, the
   player who picked up the piece chooses which one stays.
6. After a move, a player with fewer than six pieces left loses, since they can no
   longer build a shape. If both players have fewer than six, the game is a draw.

Two details the short rules leave open, decided here the same way as the
[Yucata.de implementation](https://www.yucata.de/en/Rules/Six2):

- A split is resolved the moment the piece is picked up, so the piece is always put
  down next to the group that stays. It cannot be used to rejoin two groups.
- Rule 6 ends the game straight away, rather than waiting for the player to give up.

## Saved games

**Save** writes a JSON file (Chrome and Edge ask where to put it; other browsers place
it in the downloads folder). **Load** reads one back. Games can be saved at any point,
finished or not.

```json
{
  "format": "six-game",
  "version": 1,
  "savedAt": "2026-11-30T07:24:40.000Z",
  "firstPlayer": "red",
  "status": "in-progress",
  "moves": [
    { "type": "place", "to": { "q": 0, "r": 0 } },
    { "type": "place", "to": { "q": 1, "r": 0 } },
    { "type": "move", "from": { "q": 3, "r": 0 }, "to": { "q": 7, "r": 0 }, "keep": { "q": 5, "r": 0 } }
  ]
}
```

- Cells use axial hexagon coordinates: `q` runs to the right, `r` down and to the right.
  The first piece is always at `0,0`.
- `keep` appears only when the player had to choose between equally large groups; it
  names any piece of the group that stayed.
- A game against the computer also has `"computer": { "plays": "black", "level": "medium" }`,
  so that loading it carries on against the computer.
- `status` and `savedAt` are for people reading the file. Loading replays `moves`
  through the rules, so a file with an illegal move is rejected with a message saying
  which move is wrong.

## Project layout

```
src/hex.ts           hexagon grid maths
src/game.ts          the rules (no browser code)
src/save.ts          saved-game format
src/panzoom.ts       drag, wheel and pinch handling
src/main.ts          the user interface
src/engineClient.ts  runs the engine in a background thread of the page
src/engine/          the computer player: fast board, search, scoring
src/index.html       page template
src/styles.css       styling
train/               training by self-play (`npm run train`, `npm run match`)
trained/weights.json the trained weights that get built into the page
training/            working files of a training run (safe to delete)
build.mjs            bundles everything into dist/six.html
test/                unit tests
```
