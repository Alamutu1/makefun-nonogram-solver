# Nonogram Solver — make.fun "Build the best nonogram solver, 2 December 2026"

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Alamutu1/makefun-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Alamutu1/makefun-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A correct, fast nonogram solver in a single erasable-syntax TypeScript file
(`main.ts`), written from scratch for the make.fun contest. Node 22 runs
`node /bot/main.ts` at the repo root; one run answers all 10 puzzles in
`/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`
(`#` filled, `.` empty, one line per row).

## Method

1. **Exact line solving.** For every row and column, a forward/backward
   dynamic program over the clue's blocks finds every placement that agrees
   with the cells already known, and locks in the cells every placement
   agrees on. Applied to a fixed point over rows and columns.
2. **Probing.** Try every unknown cell both ways: a trial that contradicts
   proves the cell's other value, and cells both trials agree on are forced.
   Repeats until a full pass proves nothing new. This collapses most puzzles
   to a tiny core, or solves them outright.
3. **Line-placement search.** When propagation and probing stall with only a
   small core left, pick the line with the fewest consistent placements and
   branch on each placement in turn, propagating after every branch.
   Branching on a whole line fixes many cells at once, which is far stronger
   than guessing one cell at a time.
4. **Deterministic budgets.** The search is cut off by counting line solves,
   never by the clock, so two runs on one set write the same bytes. A puzzle
   that runs out of budget is answered with its best partial grid (unknown
   cells left empty), a valid answer worth 0.

No wall clock, no randomness, no network, no files outside `/input`,
`/output` and `/tmp`.

## Results (measured locally, Node v24.22.1, 1 CPU)

| Set | Score | Solved | Total time |
| --- | --- | --- | --- |
| Kit practice set | **600,000** | i001–i006 (6/10) | 12.5 s |
| Fresh generated set (kit generator, random seed) | **500,000** | i001–i004, i006 (5/10) | 19.9 s |

House baseline (line-guess) on the practice set: **200,000** (2/10 solved).
Large puzzles (60–70 a side) are a different regime: propagation and
probing barely move them, and no method that fits the 60 s wall solves
them, so they are answered with their partial grid.

Two runs on the practice set write byte-identical output (determinism
verified). Repo size: ~22 KB (limit 1 MiB).

## Contest

https://make.fun/bounty/nonogram-solver-01-run-20261202
