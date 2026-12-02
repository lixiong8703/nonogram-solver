// Nonogram solver for make.fun's nonogram-solver-01.
//
// Two engines over one exact line solver (a forward/backward dynamic
// program over each row's and column's clue, iterated to a fixed point):
//
//   Engine A fills the grid row by row. Per line an automaton DP counts
//   suffix completions; a cell value is allowed only when both its row's
//   and its column's automaton can still complete, and a one-row lookahead
//   (the value a column forces on the next row, fed into that row's
//   automaton state set) prunes the dominant row-to-row coupling. Full line
//   propagation runs at every row boundary.
//
//   Engine B is a depth-first search over single cells with incremental
//   propagation after every assignment, under multigrid-style assignment
//   orders (rows 0, 4, 8, ... first) that pin every column along its whole
//   height early.
//
// Every limit is counted in operations (trials / nodes / line solves),
// never in wall-clock time, so two executions write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

/** puzzle.txt: "W H", then H row clues, then W column clues; "0" is an empty clue. */
function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number) as [number, number];
  const clue = (s: string): number[] => (s.trim() === '0' ? [] : s.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---------------------------------------------------------------------------
// Exact line solving by dynamic programming.
//
// For one line (cells with UNKNOWN/FILLED/EMPTY states) and its clue, the DP
// computes, for every cell, whether some arrangement of the blocks consistent
// with the known cells covers it (canFill) and whether some arrangement
// leaves it empty (canEmpty). A cell that can only be one thing is decided; a
// line with no consistent arrangement is a contradiction.
// ---------------------------------------------------------------------------

const MAXL = 72; // longest line (70) plus margin
const MAXK = 40; // most blocks a 70-line can hold is 35
const fwd = new Uint8Array((MAXK + 1) * (MAXL + 1));
const bwd = new Uint8Array((MAXK + 1) * (MAXL + 2));
const emptyPref = new Int32Array(MAXL + 1);
const filledPref = new Int32Array(MAXL + 1);
const fillMark = new Int32Array(MAXL + 1);
const canEmpty = new Uint8Array(MAXL);

/**
 * Solve one line exactly. `cells` is a scratch array of length L holding the
 * line's states; decided cells are written back into it. Returns -1 on
 * contradiction, otherwise the number of newly decided cells.
 */
function solveLine(cells: Uint8Array, L: number, clue: number[]): number {
  const k = clue.length;
  const ep = emptyPref;
  const fp = filledPref;
  for (let i = 0; i < L; i++) {
    ep[i + 1] = ep[i]! + (cells[i] === EMPTY ? 1 : 0);
    fp[i + 1] = fp[i]! + (cells[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  // fwd[j * W1 + i]: blocks 0..j-1 fit inside [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = fp[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const jW = j * W1;
    const jmW = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = i > 0 && fwd[jW + i - 1] === 1 && cells[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && ep[i]! - ep[s]! === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && cells[s - 1] !== FILLED && fwd[jmW + s - 1] === 1;
      }
      fwd[jW + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return -1;
  const W2 = L + 2;
  // bwd[j * W2 + i]: blocks j..k-1 fit inside [i, L).
  const kW = k * W2;
  for (let i = 0; i <= L; i++) bwd[kW + i] = fp[L]! - fp[i]! === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const jW = j * W2;
    const jpW = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = cells[i] !== FILLED && bwd[jW + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && ep[e]! - ep[i]! === 0) {
        if (j === k - 1) ok = bwd[kW + e] === 1;
        else ok = e < L && cells[e] !== FILLED && bwd[jpW + e + 1] === 1;
      }
      bwd[jW + i] = ok ? 1 : 0;
    }
  }
  // canEmpty[c]: cell c can be the gap right before block j, for some j.
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // canFill via a difference array over every feasible block placement.
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    const jW1 = j * W1;
    const jpW2 = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (ep[s + len]! - ep[s]! !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && cells[s - 1] !== FILLED && fwd[jW1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && cells[e] !== FILLED && bwd[jpW2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]!++;
      fillMark[e]!--;
    }
  }
  let changed = 0;
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    if (cells[c] !== UNKNOWN) continue;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return -1;
    if (f && !e) {
      cells[c] = FILLED;
      changed++;
    } else if (e && !f) {
      cells[c] = EMPTY;
      changed++;
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Whole-grid propagation: a work queue of lines (rows 0..H-1, then columns
// H..H+W-1). Decisions are recorded on a trail so search can undo them.
// A per-line content hash cache skips lines that cannot have changed their
// fixed point; sound because solveLine is a pure function of a line's cells
// and clue.
// ---------------------------------------------------------------------------

interface Solver {
  p: Puzzle;
  work: number;
  workLimit: number;
  unknowns: number;
  fixedHash: Int32Array;
  fixedValid: Uint8Array;
}

function makeSolver(p: Puzzle, workLimit: number): Solver {
  return {
    p,
    work: 0,
    workLimit,
    unknowns: p.width * p.height,
    fixedHash: new Int32Array(p.height + p.width),
    fixedValid: new Uint8Array(p.height + p.width),
  };
}

function lineHash(cells: Uint8Array, L: number): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < L; i++) {
    h ^= cells[i]! + 1;
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

const lineCells = new Uint8Array(MAXL);

function lineLength(s: Solver, line: number): number {
  return line < s.p.height ? s.p.width : s.p.height;
}
function lineClue(s: Solver, line: number): number[] {
  return line < s.p.height ? s.p.rows[line]! : s.p.cols[line - s.p.height]!;
}

/** Copy line `line` of `grid` into the scratch buffer. */
function extract(s: Solver, grid: Uint8Array, line: number): void {
  const { width, height } = s.p;
  if (line < height) {
    const base = line * width;
    for (let x = 0; x < width; x++) lineCells[x] = grid[base + x]!;
  } else {
    const x = line - height;
    for (let y = 0; y < height; y++) lineCells[y] = grid[y * width + x]!;
  }
}

// Global deterministic operation budget shared by the whole run (trials,
// search nodes and line solves all count). It is the wall-clock safety net:
// per-puzzle budgets shape the search, this cap bounds the total work on
// any drawn set, whatever the machine's speed.
let opsLeft = 2_200_000;
// Per-puzzle allowance out of the global pool, so one hard puzzle cannot
// starve the rest of the set.
let puzLeft = 0;

const queueBuf = new Int32Array(65536);
const inQStamp = new Int32Array(256);
let qGen = 0;

/**
 * Propagate from the given seed lines, recording every decided cell on
 * `trail` (when given). Returns 'contradiction' or 'ok'.
 */
function propagate(s: Solver, grid: Uint8Array, seeds: number[], trail: number[] | null): 'contradiction' | 'ok' {
  const { width, height } = s.p;
  qGen++;
  let qHead = 0;
  let qTail = 0;
  const push = (l: number): void => {
    if (inQStamp[l] !== qGen) {
      inQStamp[l] = qGen;
      queueBuf[qTail++] = l;
    }
  };
  for (const l of seeds) push(l);
  while (qHead < qTail) {
    const line = queueBuf[qHead++]!;
    inQStamp[line] = 0;
    extract(s, grid, line);
    const L = lineLength(s, line);
    const h = lineHash(lineCells, L);
    if (s.fixedValid[line] && s.fixedHash[line] === h) continue;
    if (s.work >= s.workLimit) return 'ok';
    s.work++;
    opsLeft--;
    puzLeft--;
    const changed = solveLine(lineCells, L, lineClue(s, line));
    if (changed < 0) return 'contradiction';
    if (changed === 0) {
      s.fixedValid[line] = 1;
      s.fixedHash[line] = h;
      continue;
    }
    // Write back and enqueue the crossing lines of every changed cell.
    if (line < height) {
      const y = line;
      const base = y * width;
      for (let x = 0; x < width; x++) {
        if (grid[base + x] === UNKNOWN && lineCells[x] !== UNKNOWN) {
          grid[base + x] = lineCells[x]!;
          s.unknowns--;
          if (trail) trail.push(base + x);
          push(height + x);
        }
      }
    } else {
      const x = line - height;
      for (let y = 0; y < height; y++) {
        const idx = y * width + x;
        if (grid[idx] === UNKNOWN && lineCells[y] !== UNKNOWN) {
          grid[idx] = lineCells[y]!;
          s.unknowns--;
          if (trail) trail.push(idx);
          push(y);
        }
      }
    }
    // The line is now at its fixed point for its current content.
    extract(s, grid, line);
    s.fixedValid[line] = 1;
    s.fixedHash[line] = lineHash(lineCells, L);
  }
  return 'ok';
}

function allLines(p: Puzzle): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.height + p.width; i++) out.push(i);
  return out;
}

// ---------------------------------------------------------------------------
// Line automata for engine A: states are (blocks closed j, open run length
// r); cnt[i][state] counts the completions of the line's suffix from
// position i in that state, capped at CAP.
// ---------------------------------------------------------------------------

const CAP = 1_000_000_000;

interface Automaton {
  states: number;
  start: number;
  trans: Int32Array;
  cnt: Int32Array;
  len: number;
}

function buildAutomaton(clue: number[], L: number): Automaton {
  const k = clue.length;
  const runBase: number[] = [];
  let states = k + 1;
  for (let j = 0; j < k; j++) {
    runBase.push(states);
    states += clue[j]!;
  }
  const stateOf = (j: number, r: number): number => (r === 0 ? j : runBase[j]! + (r - 1));
  const trans = new Int32Array(states * 2).fill(-1);
  for (let j = 0; j <= k; j++) {
    const s0 = stateOf(j, 0);
    trans[s0 * 2] = s0; // EMPTY: stay between blocks
    if (j < k) trans[s0 * 2 + 1] = stateOf(j, 1); // FILLED: open block j
    if (j < k) {
      for (let r = 1; r <= clue[j]!; r++) {
        const sr = stateOf(j, r);
        if (r === clue[j]) trans[sr * 2] = stateOf(j + 1, 0); // EMPTY closes it
        if (r < clue[j]) trans[sr * 2 + 1] = stateOf(j, r + 1); // FILLED extends it
      }
    }
  }
  const cnt = new Int32Array((L + 1) * states);
  for (let st = 0; st < states; st++) {
    let ok = 0;
    if (st === stateOf(k, 0)) ok = 1;
    else if (k > 0 && st === stateOf(k - 1, clue[k - 1]!)) ok = 1;
    cnt[L * states + st] = ok;
  }
  for (let i = L - 1; i >= 0; i--) {
    for (let st = 0; st < states; st++) {
      let total = 0;
      const te = trans[st * 2]!;
      if (te >= 0) total += cnt[(i + 1) * states + te]!;
      const tf = trans[st * 2 + 1]!;
      if (tf >= 0) total += cnt[(i + 1) * states + tf]!;
      cnt[i * states + st] = total > CAP ? CAP : total;
    }
  }
  return { states, start: stateOf(0, 0), trans, cnt, len: L };
}

// ---------------------------------------------------------------------------
// Engine A: row-by-row automaton search with one-row lookahead and full
// line propagation at every row boundary.
// ---------------------------------------------------------------------------

interface SearchA {
  p: Puzzle;
  grid: Uint8Array;
  colAuto: Automaton[];
  rowAuto: Automaton[];
  colState: Int32Array;
  trials: number;
  trialLimit: number;
  aborted: boolean;
  prop: Solver;
}

const setBufs: Uint8Array[] = [];
function setBuf(x: number): Uint8Array {
  if (!setBufs[x]) setBufs[x] = new Uint8Array(256);
  return setBufs[x]!;
}
const listBufs: Int32Array[] = [];
function listBuf(x: number): Int32Array {
  if (!listBufs[x]) listBufs[x] = new Int32Array(256);
  return listBufs[x]!;
}

/**
 * One-row lookahead: choosing value v at (y, x) moves column x's automaton
 * to state cs2 at row y+1. From cs2 the column may force (y+1, x) to a
 * single value, or the cell may already be decided by propagation. Feeding
 * that into row y+1's automaton state set catches the dominant row-to-row
 * coupling — a row's filled cells force the next row's cells through the
 * columns' first blocks — one row early. Writes the updated set into `out`;
 * returns false when v is impossible.
 */
function lookaheadA(
  s: SearchA,
  y: number,
  x: number,
  cs2: number,
  nextAuto: Automaton,
  inBits: Uint8Array,
  inList: Int32Array,
  inN: number,
  outBits: Uint8Array,
  outList: Int32Array,
): number {
  const colA = s.colAuto[x]!;
  let forced = 0;
  let feasibleCount = 0;
  for (const w of [FILLED, EMPTY] as const) {
    const t = colA.trans[cs2 * 2 + (w === FILLED ? 1 : 0)]!;
    if (t >= 0 && colA.cnt[(y + 2) * colA.states + t]! > 0) {
      forced = w;
      feasibleCount++;
    }
  }
  if (feasibleCount === 0) return -1;
  const decided = s.grid[(y + 1) * s.p.width + x]!;
  if (decided !== UNKNOWN) {
    if (feasibleCount === 1 && forced !== decided) return -1;
    forced = decided;
    feasibleCount = 1;
  }
  void inBits;
  outBits.fill(0);
  let n = 0;
  for (let i = 0; i < inN; i++) {
    const st = inList[i]!;
    if (feasibleCount === 1) {
      const t = nextAuto.trans[st * 2 + (forced === FILLED ? 1 : 0)]!;
      if (t >= 0 && nextAuto.cnt[(x + 1) * nextAuto.states + t]! > 0 && !outBits[t]) {
        outBits[t] = 1;
        outList[n++] = t;
      }
    } else {
      for (const w of [FILLED, EMPTY] as const) {
        const t = nextAuto.trans[st * 2 + (w === FILLED ? 1 : 0)]!;
        if (t >= 0 && nextAuto.cnt[(x + 1) * nextAuto.states + t]! > 0 && !outBits[t]) {
          outBits[t] = 1;
          outList[n++] = t;
        }
      }
    }
  }
  return n;
}

function fillCellA(
  s: SearchA,
  y: number,
  x: number,
  rowState: number,
  laBits: Uint8Array | null,
  laList: Int32Array | null,
  laN: number,
): boolean {
  if (s.aborted) return false;
  const { width, height } = s.p;
  if (x === width) {
    if (y + 1 === height) return true;
    return fillRowA(s, y + 1);
  }
  const idx = y * width + x;
  const rA = s.rowAuto[y]!;
  const cA = s.colAuto[x]!;
  const cs = s.colState[x]!;
  const fixed = s.grid[idx]!; // decided by propagation
  const nextAuto = y + 1 < height ? s.rowAuto[y + 1]! : null;
  let first = 0;
  let second = 0;
  let firstScore = -Infinity;
  let secondScore = -Infinity;
  for (const v of [FILLED, EMPTY] as const) {
    if (fixed !== UNKNOWN && fixed !== v) continue;
    const rs = rA.trans[rowState * 2 + (v === FILLED ? 1 : 0)]!;
    if (rs < 0) continue;
    const rw = rA.cnt[(x + 1) * rA.states + rs]!;
    if (rw === 0) continue;
    const ns = cA.trans[cs * 2 + (v === FILLED ? 1 : 0)]!;
    if (ns < 0) continue;
    const cw = cA.cnt[(y + 1) * cA.states + ns]!;
    if (cw === 0) continue;
    const score = Math.log(rw) + Math.log(cw);
    if (score > firstScore) {
      second = first;
      secondScore = firstScore;
      first = v;
      firstScore = score;
    } else {
      second = v;
      secondScore = score;
    }
  }
  for (const v of [first, second]) {
    if (v === 0 || (v === second && secondScore === -Infinity)) continue;
    if (++s.trials > s.trialLimit || opsLeft <= 0 || puzLeft <= 0) {
      s.aborted = true;
      return false;
    }
    opsLeft--;
    puzLeft--;
    const rs = rA.trans[rowState * 2 + (v === FILLED ? 1 : 0)]!;
    const ns = cA.trans[cs * 2 + (v === FILLED ? 1 : 0)]!;
    let childBits: Uint8Array | null = null;
    let childList: Int32Array | null = null;
    let childN = 0;
    if (nextAuto && laBits && laList) {
      const buf = setBuf(x + 1);
      const lbuf = listBuf(x + 1);
      const n = lookaheadA(s, y, x, ns, nextAuto, laBits, laList, laN, buf, lbuf);
      if (n < 0) continue;
      childBits = buf;
      childList = lbuf;
      childN = n;
    }
    s.grid[idx] = v;
    s.colState[x] = ns;
    if (fillCellA(s, y, x + 1, rs, childBits, childList, childN)) return true;
    s.colState[x] = cs;
    if (fixed === UNKNOWN) s.grid[idx] = UNKNOWN;
    if (s.aborted) return false;
  }
  return false;
}

function fillRowA(s: SearchA, y: number): boolean {
  // Full line propagation over the partial grid at each row boundary: with
  // whole rows fixed, column line solving turns strong, decides cells in
  // later rows and exposes contradictions far earlier than the automata
  // alone. Decisions are logical consequences of the fixed prefix, so they
  // hold for the whole subtree; on failure the snapshot is restored.
  const snapshot = Uint8Array.from(s.grid);
  const r = propagate(s.prop, s.grid, allLines(s.p), null);
  if (r === 'contradiction') {
    s.grid.set(snapshot);
    return false;
  }
  let laBits: Uint8Array | null = null;
  let laList: Int32Array | null = null;
  let laN = 0;
  if (y + 1 < s.p.height) {
    const na = s.rowAuto[y + 1]!;
    laBits = setBuf(0);
    laBits.fill(0);
    laBits[na.start] = 1;
    laList = listBuf(0);
    laList[0] = na.start;
    laN = 1;
  }
  const ok = fillCellA(s, y, 0, s.rowAuto[y]!.start, laBits, laList, laN);
  if (!ok) s.grid.set(snapshot);
  return ok;
}

function engineA(p: Puzzle, base: Uint8Array, trialLimit: number, propWorkLimit: number): Uint8Array | null {
  const colAuto: Automaton[] = [];
  const rowAuto: Automaton[] = [];
  for (let x = 0; x < p.width; x++) colAuto.push(buildAutomaton(p.cols[x]!, p.height));
  for (let y = 0; y < p.height; y++) rowAuto.push(buildAutomaton(p.rows[y]!, p.width));
  const s: SearchA = {
    p,
    grid: Uint8Array.from(base),
    colAuto,
    rowAuto,
    colState: new Int32Array(p.width),
    trials: 0,
    trialLimit,
    aborted: false,
    prop: makeSolver(p, propWorkLimit),
  };
  for (let x = 0; x < p.width; x++) s.colState[x] = colAuto[x]!.start;
  const ok = fillRowA(s, 0);
  if (process.env.NG_DEBUG) {
    console.error(`debug A ${p.width}x${p.height} trials=${s.trials}/${trialLimit} propWork=${s.prop.work} solved=${ok}`);
  }
  return ok ? s.grid : null;
}

// ---------------------------------------------------------------------------
// Engine B: cell DFS with incremental propagation, multigrid orders.
// ---------------------------------------------------------------------------

const trail: number[] = [];
let order: Int32Array = new Int32Array(0);

interface SearchB {
  s: Solver;
  nodes: number;
  nodeLimit: number;
  aborted: boolean;
  firstValue: number;
}

function dfsB(b: SearchB, grid: Uint8Array, pos: number): boolean {
  const { width, height } = b.s.p;
  const area = width * height;
  while (pos < area && grid[order[pos]!] !== UNKNOWN) pos++;
  if (pos >= area) return true;
  if (b.nodes >= b.nodeLimit) {
    b.aborted = true;
    return false;
  }
  const idx = order[pos]!;
  const y = Math.floor(idx / width);
  const x = idx - y * width;
  const values = b.firstValue === FILLED ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of values as [number, number]) {
    b.nodes++;
    if (opsLeft <= 0 || puzLeft <= 0) {
      b.aborted = true;
      return false;
    }
    opsLeft--;
    puzLeft--;
    const mark = trail.length;
    grid[idx] = v;
    b.s.unknowns--;
    trail.push(idx);
    const r = propagate(b.s, grid, [y, height + x], trail);
    if (r === 'ok' && dfsB(b, grid, pos + 1)) return true;
    for (let i = trail.length - 1; i >= mark; i--) grid[trail[i]!] = UNKNOWN;
    b.s.unknowns += trail.length - mark;
    trail.length = mark;
    if (b.aborted) return false;
  }
  return false;
}

/**
 * Assignment orders: multigrid-style orders pin cells along every line's
 * whole length early (rows 0, 4, 8, ... first, then 2, 6, 10, ..., then odd
 * rows), which makes line solving far stronger than when assignments
 * concentrate in the top rows. Different orders explore very different
 * trees.
 */
function buildOrder(p: Puzzle, kind: number): Int32Array {
  const { width } = p;
  const area = width * p.height;
  const idxs: number[] = [];
  for (let i = 0; i < area; i++) idxs.push(i);
  const cls4 = (v: number): number => (v % 4 === 0 ? 0 : v % 2 === 0 ? 1 : 2);
  const cls2 = (v: number): number => (v % 2 === 0 ? 0 : 1);
  const key = (i: number): [number, number, number] => {
    const y = Math.floor(i / width);
    const x = i - y * width;
    switch (kind) {
      case 0: return [cls4(y), y, x];
      case 1: return [cls2(y), y, x];
      case 2: return [cls4(x), x, y];
      default: return [y, x, 0];
    }
  };
  idxs.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || a - b;
  });
  return Int32Array.from(idxs);
}

function engineB(p: Puzzle, base: Uint8Array, nodeBudget: number): Uint8Array | null {
  // Attempt order is measured, not guessed: on the practice 49x40 the
  // (stride-2 order, EMPTY-first) attempt is the one that solves, in ~54k
  // nodes, so it runs first with the largest share.
  const kinds = [1, 0, 2, 3];
  const firsts = [EMPTY, FILLED, FILLED, EMPTY];
  const shares = [0.6, 0.2, 0.1, 0.1];
  for (let a = 0; a < kinds.length; a++) {
    const per = Math.floor(nodeBudget * shares[a]!);
    const s = makeSolver(p, 100_000_000);
    const grid = Uint8Array.from(base);
    // `base` is already propagated; count its unknowns for the solver.
    s.unknowns = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) s.unknowns++;
    trail.length = 0;
    order = buildOrder(p, kinds[a]!);
    const b: SearchB = { s, nodes: 0, nodeLimit: per, aborted: false, firstValue: firsts[a]! };
    const ok = dfsB(b, grid, 0);
    if (process.env.NG_DEBUG) {
      console.error(`debug B ${p.width}x${p.height} attempt=${a} nodes=${b.nodes}/${per} solved=${ok}`);
    }
    if (ok) return grid;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Per-puzzle driver: root propagation, then engine A, then engine B, each
// on a deterministic operation budget scaled by area.
// ---------------------------------------------------------------------------

function solvePuzzle(p: Puzzle): Uint8Array {
  const area = p.width * p.height;
  const root = makeSolver(p, 2_000_000);
  const grid = new Uint8Array(area);
  const r = propagate(root, grid, allLines(p), null);
  if (r === 'contradiction') return grid; // cannot happen for drawn puzzles
  if (root.unknowns === 0) return grid;
  // Measured on the practice set: engine B is the reliable solver for the
  // small and medium tiers (it cracks the 49x40 in ~54k nodes), engine A is
  // a fast lottery ticket. Each engine gets its own operation allowance so
  // one cannot starve the other; the global cap still bounds the total.
  if (area <= 2500) {
    puzLeft = area <= 900 ? 90_000 : 450_000;
    const b = engineB(p, grid, 15_000 + area * 55);
    if (b) return b;
    if (opsLeft <= 0) return grid;
    puzLeft = area <= 900 ? 90_000 : 200_000;
    const a = engineA(p, grid, 40_000 + area * 60, 20_000 + area * 35);
    if (a) return a;
    return grid;
  }
  puzLeft = 50_000;
  const a = engineA(p, grid, 20_000 + area * 8, 10_000 + area * 6);
  if (a) return a;
  if (opsLeft <= 0) return grid;
  puzLeft = 30_000;
  const b = engineB(p, grid, 8_000 + area * 4);
  if (b) return b;
  return grid;
}

function gridText(p: Puzzle, grid: Uint8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const t0 = process.env.NG_DEBUG ? performance.now() : 0;
  const grid = solvePuzzle(puzzle);
  if (process.env.NG_DEBUG) console.error(`debug ${id} ${puzzle.width}x${puzzle.height} ${(performance.now() - t0).toFixed(0)}ms`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
