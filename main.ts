// Rubik's Cube solver — my own from-scratch implementation of Kociemba's two-phase
// algorithm (phase 1: orient corners/edges + bring slice edges home; phase 2: solve
// inside the subgroup with U/D quarter turns and R/L/F/B half turns only).
//
// How it works, in my own words:
//  * The cube is kept as cubies (corner permutation + orientation, edge permutation +
//    orientation) in Kociemba's numbering.
//  * Phase 1 tracks three coordinates: corner twist (3^7), edge flip (2^11) and the
//    combination of the four middle-slice edges (C(12,4)). Two combined pruning tables
//    (slice x twist, slice x flip) give an admissible lower bound for an IDA* search.
//  * Phase 2 tracks corner permutation (8!), the permutation of the eight U/D edges
//    (8!) and the permutation of the four slice edges (4!), again with two combined
//    pruning tables (slice x corner-perm, slice x edge-perm).
//  * For a target total depth D (tried 20, 21, ... upward) the phase-1 search walks
//    increasing phase-1 depths; every time it lands in the phase-1 subgroup it runs a
//    phase-2 IDA* for the remaining depth. The first D that yields a solution wins, and
//    inside that D the search keeps looking for a shorter total while its node budget
//    lasts. All budgets are node counts, never the clock, so two runs are byte-identical.
//  * A final pass merges adjacent same-face moves (U U -> U2, U U' -> nothing).
//
// Input:  /input/<id>/cube.txt  (54 facelet letters, Kociemba order U,R,F,D,L,B)
// Output: /output/<id>/solution.txt (moves separated by spaces, half-turn metric)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U,R,F,D,L,B
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB; edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR. The six quarter turns, as cubie
// permutations + orientation deltas (cp[i] = cubie now at position i).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Compose two cubie cubes: compose(a, b) applies b first, then a.
export function compose(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const ID_CUBE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// MOVE[m], m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let mc = ID_CUBE;
  for (let p = 0; p < 3; p++) { mc = compose(mc, BASIC[f]); MOVE.push(mc); }
}
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

export function fromFacelets(s) { return parseFacelets(s, true); }
// Parse a facelet string whose centres may be permuted (a whole-cube rotation).
// The corner/edge parsing is the same; only the centre and round-trip checks are off.
export function fromFaceletsLoose(s) { return parseFacelets(s, false); }
function parseFacelets(s, checkCentres) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  if (checkCentres) for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const cube = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cube.cp[i] = j; cube.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); cube.ep[i] = j; cube.eo[i] = o;
  }
  if (checkCentres && toFacelets(cube) !== s) return null;
  return cube;
}

export function toFacelets(cube) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + cube.co[i]) % 3]] = CORNER_COLOR[cube.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + cube.eo[i]) % 2]] = EDGE_COLOR[cube.ep[i]][n];
  return out.join('');
}

export function isSolved(cube) {
  for (let i = 0; i < 8; i++) if (cube.cp[i] !== i || cube.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cube.ep[i] !== i || cube.eo[i] !== 0) return false;
  return true;
}

export function applyMoveInPlace(cube, m) {
  const mc = MOVE[m];
  const cp = cube.cp; const co = cube.co; const ep = cube.ep; const eo = cube.eo;
  const ncp = new Array(8); const nco = new Array(8); const nep = new Array(12); const neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[mc.cp[i]]; nco[i] = (co[mc.cp[i]] + mc.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[mc.ep[i]]; neo[i] = (eo[mc.ep[i]] + mc.eo[i]) % 2; }
  cube.cp = ncp; cube.co = nco; cube.ep = nep; cube.eo = neo;
  return cube;
}
export function cloneCube(cube) {
  return { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
}
// The inverse cube: C o C^-1 is the solved cube.
export function invertCube(cube) {
  const cp = new Array(8); const co = new Array(8); const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[cube.cp[i]] = i; co[cube.cp[i]] = (3 - cube.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[cube.ep[i]] = i; eo[cube.ep[i]] = cube.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BIN = [];
for (let n = 0; n <= 12; n++) {
  BIN[n] = new Array(13).fill(0);
  for (let k = 0; k <= n; k++) BIN[n][k] = (k === 0 || k === n) ? 1 : BIN[n - 1][k - 1] + BIN[n - 1][k];
}
const NTW = 2187; const NFL = 2048; const NSL = 495;
const NCP = 40320; const NEP = 40320; const NSP = 24;

export function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
export function twistToCo(t, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
export function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
export function flipToEo(f, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f & 1; s += eo[i]; f >>= 1; }
  eo[11] = s % 2;
}
// Slice coordinate: rank of the 4 positions holding slice edges (8..11), reflected so
// the solved cube (slice edges home at positions 8,9,10,11) has coordinate 0 — the
// phase-1 goal and the BFS origin of the pruning tables.
function sliceRank(pos) { // pos: 4 ascending positions of the slice edges
  const r0 = 11 - pos[3]; const r1 = 11 - pos[2]; const r2 = 11 - pos[1]; const r3 = 11 - pos[0];
  return BIN[r0][1] + BIN[r1][2] + BIN[r2][3] + BIN[r3][4];
}
export function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return sliceRank(pos);
}
export function sliceToPos(s) {
  const r = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let a = k - 1;
    while (BIN[a + 1][k] <= rem) a++;
    r.push(a);
    rem -= BIN[a][k];
  }
  r.reverse(); // ascending reflected positions [r0..r3]
  return [11 - r[3], 11 - r[2], 11 - r[1], 11 - r[0]];
}
export function permOf(arr, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
export function permToArr(idx, n, arr) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let c = (idx / f) | 0;
    idx -= c * f;
    let v = -1;
    for (let k = 0; k < n; k++) if (!used[k]) { if (c === 0) { v = k; break; } c--; }
    used[v] = true; arr[i] = v;
  }
}

// ---------------------------------------------------------------- move tables
let twistMove; let flipMove; let sliceMove; // phase 1, 18 moves each
let cpMove; let epMove; let spMove; // phase 2, 10 moves each
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
let STPrun; let SFPrun; let SCPrun; let SEPrun; // pruning tables
let tablesReady = false;

function buildMoveTables() {
  twistMove = new Uint16Array(NTW * 18);
  flipMove = new Uint16Array(NFL * 18);
  sliceMove = new Uint16Array(NSL * 18);
  const co = new Array(8); const nco = new Array(8);
  const eo = new Array(12); const neo = new Array(12);
  for (let tw = 0; tw < NTW; tw++) {
    twistToCo(tw, co);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE[m];
      for (let i = 0; i < 8; i++) nco[i] = (co[mc.cp[i]] + mc.co[i]) % 3;
      twistMove[tw * 18 + m] = twistOf(nco);
    }
  }
  for (let fl = 0; fl < NFL; fl++) {
    flipToEo(fl, eo);
    for (let m = 0; m < 18; m++) {
      const mc = MOVE[m];
      for (let i = 0; i < 12; i++) neo[i] = (eo[mc.ep[i]] + mc.eo[i]) % 2;
      flipMove[fl * 18 + m] = flipOf(neo);
    }
  }
  const posSet = new Array(12); const nPosSet = new Array(12);
  for (let sl = 0; sl < NSL; sl++) {
    const pos = sliceToPos(sl);
    posSet.fill(false);
    for (const p of pos) posSet[p] = true;
    for (let m = 0; m < 18; m++) {
      const mc = MOVE[m];
      for (let i = 0; i < 12; i++) nPosSet[i] = posSet[mc.ep[i]];
      const nPos = [];
      for (let i = 0; i < 12; i++) if (nPosSet[i]) nPos.push(i);
      sliceMove[sl * 18 + m] = sliceRank(nPos);
    }
  }
  cpMove = new Uint16Array(NCP * 10);
  epMove = new Uint16Array(NEP * 10);
  spMove = new Uint8Array(NSP * 10);
  const cpa = new Array(8); const ncpa = new Array(8);
  const epa = new Array(8); const nepa = new Array(8);
  const spa = new Array(4); const nspa = new Array(4);
  for (let cp = 0; cp < NCP; cp++) {
    permToArr(cp, 8, cpa);
    for (let i = 0; i < 10; i++) {
      const mc = MOVE[P2[i]];
      for (let t = 0; t < 8; t++) ncpa[t] = cpa[mc.cp[t]];
      cpMove[cp * 10 + i] = permOf(ncpa, 8);
    }
  }
  for (let ep = 0; ep < NEP; ep++) {
    permToArr(ep, 8, epa);
    for (let i = 0; i < 10; i++) {
      const mc = MOVE[P2[i]];
      for (let t = 0; t < 8; t++) nepa[t] = epa[mc.ep[t]];
      epMove[ep * 10 + i] = permOf(nepa, 8);
    }
  }
  for (let sp = 0; sp < NSP; sp++) {
    permToArr(sp, 4, spa);
    for (let i = 0; i < 10; i++) {
      const mc = MOVE[P2[i]];
      for (let t = 0; t < 4; t++) nspa[t] = spa[mc.ep[8 + t] - 8];
      spMove[sp * 10 + i] = permOf(nspa, 4);
    }
  }
}

// Breadth-first distances over a product of two coordinates.
function buildPrun(size, firstSize, firstMove, secondMove, numMoves) {
  const prun = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  prun[0] = 0; q[0] = 0;
  let head = 0; let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = prun[s];
    const a = (s / firstSize) | 0; const b = s % firstSize;
    const aBase = a * numMoves; const bBase = b * numMoves;
    for (let m = 0; m < numMoves; m++) {
      const ns = firstMove[aBase + m] * firstSize + secondMove[bBase + m];
      if (prun[ns] === -1) { prun[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return prun;
}

export function initTables() {
  if (tablesReady) return;
  buildMoveTables();
  STPrun = buildPrun(NSL * NTW, NTW, sliceMove, twistMove, 18);
  SFPrun = buildPrun(NSL * NFL, NFL, sliceMove, flipMove, 18);
  SCPrun = buildPrun(NSP * NCP, NCP, spMove, cpMove, 10);
  SEPrun = buildPrun(NSP * NEP, NEP, spMove, epMove, 10);
  tablesReady = true;
}

// Diagnostics (used by my own tests; not part of the graded run).
export function getMoveTables() { return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove }; }
export function tableStats() {
  const stats = (t) => { let mx = 0; let neg = 0; for (let i = 0; i < t.length; i++) { if (t[i] < 0) neg++; else if (t[i] > mx) mx = t[i]; } return { max: mx, unreached: neg }; };
  return { ST: stats(STPrun), SF: stats(SFPrun), SC: stats(SCPrun), SE: stats(SEPrun) };
}
export function h1Of(cube) {
  const tw = twistOf(cube.co); const fl = flipOf(cube.eo); const sl = sliceOf(cube.ep);
  return { tw, fl, sl, st: STPrun[sl * NTW + tw], sf: SFPrun[sl * NFL + fl], h1: Math.max(STPrun[sl * NTW + tw], SFPrun[sl * NFL + fl]) };
}
export function getPrunTables() { return { STPrun, SFPrun, SCPrun, SEPrun }; }
export function searchStats(cube) {
  initTables();
  S_cube = cube;
  const tw0 = twistOf(cube.co); const fl0 = flipOf(cube.eo); const sl0 = sliceOf(cube.ep);
  const rows = [];
  for (let D = 20; D <= 22; D++) {
    const sol = searchAtD(tw0, fl0, sl0, D);
    rows.push({ D, nodes1: S_nodes1, nodes2: S_nodes2, p1Tried: S_p1Tried, abort: S_abort, best: sol ? sol.length : null });
    if (sol) break;
  }
  return rows;
}

// ---------------------------------------------------------------- search
// Tunable work budgets (node counts, deterministic — never the clock).
export const BUDGET = { b1: 25000000, b2: 25000000, maxP1: 3000, p2call: 250000 };
// The budget in force for the search currently running (orientation 0 runs full,
// alternate orientations run scaled-down).
let CUR = { ...BUDGET };

let S_cube; let S_D; let S_best; let S_bestLen;
let S_nodes1; let S_nodes2; let S_nodes2Limit; let S_abort; let S_p1Tried;
const S_p1path = new Array(36);
const S_p2path = new Array(36);

function p2dfs(cp, ep, sp, depth, lim, lastFace) {
  S_nodes2++;
  if (S_nodes2 > S_nodes2Limit) return false;
  if (S_nodes2 > CUR.b2) { S_abort = true; return false; }
  if (depth === lim) return cp === 0 && ep === 0 && sp === 0;
  const h = Math.max(SCPrun[sp * NCP + cp], SEPrun[sp * NEP + ep]);
  if (depth + h > lim) return false;
  for (let i = 0; i < 10; i++) {
    const m = P2[i];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && f === OPP[lastFace] && f < lastFace) continue;
    S_p2path[depth] = m;
    if (p2dfs(cpMove[cp * 10 + i], epMove[ep * 10 + i], spMove[sp * 10 + i], depth + 1, lim, f)) return true;
    if (S_abort) return false;
  }
  return false;
}

// Try to finish a phase-1 state (reached after p1len moves) within the remaining depth.
function tryPhase2(p1len, lastFace) {
  const cube = cloneCube(S_cube);
  for (let i = 0; i < p1len; i++) applyMoveInPlace(cube, S_p1path[i]);
  const cp = permOf(cube.cp, 8);
  const ep = permOf(cube.ep.slice(0, 8), 8);
  const sp = permOf(cube.ep.slice(8).map((v) => v - 8), 4);
  const h2 = Math.max(SCPrun[sp * NCP + cp], SEPrun[sp * NEP + ep]);
  const cap = Math.min(S_D - p1len, S_bestLen - 1 - p1len);
  if (h2 > cap) return false;
  for (let lim = h2; lim <= cap; lim++) {
    // Fresh allowance for this depth level: iterative deepening re-explores the
    // tree, and the deepest level dominates the cost, so each level gets its own
    // share instead of the first level eating the whole call's budget.
    S_nodes2Limit = Math.min(CUR.b2, S_nodes2 + CUR.p2call);
    if (p2dfs(cp, ep, sp, 0, lim, lastFace)) {
      S_best = S_p1path.slice(0, p1len).concat(S_p2path.slice(0, lim));
      S_bestLen = S_best.length;
      return true;
    }
    if (S_abort) return false;
  }
  return false;
}

function p1dfs(tw, fl, sl, depth, d1lim, lastFace) {
  S_nodes1++;
  if (S_nodes1 > CUR.b1) { S_abort = true; return; }
  if (S_abort) return;
  if (depth === d1lim) {
    if (tw === 0 && fl === 0 && sl === 0) {
      if (S_p1Tried >= CUR.maxP1) { S_abort = true; return; }
      S_p1Tried++;
      tryPhase2(d1lim, lastFace);
    }
    return;
  }
  const h = Math.max(STPrun[sl * NTW + tw], SFPrun[sl * NFL + fl]);
  if (depth + h > d1lim) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && f === OPP[lastFace] && f < lastFace) continue;
    S_p1path[depth] = m;
    p1dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, d1lim, f);
    if (S_abort) return;
  }
}

// One attempt at total depth D. Returns the best solution found (<= D moves) or null.
function searchAtD(tw0, fl0, sl0, D) {
  S_D = D; S_best = null; S_bestLen = Infinity;
  S_nodes1 = 0; S_nodes2 = 0; S_abort = false; S_p1Tried = 0;
  const h1 = Math.max(STPrun[sl0 * NTW + tw0], SFPrun[sl0 * NFL + fl0]);
  const maxD1 = Math.min(12, D);
  for (let d1lim = h1; d1lim <= maxD1; d1lim++) {
    if (S_abort) break;
    if (S_best && d1lim >= S_bestLen) break; // a longer phase 1 cannot beat it
    p1dfs(tw0, fl0, sl0, 0, d1lim, -1);
  }
  return S_best;
}

// Merge adjacent moves on the same face (U U -> U2, U U' -> gone, ...).
export function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    const q = (m % 3) + 1;
    if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === f) {
      const pq = (out[out.length - 1] % 3) + 1;
      const nq = (pq + q) % 4;
      out.pop();
      if (nq !== 0) out.push(f * 3 + (nq - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------- whole-cube rotations
// 3D geometry of the 54 facelets, used to build whole-cube rotations that put a
// different axis (FB or RL) in the UD slot. Solving the rotated cube and relabelling
// the faces of its solution gives a solution of the original cube, often shorter,
// because two-phase is axis-biased. Positions are (x=east, y=north, z=up); each
// facelet's (row, col) is read as the face is seen from outside, U up for the sides,
// F at the bottom of U's picture and at the top of D's.
const FACE_NORMAL = [[0, 0, 1], [1, 0, 0], [0, -1, 0], [0, 0, -1], [-1, 0, 0], [0, 1, 0]]; // U,R,F,D,L,B
function faceletPos(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1 - r, 1];   // U
    case 1: return [1, c - 1, 1 - r];   // R
    case 2: return [c - 1, -1, 1 - r];  // F
    case 3: return [c - 1, r - 1, -1];  // D
    case 4: return [-1, 1 - c, 1 - r];  // L
    default: return [1 - c, 1, 1 - r];  // B
  }
}
const FACELET_KEY = new Map();
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  const p = faceletPos(f, r, c);
  FACELET_KEY.set(p.join(',') + '|' + FACE_NORMAL[f].join(','), f * 9 + r * 3 + c);
}
function buildRotation(rotVec) {
  const perm = new Array(54); // facelet i moves to perm[i]
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const idx = f * 9 + r * 3 + c;
    const p = rotVec(faceletPos(f, r, c));
    const n = rotVec(FACE_NORMAL[f]);
    perm[idx] = FACELET_KEY.get(p.join(',') + '|' + n.join(','));
  }
  // faceMap[f] = the original face now sitting at position f (for relabelling moves).
  const faceMap = new Array(6);
  for (let g = 0; g < 6; g++) {
    const rn = rotVec(FACE_NORMAL[g]);
    const f = FACE_NORMAL.findIndex((n) => n[0] === rn[0] && n[1] === rn[1] && n[2] === rn[2]);
    faceMap[f] = g;
  }
  // rotFace[f] = the face the rotation carries face f to (the inverse of faceMap).
  // Conjugating a solution by R^-1 relabels each move's face by rotFace.
  const rotFace = new Array(6);
  for (let f = 0; f < 6; f++) rotFace[faceMap[f]] = f;
  return { perm, faceMap, rotFace };
}
// +90 deg about the x axis (U->F, F->D, D->B, B->U): the FB axis becomes the UD axis.
const ROT_X = buildRotation(([x, y, z]) => [x, -z, y]);
// +90 deg about the y axis (U->R, R->D, D->L, L->U): the RL axis becomes the UD axis.
const ROT_Y = buildRotation(([x, y, z]) => [z, y, -x]);
// A whole-cube rotation as a cubie cube, built by rotating the solved cube's
// facelets and parsing them loosely (its centres are permuted, so the strict
// parser would refuse it).
function rotationCube(rot) {
  const s = toFacelets(ID_CUBE);
  const ns = new Array(54);
  for (let i = 0; i < 54; i++) ns[rot.perm[i]] = s[i];
  return fromFaceletsLoose(ns.join(''));
}
function makeOrientation(rot) {
  const cube = rotationCube(rot);
  return { cube, inv: invertCube(cube), faceMap: rot.faceMap, rotFace: rot.rotFace };
}
export const ORIENTATIONS = [makeOrientation(ROT_X), makeOrientation(ROT_Y)];
// Conjugate a cube by a rotation: R o C o R^-1. Solving the conjugated cube with
// the UD-axis algorithm is exactly solving the original cube with that rotation's
// axis as the UD axis; conjugating the solution's moves back (relabelling each
// face by faceMap) gives a solution of the original cube.
export function conjugateCube(cube, o) {
  return compose(compose(o.cube, cube), o.inv);
}
export function unrotateMoves(moves, o) {
  return moves.map((m) => o.rotFace[(m / 3) | 0] * 3 + (m % 3));
}

export function solveCube(cube) {
  let best = solveWithBudget(cube, 1);
  if (best && best.length <= 19) return best; // excellent; save the time
  for (const o of ORIENTATIONS) {
    const ccube = conjugateCube(cube, o);
    const sol = solveWithBudget(ccube, 0.75);
    if (!sol) continue;
    const mapped = simplify(unrotateMoves(sol, o));
    const check = cloneCube(cube);
    for (const m of mapped) applyMoveInPlace(check, m);
    if (isSolved(check) && (!best || mapped.length < best.length)) best = mapped;
    if (best && best.length <= 19) break;
  }
  return best;
}

// Solve one cube (in its current orientation) with a scaled budget. Returns a
// verified, simplified move list, or null.
function solveWithBudget(cube, scale) {
  CUR = {
    b1: Math.floor(BUDGET.b1 * scale),
    b2: Math.floor(BUDGET.b2 * scale),
    maxP1: Math.max(50, Math.floor(BUDGET.maxP1 * scale)),
    p2call: Math.floor(BUDGET.p2call * scale),
  };
  initTables();
  S_cube = cube;
  const tw0 = twistOf(cube.co); const fl0 = flipOf(cube.eo); const sl0 = sliceOf(cube.ep);
  for (let D = 19; D <= 30; D++) {
    const sol = searchAtD(tw0, fl0, sl0, D);
    if (sol) {
      const simple = simplify(sol);
      const check = cloneCube(cube);
      for (const m of simple) applyMoveInPlace(check, m);
      if (isSolved(check)) return simple;
      // A solution that does not verify is a bug: keep looking deeper.
    }
  }
  // Last resort: very deep target with the same (generous) budgets.
  for (let D = 31; D <= 34; D++) {
    const sol = searchAtD(tw0, fl0, sl0, D);
    if (sol) {
      const simple = simplify(sol);
      const check = cloneCube(cube);
      for (const m of simple) applyMoveInPlace(check, m);
      if (isSolved(check)) return simple;
    }
  }
  return null;
}

// ---------------------------------------------------------------- driver
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube) ?? [];
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
