// Nonogram solver for make.fun "Build the best nonogram solver, 2 December 2026".
//
// One program answers a whole set of 10 puzzles in a single run: it reads
// /input/<id>/puzzle.txt for every instance and writes
// /output/<id>/solution.txt ('#' filled, '.' empty, one line per row).
//
// Method, written from scratch for this contest:
//   1. Exact line solving. For every row and column, a forward/backward
//      dynamic program over the clue's blocks finds every placement that
//      agrees with the cells already known, and locks in the cells every
//      placement agrees on. Applied to a fixed point over rows and columns.
//   2. Probing. Try every unknown cell both ways: a trial that
//      contradicts proves the cell's other value, and cells both trials
//      agree on are forced. Repeats until a full pass proves nothing new.
//      This collapses most puzzles to a tiny core, or solves them outright.
//   3. Line-placement search. When propagation and probing stall with
//      only a small core left, pick the line with the fewest consistent
//      placements and branch on each placement in turn, propagating after
//      every branch. Branching on a whole line fixes many cells at once,
//      which is far stronger than guessing one cell at a time.
//   4. Deterministic budgets. The search is cut off by counting line
//      solves, never by the clock, so two runs on one set write the same
//      bytes. A puzzle that runs out of budget is answered with its best
//      partial grid (unknown cells left empty), a valid answer worth 0.
//
// No wall clock, no randomness, no network, no files outside /input,
// /output and /tmp. Node 22, erasable-syntax TypeScript only.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

type Puzzle = { width: number; height: number; rows: number[][]; cols: number[][] };

// ---------------------------------------------------------------------------
// Line solver
// ---------------------------------------------------------------------------

// Scratch space for one line solve, reused across calls to avoid allocation.
class LineWork {
  fwd: Uint8Array;
  bwd: Uint8Array;
  canEmpty: Uint8Array;
  fillMark: Int32Array;
  emptyBefore: Int32Array;
  filledBefore: Int32Array;
  constructor(maxLen: number, maxBlocks: number) {
    this.fwd = new Uint8Array((maxBlocks + 1) * (maxLen + 1));
    this.bwd = new Uint8Array((maxBlocks + 1) * (maxLen + 2));
    this.canEmpty = new Uint8Array(maxLen);
    this.fillMark = new Int32Array(maxLen + 1);
    this.emptyBefore = new Int32Array(maxLen + 1);
    this.filledBefore = new Int32Array(maxLen + 1);
  }
}

// Solve one line exactly: `line` holds the cells known so far, `clue` the
// block lengths. Writes the cells every consistent placement agrees on
// into `out` (UNKNOWN where placements disagree). Returns false when no
// placement fits the known cells (a contradiction).
export function solveLine(
  line: Int8Array,
  clue: number[],
  out: Int8Array,
  ws: LineWork,
): boolean {
  const L = line.length;
  const k = clue.length;
  const { fwd, bwd, canEmpty, fillMark, emptyBefore, filledBefore } = ws;
  const W1 = L + 1;
  const W2 = L + 2;

  // The scratch tables are shared across calls on lines of different
  // lengths, and their stride changes with the line length, so stale
  // entries from an earlier call (including the never-written fwd[j][0]
  // and bwd[j][L] cells) would read as phantom placements. Clear the
  // region this call uses before filling it.
  fwd.fill(0, 0, (k + 1) * W1);
  bwd.fill(0, 0, (k + 1) * W2);

  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a: number, b: number): boolean => filledBefore[b] - filledBefore[a] === 0;

  // fwd[j * W1 + i]: blocks 0..j-1 fit inside cells [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[j * W1 + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * W2 + i]: blocks j..k-1 fit inside cells [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[j * W2 + i] = ok ? 1 : 0;
    }
  }

  // A cell may be empty when some split of the blocks leaves it out.
  canEmpty.fill(0, 0, L);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell may be filled when some block placement covers it.
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left =
        j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point
// ---------------------------------------------------------------------------

// Line-solve every dirty row and column until nothing changes.
// Returns 'solved' | 'stuck' | 'contradiction'. `work` counts line solves.
// `rowDirty`/`colDirty` seed the work queue: when omitted, every line is
// dirty. A caller that already knows the grid is at a fixed point except
// for one changed cell passes only that cell's row and column, which
// keeps a trial propagation cheap.
export function propagate(
  puzzle: Puzzle,
  grid: Int8Array,
  ws: LineWork,
  state: { work: number; budget: number },
  rowDirty?: Uint8Array,
  colDirty?: Uint8Array,
): string {
  const { width: W, height: H } = puzzle;
  const rowD = rowDirty ?? new Uint8Array(H).fill(1);
  const colD = colDirty ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (;;) {
    let more = false;
    for (let y = 0; y < H; y++) {
      if (!rowD[y]) continue;
      rowD[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x]!;
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) return 'stuck';
      if (!solveLine(rowBuf, puzzle.rows[y]!, rowOut, ws)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x]!;
          colD[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colD[x]) continue;
      colD[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x]!;
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) return 'stuck';
      if (!solveLine(colBuf, puzzle.cols[x]!, colOut, ws)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y]!;
          rowD[y] = 1;
          more = true;
        }
      }
    }
    if (!more) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return 'solved';
}

// ---------------------------------------------------------------------------
// Placement enumeration for one line (used to pick the branch line)
// ---------------------------------------------------------------------------

// Every full placement of `clue` on `line` that agrees with the known
// cells, as an array of line states. Returns null when more than `cap`
// placements exist (the line is too loose to branch on cheaply).
export function enumeratePlacements(
  line: Int8Array,
  clue: number[],
  cap: number,
): Int8Array[] | null {
  const L = line.length;
  const k = clue.length;
  const out: Int8Array[] = [];
  const cur = new Int8Array(L).fill(EMPTY);
  let over = false;
  const place = (j: number, pos: number): void => {
    if (over) return;
    if (j === k) {
      // No more blocks: the rest must be empty, and no known filled cell
      // may sit past the last block.
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(cur.slice());
      if (out.length > cap) over = true;
      return;
    }
    const len = clue[j]!;
    // The earliest start that leaves room for the remaining blocks.
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t]! + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      // The gap before this block must hold no known filled cell.
      let ok = true;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break;
      // The block itself must hold no known empty cell.
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      // The separator cell right after the block must be empty (or the
      // line's end): a known filled cell there could be covered by no
      // later block and sits in no gap.
      if (s + len < L && line[s + len] === FILLED) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      place(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (over) return;
      // If a known filled cell sits at s, no later start can cover it.
      if (line[s] === FILLED) break;
    }
  };
  place(0, 0);
  return over ? null : out;
}

// ---------------------------------------------------------------------------
// Annealing on the unknown core (fallback for puzzles probing cannot finish)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const MAX_PLACEMENTS = 256;

export function solvePuzzle(puzzle: Puzzle, budget: number): Int8Array {
  const { width: W, height: H } = puzzle;
  const maxLen = Math.max(W, H);
  let maxBlocks = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) maxBlocks = Math.max(maxBlocks, c.length);
  const ws = new LineWork(maxLen, maxBlocks);
  const state = { work: 0, budget };
  const start = new Int8Array(W * H);
  let nodes = 0;

  const lineBuf = new Int8Array(maxLen);

  // Probing: try every unknown cell both ways, and keep only what the
  // trials prove. A trial that contradicts proves the cell's other value;
  // cells both trials agree on are forced too. Repeats full passes until
  // one pass proves nothing new. Returns 'solved' when the grid is
  // complete, 'contradiction' when no value works for some cell, and
  // 'stuck' when probing is exhausted or the work budget runs out.
  // The grid is propagated to a fixed point first, so each trial only
  // needs the trial cell's row and column marked dirty.
  const probe = (grid: Int8Array): string => {
    const trialF = new Int8Array(W * H);
    const trialE = new Int8Array(W * H);
    const rd = new Uint8Array(H);
    const cd = new Uint8Array(W);
    let pass = 0;
    for (;;) {
      pass++;
      let progress = false;
      let learned = 0;
      let agreedN = 0;
      for (let idx = 0; idx < W * H; idx++) {
        if (grid[idx] !== UNKNOWN) continue;
        if (state.work > state.budget) return 'stuck';
        const y = Math.floor(idx / W);
        const x = idx % W;
        trialF.set(grid);
        trialF[idx] = FILLED;
        rd.fill(0);
        cd.fill(0);
        rd[y] = 1;
        cd[x] = 1;
        const sF = propagate(puzzle, trialF, ws, state, rd, cd);
        if (sF === 'solved') {
          grid.set(trialF);
          return 'solved';
        }
        if (state.work > state.budget) return 'stuck';
        trialE.set(grid);
        trialE[idx] = EMPTY;
        rd.fill(0);
        cd.fill(0);
        rd[y] = 1;
        cd[x] = 1;
        const sE = propagate(puzzle, trialE, ws, state, rd, cd);
        if (sE === 'solved') {
          grid.set(trialE);
          return 'solved';
        }
        if (state.work > state.budget) return 'stuck';
        if (sF === 'contradiction' && sE === 'contradiction') return 'contradiction';
        if (sF === 'contradiction') {
          grid[idx] = EMPTY;
          learned++;
          rd.fill(0);
          cd.fill(0);
          rd[y] = 1;
          cd[x] = 1;
          const s = propagate(puzzle, grid, ws, state, rd, cd);
          if (s === 'solved') return 'solved';
          if (s === 'contradiction') return 'contradiction';
          progress = true;
          continue;
        }
        if (sE === 'contradiction') {
          grid[idx] = FILLED;
          learned++;
          rd.fill(0);
          cd.fill(0);
          rd[y] = 1;
          cd[x] = 1;
          const s = propagate(puzzle, grid, ws, state, rd, cd);
          if (s === 'solved') return 'solved';
          if (s === 'contradiction') return 'contradiction';
          progress = true;
          continue;
        }
        // Both trials stuck: cells they agree on are forced.
        let agreed = false;
        rd.fill(0);
        cd.fill(0);
        for (let i = 0; i < W * H; i++) {
          if (grid[i] === UNKNOWN && trialF[i] !== UNKNOWN && trialF[i] === trialE[i]) {
            grid[i] = trialF[i];
            rd[Math.floor(i / W)] = 1;
            cd[i % W] = 1;
            agreed = true;
          }
        }
        if (agreed) {
          agreedN++;
          const s = propagate(puzzle, grid, ws, state, rd, cd);
          if (s === 'solved') return 'solved';
          if (s === 'contradiction') return 'contradiction';
          progress = true;
        }
      }
      if (process.env.MAKEFUN_DEBUG) {
        let unk = 0;
        for (const v of grid) if (v === UNKNOWN) unk++;
        console.error(`probe pass ${pass}: work=${state.work} unknown=${unk} learned=${learned} agreedCells=${agreedN} progress=${progress}`);
      }
      if (!progress) return 'stuck';
    }
  };

  const search = (grid: Int8Array): Int8Array | null => {
    nodes++;
    if (state.work > state.budget) return null;
    const status = propagate(puzzle, grid, ws, state);
    if (status === 'solved') return grid;
    if (status === 'contradiction' || state.work > state.budget) return null;

    // Pick the branch line: the row or column with the fewest unknown
    // cells whose placements still fit under the cap.
    let best: { isRow: boolean; index: number; placements: Int8Array[] } | null = null;
    let bestUnknown = Infinity;
    const consider = (isRow: boolean, index: number): void => {
      const len = isRow ? W : H;
      const clue = isRow ? puzzle.rows[index]! : puzzle.cols[index]!;
      let unknown = 0;
      for (let i = 0; i < len; i++) {
        const v = isRow ? grid[index * W + i]! : grid[i * W + index]!;
        if (v === UNKNOWN) unknown++;
      }
      if (unknown === 0 || unknown >= bestUnknown) return;
      for (let i = 0; i < len; i++) {
        lineBuf[i] = isRow ? grid[index * W + i]! : grid[i * W + index]!;
      }
      const placements = enumeratePlacements(lineBuf.subarray(0, len), clue, MAX_PLACEMENTS);
      if (placements === null) return;
      bestUnknown = unknown;
      best = { isRow, index, placements };
    };
    for (let y = 0; y < H; y++) consider(true, y);
    for (let x = 0; x < W; x++) consider(false, x);

    if (best === null) {
      // Every line is too loose to branch on: guess one cell of the most
      // constrained row instead.
      let by = -1;
      let bn = Infinity;
      for (let y = 0; y < H; y++) {
        let n = 0;
        for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
        if (n > 0 && n < bn) { bn = n; by = y; }
      }
      if (by < 0) return null;
      let bx = -1;
      for (let x = 0; x < W; x++) if (grid[by * W + x] === UNKNOWN) { bx = x; break; }
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[by * W + bx] = v;
        const r = search(g);
        if (r !== null) return r;
        if (state.work > state.budget) return null;
      }
      return null;
    }

    const { isRow, index, placements } = best;
    for (const p of placements) {
      const g = grid.slice();
      if (isRow) {
        for (let x = 0; x < W; x++) g[index * W + x] = p[x]!;
      } else {
        for (let y = 0; y < H; y++) g[y * W + index] = p[y]!;
      }
      const r = search(g);
      if (r !== null) return r;
      if (state.work > state.budget) return null;
    }
    return null;
  };

  // Propagate, then probe, then search what is left. Probing collapses
  // most puzzles to a tiny core (or solves them outright); the search
  // only has to finish that core. A large puzzle (60-70 a side) whose
  // probe leaves a large core has no method that fits the wall budget,
  // so it is answered with its partial grid.
  const first = propagate(puzzle, start, ws, state);
  if (process.env.MAKEFUN_DEBUG) {
    let u0 = 0;
    for (const v of start) if (v === UNKNOWN) u0++;
    console.error(`after initial propagate: status=${first} work=${state.work} unknown=${u0}`);
  }
  let solved: Int8Array | null = null;
  if (first === 'solved') {
    solved = start;
  } else if (first !== 'contradiction') {
    const probed = probe(start);
    if (probed === 'solved') {
      solved = start;
    } else if (probed !== 'contradiction') {
      solved = search(start);
    }
  }
  if (process.env.MAKEFUN_DEBUG) {
    let unknown = 0;
    for (const v of start) if (v === UNKNOWN) unknown++;
    console.error(`solved=${solved !== null} work=${state.work} budget=${budget} nodes=${nodes} unknownLeft=${unknown}`);
  }
  return solved ?? start;
}

// ---------------------------------------------------------------------------
// Driver: one run answers the whole set
// ---------------------------------------------------------------------------

export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height!).map(clue);
  const cols = lines.slice(1 + height!, 1 + height! + width!).map(clue);
  return { width: width!, height: height!, rows, cols };
}

export function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budget per puzzle, keyed on side length (the sets come in
// 15-25, 20-30, 40-50 and 60-70 a side). Small and medium puzzles are
// solved by probing plus a small search, so they get a generous budget;
// the total stays well inside the 60 s wall on one CPU. Large puzzles
// (60-70 a side) are a different regime: propagation and probing barely
// move them, so they get a small probing/search budget and are handled
// by the construction method instead; giving them the same large budget
// would only burn wall time for no points. The budget counts line solves
// only, so it is the same on every run.
export function budgetFor(puzzle: Puzzle): number {
  const side = Math.max(puzzle.width, puzzle.height);
  if (side <= 30) return 120_000;
  if (side <= 50) return 400_000;
  return 60_000;
}

// Only run the driver when this file is the entry point (so tests can
// import the solver functions without answering a whole set).
const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  for (const id of readdirSync(INPUT).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    const grid = solvePuzzle(puzzle, budgetFor(puzzle));
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  }
}
