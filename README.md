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
| `npm run compare`   | Tests two levels against each other          |

## GitHub Pages

The site is published at https://divesh-otwani.github.io/six-game/. The Pages workflow
deploys the checked-in `dist/six.html` as `index.html` on every push to `main`; it can
also be started manually from the Actions tab. After changing the game, run
`npm run build` and commit the updated `dist/six.html` to publish those changes.
In repository **Settings → Pages**, the build and deployment source must be
**GitHub Actions**.

## Playing

The home page offers:

- **New game**: two people on one screen; choose who places first.
- **Play against the computer**: choose your colour, who moves first, and a level.
  Easy looks one turn ahead, Medium three, and Hard thinks for three seconds a move.
  **Undo** takes back the computer's reply together with your move. The game offers
  explore mode, for practising (see
  [Training against the computer](#training-against-the-computer)).
- **Load saved game**: opens a saved game at its start, the empty board. From there
  you can step forward and back through its moves, switch on the computer's evaluation, try out
  other moves in explore mode, or press **Play from here** to carry on from the
  position shown (see [Looking through a saved game](#looking-through-a-saved-game)).
- **Continue game**: appears when a game is in progress. **Home** in the game's toolbar
  brings you back here without losing it.

**Show where pieces can go** is a switch at the top right of the game screen, in every
mode. Turn it off to hide the dashed outlines. You then click any empty cell next to
the board, and a click on a spot that is not allowed tells you why. It can be changed
at any time, and is on again each time the page is opened.

### Labels

**Labels**, the switch next to it, names every piece and open cell, so that a move can
be called out over a screen share ("R3 to E2"). It is in every mode and starts off. In
explore mode it is locked on while **Explore evaluation** is on, because the list of
best moves is written in these labels; with Explore evaluation off it can be switched
on and off as anywhere else.

- **R1, R2, ...** are red's pieces and **B1, B2, ...** black's, numbered in the order
  each player placed them. A piece keeps its number for the whole game, also when it is
  moved or when other pieces are removed.
- **E1, E2, ...** are the open cells, numbered row by row from the top and left to right
  within a row. While pieces are being placed these are the cells where the player to
  move may place one. While pieces are being moved they are all the empty cells that
  touch a piece; picking up a piece leaves labelled only the cells it can go to, with
  the same numbers. The E numbers change after every move.
- The dot that marks the last piece played moves below its label.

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
they are used. A white dot marks the piece played last. When that move picked a piece
up and put it elsewhere, a dashed outline in the piece's colour shows where it came
from, and any pieces the move removed stay on the board, faded, until the next move.
This is the same in every mode, and it applies to the computer's moves too.

## Looking through a saved game

**Load saved game** opens a saved game, finished or not, at its start: the empty board.
The buttons under the board walk through the game, and the last one (or the `End` key)
jumps to where the game was saved, to carry on from there:

| Button | Keyboard      | Goes to             |
| ------ | ------------- | ------------------- |
| ⏮      | `Home`        | Start of the game   |
| ◀      | `Left arrow`  | Previous move       |
| ▶      | `Right arrow` | Next move           |
| ⏭      | `End`         | End of the game     |

The status line says what the move was. As in play, for a move in the second phase a
dashed outline shows where the piece came from and any pieces that move removed are
shown faded. Panning and zooming work as usual. A game you were playing is kept while you
look through another one: go **Home**, then **Continue game**.

### Evaluation

The **Evaluation** switch in the toolbar turns the computer's score for the position
on and off. It is off each time a game is loaded, so that a game you only mean to carry
on is not given away, and nothing is worked out while it is off. Switched on, a bar
appears under the player panels and the computer scores each position you step to,
looking a set number of turns ahead (see [Engine depth](#engine-depth)) and first
looking for forced wins (see [Forced wins](#forced-wins)):

- **Positive means red is ahead, negative means black is ahead**, and 0.0 is level.
  The number is on a winning-odds scale: +1.0 is odds of about 2.7 to 1 (a 73% chance)
  for red, +2.0 about 88%, +3.0 about 95%.
- **+M3** means red can force a win within three of its own moves whatever black
  does; **−M3** is the same for black.
- The bar shows the same thing as a share: the red part is red's winning chance.

The score is the computer's judgement, not a proof, but the "M" scores are proofs: a
forced win is checked against every reply. The reverse does not hold: a forced win
the computer did not have time to find gets no "M".

### Explore mode

**Explore** (in the toolbar) lets you try out moves from the position shown. The board
turns light grey, and you play moves for both colours in turn under the normal rules.

Explore mode has its own switch, **Explore evaluation**, next to the Explore button. It
is there before you enter explore mode and while you are in it, starts switched on, and
keeps its setting until the page is closed. It is separate from the **Evaluation**
switch, which only covers stepping through the saved game.

- **On:** the evaluation bar shows and keeps updating for each position you reach, and
  the computer's best next moves are listed and marked on the board (see below).
- **Off:** neither appears and the computer works nothing out, so you can try moves
  unaided. Undo and Redo work the same.

- **Undo** and **Redo**, under the board, step back and forward through the moves you
  tried (the left and right arrow keys do the same). The counter between them, such as
  `2 / 5`, says how many moves along the current line you are and how long that line is.
  - Undo goes back no further than the position you entered explore mode from.
  - Redo plays again the move you last took back, and repeated redos retrace a whole
    chain of undos.
  - Nothing you try is lost. If you undo and then play a different move, that starts a
    new branch beside the old one. From a position with several branches, Redo follows
    the one you visited most recently, and playing a move you tried before takes you
    back into its branch with everything you tried after it.
  - Positions you return to show their ranking straight away, without thinking again.
- **Exit explore mode** returns to the position of the saved game you started from.

A panel on the left lists the computer's best next moves (up to four) for the player
to move, each with the score of the position after that move. The moves are written with the
[labels](#labels) on the board, and the cells they use stand out: an empty cell is
filled grey and bordered in the colour of the piece that would go there, and a piece to
pick up gets a grey border.

| Table entry | Meaning                                                             |
| ----------- | ------------------------------------------------------------------- |
| `E5`        | Placing phase: place a piece on the open cell E5                    |
| `R3-E2`     | Moving phase: pick up the piece R3 and put it down on the open cell E2 |

The best move is first in the table. (Rarely, a moved piece lands where a piece that the
move removes was standing; the entry then names that piece, as in `R3-B7`.)

Scores in the table follow the same rule as the bar whoever is to move: above 0 means
red is ahead, below 0 black. So red's best move is the one with the highest score and
black's best move the one with the lowest; either way the best move is listed first,
and its score is the one shown on the bar.

A panel under the evaluation bar has the three [engine depth](#engine-depth) buttons
and says how many turns ahead the chosen one looks. Choosing one evaluates the position
on screen at that depth. It is the same setting as on the saved-game screen, so explore
mode starts at the depth set there, and a depth chosen in explore mode stays after you
leave it.

The table and the labels update while the computer thinks, so the moves listed can
change. For as long as it is still thinking, a panel under the board is filled in and
says **Engine calculating best moves…** in large letters, and the table is greyed. When
it has looked as far ahead as the setting says, the panel goes quiet ("Best moves
ready.") and the table returns to normal. It stops early if it finds a forced win.

When the player to move can force a win, every move that wins as quickly is listed with
its "M" score. When the opponent threatens a forced win, a move found not to stop it is
listed with the opponent's "M" score.

The grey highlights disappear while you have a piece picked up.

### Engine depth

While its **Evaluation** switch is on, a saved game has a panel under the evaluation
bar with three buttons, **Low Depth**,
**Medium Depth** and **High Depth**, which set how many turns ahead the computer looks
when it evaluates a position; the one in use is black. On the left the panel spells the
setting out for the position on screen, for example "Looks 10 turns ahead", and on the
right it shows **Thinking** with a turning circle for as long as the position is being
worked out. There is one
depth for while pieces are being placed and a smaller one for while they are being
moved, where each turn has many times more possible moves:

| Setting | Turns ahead while placing | While moving | Usually takes    |
| ------- | ------------------------- | ------------ | ---------------- |
| Low     | 10                        | 5            | up to 3 seconds  |
| Medium  | 12                        | 6            | 5 to 15 seconds  |
| High    | 13                        | 7            | 20 to 30 seconds |

(Times are from an eight-core Mac. They vary from position to position, and a busy
position at High can take much longer.)

- **The evaluation bar and explore mode use the same setting and run the same search**:
  a set look-ahead, the four best moves ranked, and nothing remembered from earlier
  searches. So a position gets the same score in both, and the same score each time you
  come back to it.
- **There is one setting, with the same buttons in both places**: on the saved-game
  screen while the Evaluation switch is on, and in explore mode while the Explore
  evaluation switch is on. Changing it in either changes it for both. It starts at Low
  and is kept until the page is closed.
- **Results are remembered for each setting.** Switching to another depth works the
  position out at that depth; switching back shows the earlier result at once.
- **It takes as long as it takes.** A search that has not reached its depth after two
  minutes stops where it is, and the note beside the score says how far it got.
- **A forced win ends the search early**, whatever the setting.

Each extra turn of look-ahead takes several times longer, which is why the settings are
only a turn or two apart.

### Training against the computer

A game against the computer has an **Explore** button in the toolbar. Two-player games
do not.

- **Explore** opens explore mode from the position on the board, exactly as from a
  saved game: you play moves for both colours, the score bar appears, the panel ranks the
  best next moves, and the computer does not move. You can enter it on the computer's
  turn too; its move then waits until you leave. The **Explore evaluation** switch
  beside the button turns the score bar and the ranking off, for trying moves unaided.
- **Exit explore mode** returns to the game as it was, and the score bar goes away
  again: the game itself is played without it.
- **Play from here** carries the game on from the moves you tried. It asks who to play
  against, offering the computer with the same colour and level first; you can change
  those, or carry on against another person. It is available once you have tried a
  move.

### Play from here

**Play from here** starts a real game from the position on screen: from a move of the
saved game or from a line you tried in explore mode. It first asks who you want to
play:

- **Another person**: a two-player game on this screen.
- **The computer**: choose your colour and the level. The dialog says whose move it is;
  if that is the computer's colour, it moves straight away.

The dialog starts from what the game was: a game saved against the computer offers the
computer again, with the same colours and level. Starting replaces any game you were
playing, and the dialog warns you if that game has unsaved moves.

## The computer player

The computer plays the way classical chess engines such as Stockfish do:

1. **Search.** It tries its moves, the replies to each, the replies to those, and so
   on, as far ahead as time allows, assuming both sides pick their best move. It looks
   most closely at the most promising moves, and (except for Easy and Medium) uses the
   tricks chess engines use to spend its time where it matters:
   - **killer moves and history:** moves that recently refuted others are tried first;
   - **late-move reductions:** moves late in that order are first searched less deeply,
     and searched in full only if they turn out better than expected;
   - **null-move pruning:** if a position stays good even when the player to move
     passes, it is not searched further;
   - **several threads:** each searches a share of the possible moves, and their
     results are combined. Browsers let threads share memory only on pages served with
     special headers, which a page opened from a file cannot have, so the threads
     cannot pool what they have learned; this helps less than it would in a chess
     engine. Hard uses all cores but one, up to eight.
2. **Scoring.** Positions at the end of that look-ahead get a score from a formula
   that counts things such as "my unblocked lines with 4 of 6 pieces" or "cells where
   the opponent would complete a shape", each multiplied by a weight. Besides the
   shapes in progress, it counts:
   - **how the board hangs together:** each side's pieces whose pick-up would split
     the board, and the most of the other side's pieces one such pick-up could cut off.
     Working those out slows the search by about a third in the moving phase;
   - **shapes one piece short of a threat:** for each side, the empty cells where a
     piece would make five of a shape, and the cells where it would make five of two
     shapes at once. The second kind is a double threat in waiting: the opponent can
     only block one of them. These counts are kept up to date as pieces come and go,
     which costs the search about 7% of its speed;
   - **hanging pieces:** single pieces that touch nothing but one piece of the other
     side's, which that side can remove by picking its piece up.
3. **Training** finds good values for those weights.

Hard and analysis use the trained weights and all of the search above. Easy and Medium
use the classic weights, trained before the board-structure features were added and
never changed since, and the classic search (one thread, none of the tricks), so that
their difficulty stays the same. When analysing, a search for forced wins comes first.

Code: `src/engine/` (the search, the forced wins and the scoring), `train/` (the training).

### Forced wins

A few definitions:

- A **winning move** completes one of the three shapes.
- A **critical group** is five of the six cells of a shape held by one player, with the
  sixth cell empty.
- A **forcing move** leaves its player a critical group they could complete on their
  next turn, and leaves the opponent exactly one way to stop that: putting a piece on
  the sixth cell. The opponent must have no winning move of their own, and no other way
  out, such as picking up a piece that discards part of the group.
- A **forced win** is a chain of forcing moves that ends in a winning move. In the
  moving phase the opponent may block with any of their pieces, and the chain has to
  work whichever they use.

Following only forcing moves keeps the search narrow, so it sees much further along
those lines than the usual search. When analysing a position, before the usual search,
the computer:

1. looks for a forced win for the player to move;
2. looks for a forced win for the opponent, as if the player could pass. If there is
   one, it checks which moves fail to stop it; those count as lost, and the usual search
   does not consider them. In the moving phase not every move is checked (see below),
   and the ones that were not are searched as usual;
3. looks for a quiet move (one that is not forcing) after which the player has forced
   wins that no single reply stops. Such a move wins too.

It is used only for analysis, where it finds and proves forced wins much sooner. When
playing, it did not make the computer choose better moves: the usual search already
finds these wins, because while placing a forced block costs it no look-ahead.

This takes up to 40% of the thinking time, and at most three seconds. While placing it
usually takes well under a millisecond; in the moving phase, typically a few hundredths
of a second, sometimes the whole allowance. Some limits keep it that fast:

- In the moving phase it looks for forced wins of at most three of the player's own
  moves (while placing, any length), and for each cell that makes a critical group it
  tries the two pieces best picked up.
- A chain that begins while placing is not followed into the moving phase, except for a
  winning move there.
- In the moving phase, steps 2 and 3 consider the 20 most promising destinations (with
  the two best pieces for each), not every move.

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
   are clearly better: their share of the points has to be at least 2.33 standard
   errors above half, which weights that are no better manage about once in a hundred
   tries. The match is played in up to four rounds of 400 games and stops as soon as
   the answer is clear: at once if the new weights are that far ahead, or level or
   behind, after a round.

The match is what keeps training honest, so it is set up with care:

- **Every game is different.** The engines play the same game every time from the same
  position, so each game starts from its own opening of eight random moves, none a
  turned or mirrored copy of another. (With four random moves there are fewer than ten
  different openings, so a 400-game match is the same few games over and over.)
- **Each opening is played twice** with the colours swapped, so an opening that favours
  one colour favours neither set of weights.
- **The uncertainty is measured**, from how much the results differ between openings,
  not assumed.
- **It looks one turn further ahead** while placing than the training games do, which
  is nearer to how the weights are used in play.

Things to know:

- **The result is `trained/weights.json`**, a small readable file that `npm run build`
  builds into the page for Hard and analysis. The copy in this folder is already
  trained, so the game works without training anything. Training never changes
  `trained/classic-weights.json`, which Easy and Medium use.
- **Weights are matched to features by name.** When the scoring formula gains a
  feature, earlier weights still load and the new feature starts at 0. Training then
  keeps its weights but records positions afresh, since the old ones lack the feature.
- **It can be stopped and continued.** Progress is saved after every generation in
  `training/`. Press Ctrl+C to stop; run the command again to carry on. Add `--fresh`
  to throw earlier training away and start from the hand-written weights.
- **It uses all CPU cores but one** by default (`--workers N` to change). One
  generation takes a few minutes with the default settings.
- **Most generations are rejected, and that is the test working.** There are 90
  weights, which settle within a few generations; after that the new weights are
  rarely clearly better, and ones that are merely different are turned away. Without
  that, a long run drifts: weights that are level, or slightly worse, get through by
  luck, one after another. When a run reports no accepted generations, the weights
  have gone as far as this formula takes them.
- **Better judgement is not automatically stronger play.** Every extra thing the
  formula counts slows the search a little. The weights in this folder, trained with
  the shapes-of-four and hanging-piece counts, scored 53.5% against the ones before
  them when both looked the same number of turns ahead, but in timed games (200 ms a
  move) the two were level. `npm run match -- ... --ms 200` shows the difference.
- `npm run train -- --help` lists the other options, such as how far ahead the
  engine looks during training games and in the match.

To check that training helped, play the trained weights against the hand-written
ones, or against any other weights file:

```sh
npm run match                                                  # against the hand-written weights
npm run match -- trained/weights.json trained/classic-weights.json
npm run match -- trained/weights.json trained/classic-weights.json --ms 1000 --openings 50
```

By default both look a fixed number of turns ahead, which shows which weights judge
positions better. With `--ms N` each thinks N milliseconds a move instead, which also
counts how much slower a set of weights makes the search, as in real play. The games
start from different openings, each played twice with the colours swapped, as in
training; "give or take" is the 95% range, measured from how the openings differed.

### Testing the search

`npm run duel` plays timed games between two set-ups of Hard's engine, both with the
trained weights, to measure changes to the search:

```sh
npm run duel -- modern classic --workers 8     # the modern search against the classic one
npm run duel -- modern:4 modern --workers 8    # four threads against one
```

A set-up is `modern` or `classic`, with `:N` for N threads. Each thinks `--ms`
milliseconds a move (default 1000); `--openings N` sets how many openings of four
random moves are played, each twice with the colours swapped (default 50). The report
gives the score, the results with each colour, and how far ahead each set-up looked.
Timed games are fairest when every thread has a fast core to itself: on a Mac with
eight performance cores, use `--workers 8`.

### Testing the levels

Whole games are a slow way to tell two levels apart: most moves are the same for both,
and the first player wins most games between engines. `npm run compare` looks only at
the moves where two levels differ:

```sh
npm run compare -- h m     # Hard against Medium
```

1. It plays quick games from six openings that the engine scores as even (all five
   moves in: no position after two or three moves is even, they all favour red), and
   takes 300 positions from them, half while placing and half while moving.
2. Both levels choose a move in every position, each thinking as it does in the game.
3. Where they choose differently, a referee (the analysis engine, thinking for 10
   seconds) scores the position after each move. A move is better if it scores at least
   0.25 higher.

The report gives, for each phase, how often the levels disagreed and which move the
referee preferred. The "chance" column is how likely a split at least that uneven would
be if neither level were better (a sign test): below 0.05 is a clear result. The
positions where they disagreed are saved in `comparisons/`, to open with **Load
saved game**. A run takes about 10 minutes.

The referee is the same engine thinking longer, so it can tell a deeper search from a
shallower one, but not a better scoring formula from a worse one: test those with games
(`npm run match`).

Levels are named `e`, `m` and `h`. The options are `--positions N`, `--referee-ms N`,
`--seed N` and `--workers N`. Timed searches are fairest when every worker has a fast
core to itself: on a Mac with eight performance cores, use `--workers 8`.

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
  so that loading it carries on against the computer. The levels are `easy`, `medium`
  and `hard`.
- `status` and `savedAt` are for people reading the file. Loading replays `moves`
  through the rules, so a file with an illegal move is rejected with a message saying
  which move is wrong.

## Project layout

```
src/hex.ts           hexagon grid maths
src/game.ts          the rules (no browser code)
src/save.ts          saved-game format
src/levels.ts        how long each level thinks, with which weights and search;
                     the engine depth settings for evaluation
src/panzoom.ts       drag, wheel and pinch handling
src/main.ts          the user interface
src/exploreTree.ts   the moves tried in explore mode, kept as a tree for Undo and Redo
src/engineClient.ts  runs the engine in background threads of the page
src/engine/          the computer player: fast board, search, threads, forced wins, scoring
src/index.html       page template
src/styles.css       styling
train/               training by self-play (`npm run train`, `npm run match`),
                     comparing levels (`npm run compare`) and searches (`npm run duel`)
trained/weights.json the trained weights that get built into the page (Hard, analysis)
trained/classic-weights.json  the weights Easy and Medium use, kept as they were
training/            working files of a training run (safe to delete)
comparisons/         positions saved by `npm run compare` (safe to delete)
build.mjs            bundles everything into dist/six.html
test/                unit tests
```
