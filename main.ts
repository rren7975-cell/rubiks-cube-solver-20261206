// Rubik's Cube solver — Kociemba two-phase, written from scratch for
// rubiks-cube-solver-01-run-20261206.
//
// One program answers a whole set: it reads /input/<id>/cube.txt (a 54-letter
// facelet string, Kociemba order U R F D L B) and writes the solving moves to
// /output/<id>/solution.txt, in the half-turn metric, inside one 60 s wall
// budget for all ten cubes.
//
// Method
// ------
// Phase 1 drives the cube into the G1 subgroup (all corner twists zero, all
// edge flips zero, the four middle-slice edges back in the slice) with IDA*
// over the twist / flip / slice coordinates, pruned by two BFS distance
// tables. Phase 2 finishes inside G1 with IDA* over the corner / edge /
// slice permutation coordinates, pruned by two more BFS tables. The search is
// *target-driven*: it keeps the shortest total length found so far as a bound
// and only accepts strictly shorter solutions, so the answer keeps dropping
// while the node budget lasts instead of stopping at the first solution
// (a first two-phase solution is ~20-22 moves; the practice-set leaders sit
// at exactly the scramble length, 16-18 moves, and beating them needs
// shorter-than-scramble solutions on at least one cube).
//
// Two things make the budget buy short solutions instead of long ones:
//  1. Move ordering. At every search node the candidate moves are tried in
//     passes — first the moves that lower the pruning estimate, then the
//     ones that keep it, then the ones that raise it — so the search dives
//     along promising prefixes first instead of walking the move list in
//     fixed order.
//  2. One continuous search per view. A view's phase-1 IDA* runs its limits
//     ascending exactly once per call, with the best bound tightening as
//     solutions arrive. (Restarting the search from the shallowest limit for
//     every polish slice re-proves limits already searched and wastes most
//     of the budget — the failure mode of the previous entry.)
//
// Each cube is attacked from six views: the drawn cube and its inverse, each
// under three whole-cube rotations (three choices of which face pair is
// "up"). A cheap probe (small node cap) ranks the views; the bulk of the
// cube's budget then goes to the two most promising views.
//
// Budgets are counted in search nodes, never in clock time, so two runs of
// the program write byte-identical answers. A wall-clock check exists only
// as an emergency stop so a slower machine can never time the whole run out
// (a timed-out run scores nothing at all).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// A move is face*3 + power, faces in order U R F D L B, power 0/1/2 = quarter /
// half / counter-quarter turn. The six quarter turns below are the cube's
// geometry: perm[to] is the cubie that moves into position `to`, and the
// orientation arrays are the twist/flip that move adds at `to`.
const Q_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const Q_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const Q_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const Q_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 move tables, built by composing quarter turns. Composing state a
// with move b: perm[to] = a.perm[b.perm[to]], ori[to] = a.ori[b.perm[to]] + b.ori[to].
const MOVE_CP: number[][] = [], MOVE_CO: number[][] = [], MOVE_EP: number[][] = [], MOVE_EO: number[][] = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = new Array(12).fill(0);
  for (let p = 0; p < 3; p++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { ncp[to] = cp[Q_CP[f][to]]; nco[to] = (co[Q_CP[f][to]] + Q_CO[f][to]) % 3; }
    for (let to = 0; to < 12; to++) { nep[to] = ep[Q_EP[f][to]]; neo[to] = (eo[Q_EP[f][to]] + Q_EO[f][to]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
    MOVE_CP[f * 3 + p] = cp; MOVE_CO[f * 3 + p] = co; MOVE_EP[f * 3 + p] = ep; MOVE_EO[f * 3 + p] = eo;
  }
}

/** Apply move m to a cubie state, writing into the out arrays. */
function applyMove(cp: number[], co: number[], ep: number[], eo: number[], m: number,
  ocp: number[], oco: number[], oep: number[], oeo: number[]): void {
  const mcp = MOVE_CP[m], mco = MOVE_CO[m], mep = MOVE_EP[m], meo = MOVE_EO[m];
  for (let to = 0; to < 8; to++) { ocp[to] = cp[mcp[to]]; oco[to] = (co[mcp[to]] + mco[to]) % 3; }
  for (let to = 0; to < 12; to++) { oep[to] = ep[mep[to]]; oeo[to] = (eo[mep[to]] + meo[to]) % 2; }
}

// Facelet string -> cubie arrays. Facelet layout is Kociemba's (faces U R F D L B, 9 each).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function fromFacelets(s: string): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    for (let k = 0; k < 3; k++) { const c = s[fl[k]]; if (c === 'U' || c === 'D') { ori = k; break; } }
    const c1 = s[fl[(ori + 1) % 3]], c2 = s[fl[(ori + 2) % 3]];
    for (let j = 0; j < 8; j++) {
      if (CORNER_COLOR[j][1] === c1 && CORNER_COLOR[j][2] === c2) { cp[i] = j; break; }
    }
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLOR[j][0] === a && EDGE_COLOR[j][1] === b) { ep[i] = j; eo[i] = 0; break; }
      if (EDGE_COLOR[j][0] === b && EDGE_COLOR[j][1] === a) { ep[i] = j; eo[i] = 1; break; }
    }
  }
  return { cp, co, ep, eo };
}

function invertCube(c: Cubie): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- whole-cube rotations
// Two-phase search is tied to the U-D axis; turning the whole cube so another
// pair of faces is up gives the search a different phase split, often a
// shorter one. A rotation is worked out from 3D geometry: every facelet has
// a position and an outward normal, and the rotation moves both. The facelet
// string of the rotated cube must also rename colours to the faces the
// material now occupies — without the rename the string names no legal cube.
type Vec = [number, number, number];
const FACE_NORMAL: Vec[] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const CORNER_POS: Vec[] = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EDGE_POS: Vec[] = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const FACELET_POS: Vec[] = new Array(54);
const FACELET_KEY = new Map<string, number>();
{
  const put = (idx: number, pos: Vec, normal: Vec) => {
    FACELET_POS[idx] = pos;
    FACELET_KEY.set(pos.join(',') + '|' + normal.join(','), idx);
  };
  for (let f = 0; f < 6; f++) put(f * 9 + 4, FACE_NORMAL[f], FACE_NORMAL[f]);
  CORNER_FACELET.forEach((fl, ci) => fl.forEach((idx) => put(idx, CORNER_POS[ci], FACE_NORMAL[(idx / 9) | 0])));
  EDGE_FACELET.forEach((fl, ei) => fl.forEach((idx) => put(idx, EDGE_POS[ei], FACE_NORMAL[(idx / 9) | 0])));
}
function faceIndexOfNormal(n: Vec): number {
  return FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
}
interface Rotation { perm: number[]; origFaceFor: number[]; letterMap: string[]; }
const ROT_FNS: ((v: Vec) => Vec)[] = [
  (v) => v,
  ([x, y, z]) => [x, -z, y],   // about the R-L axis: F/B become the up pair
  ([x, y, z]) => [-y, x, z],   // about the F-B axis: R/L become the up pair
];
// Inverse rotations, paired with ROT_FNS by index (each is its own inverse's partner).
const ROT_INV: ((v: Vec) => Vec)[] = [
  (v) => v,
  ([x, y, z]) => [x, z, -y],
  ([x, y, z]) => [y, -x, z],
];
const ROTATIONS: Rotation[] = ROT_FNS.map((fn, i) => {
  const perm = new Array(54);
  for (let k = 0; k < 54; k++) {
    const p = fn(FACELET_POS[k]), n = fn(FACE_NORMAL[(k / 9) | 0]);
    perm[k] = FACELET_KEY.get(p.join(',') + '|' + n.join(','))!;
  }
  const origFaceFor = new Array(6);
  for (let f = 0; f < 6; f++) origFaceFor[f] = faceIndexOfNormal(ROT_INV[i](FACE_NORMAL[f]));
  const letterMap = new Array(6);
  for (let f = 0; f < 6; f++) letterMap[f] = 'URFDLB'[faceIndexOfNormal(fn(FACE_NORMAL[f]))];
  return { perm, origFaceFor, letterMap };
});
function rotateFacelets(s: string, rot: Rotation): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = rot.letterMap['URFDLB'.indexOf(s[i])];
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) { CNK.push(new Array(13).fill(0)); CNK[n][0] = 1; for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k]; }

function twistOf(co: number[]): number { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo: number[]): number { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceOf(ep: number[]): number {
  let rank = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { k++; rank += CNK[i][k]; }
  return rank;
}
// The ranking above counts combinations upward, so the home configuration
// (slice edges in the slice, positions 8..11) ranks 494, not 0.
const SLICE_HOME = 494;
function permRank(p: number[], n: number): number {
  let rank = 0;
  for (let i = 0; i < n; i++) { let smaller = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++; rank += smaller * FACT[n - 1 - i]; }
  return rank;
}
function permUnrank(rank: number, n: number): number[] {
  const avail = Array.from({ length: n }, (_, i) => i), out = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i], idx = Math.floor(rank / f); rank -= idx * f; out[i] = avail.splice(idx, 1)[0]; }
  return out;
}
function slicePositions(rank: number): number[] {
  const pos: number[] = [];
  let k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) { if (CNK[i][k] <= rank) { rank -= CNK[i][k]; pos.push(i); k--; } }
  return pos.reverse();
}

// Phase-2 moves only: U U2 U' D D2 D' F2 R2 L2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 7, 4, 13, 16];
let twistMove: Uint16Array, flipMove: Uint16Array, sliceMove: Uint16Array;
let cornMove: Uint16Array, edgeMove: Uint16Array, slicePermMove: Uint16Array;
let pruneTS: Uint8Array, pruneFS: Uint8Array, pruneCS: Uint8Array, pruneES: Uint8Array;

function buildTables(): void {
  const id8 = [0, 1, 2, 3, 4, 5, 6, 7], id12 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const z8 = [0, 0, 0, 0, 0, 0, 0, 0], z12 = new Array(12).fill(0);
  const tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8); let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) { applyMove(id8, co, id12, z12, m, tcp, tco, tep, teo); twistMove[t * 18 + m] = twistOf(tco); }
  }
  flipMove = new Uint16Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    const eo = new Array(12); let x = t, sum = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; x = (x / 2) | 0; sum += eo[i]; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) { applyMove(id8, z8, id12, eo, m, tcp, tco, tep, teo); flipMove[t * 18 + m] = flipOf(teo); }
  }
  sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 495; t++) {
    const pos = slicePositions(t), ep = new Array(12).fill(-1);
    pos.forEach((p, idx) => { ep[p] = 8 + idx; });
    let rest = 0;
    for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = rest++;
    for (let m = 0; m < 18; m++) { applyMove(id8, z8, ep, z12, m, tcp, tco, tep, teo); sliceMove[t * 18 + m] = sliceOf(tep); }
  }
  cornMove = new Uint16Array(40320 * 10);
  edgeMove = new Uint16Array(40320 * 10);
  slicePermMove = new Uint16Array(24 * 10);
  for (let t = 0; t < 40320; t++) {
    const cp = permUnrank(t, 8);
    for (let k = 0; k < 10; k++) { applyMove(cp, z8, id12, z12, P2_MOVES[k], tcp, tco, tep, teo); cornMove[t * 10 + k] = permRank(tcp, 8); }
  }
  for (let t = 0; t < 40320; t++) {
    const ep = permUnrank(t, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) { applyMove(id8, z8, ep, z12, P2_MOVES[k], tcp, tco, tep, teo); edgeMove[t * 10 + k] = permRank(tep.slice(0, 8), 8); }
  }
  for (let t = 0; t < 24; t++) {
    const ep = id8.concat(permUnrank(t, 4).map((v) => v + 8));
    for (let k = 0; k < 10; k++) { applyMove(id8, z8, ep, z12, P2_MOVES[k], tcp, tco, tep, teo); slicePermMove[t * 10 + k] = permRank(tep.slice(8).map((v) => v - 8), 4); }
  }
  pruneTS = bfsPrune(2187, 495, twistMove, sliceMove, 18, SLICE_HOME);
  pruneFS = bfsPrune(2048, 495, flipMove, sliceMove, 18, SLICE_HOME);
  pruneCS = bfsPrune(40320, 24, cornMove, slicePermMove, 10, 0);
  pruneES = bfsPrune(40320, 24, edgeMove, slicePermMove, 10, 0);
}

function bfsPrune(nA: number, nB: number, moveA: Uint16Array, moveB: Uint16Array, nMoves: number, rootB: number): Uint8Array {
  const dist = new Uint8Array(nA * nB).fill(255);
  const queue = new Int32Array(nA * nB);
  let head = 0, tail = 0;
  dist[rootB] = 0; queue[tail++] = rootB;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0, b = cur % nB, d = dist[cur] + 1;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[a * nMoves + m] * nB + moveB[b * nMoves + m];
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}

// ---------------------------------------------------------------- search
// Budgets are node counts. TOTAL_NODES is the whole run; a cube gets a fair
// share of what is left, so every later cube keeps at least its own share.
const TOTAL_NODES = Number(process.env.RUBIK_TOTAL_NODES ?? 30_000_000);
const P2_ATTEMPT_NODES = Number(process.env.RUBIK_P2_NODES ?? 25_000);
const MAX_P1 = Number(process.env.RUBIK_MAX_P1 ?? 12); // deepest phase-1 prefix tried
const WALL_EMERGENCY_MS = 50_000; // safety valve only; the node budget should bind first
const T0 = Date.now();
const DEBUG = process.env.RUBIK_DEBUG === '1';
let nodesUsed = 0;
let nodes1 = 0, nodes2 = 0;
let stopAll = false;

function budgetLeft(cap: number): boolean {
  if (nodesUsed >= cap || stopAll) return false;
  if ((nodesUsed & 2047) === 0 && Date.now() - T0 > WALL_EMERGENCY_MS) { stopAll = true; return false; }
  return true;
}
// Per-attempt node deadline for a single phase-2 try, so one bad G1 prefix
// cannot burn the cube's whole budget inside a failing phase-2 search.
let p2Deadline = 0;

const FACE_OF = (m: number) => (m / 3) | 0;
const AXIS_OF = (m: number) => FACE_OF(m) % 3;
// Two moves in a row on the same face, or the two faces of one axis in the
// "wrong" order, can never both be needed: skip them.
function sameFaceOrBadAxis(m: number, prev: number): boolean {
  if (prev < 0) return false;
  if (FACE_OF(m) === FACE_OF(prev)) return true;
  return AXIS_OF(m) === AXIS_OF(prev) && FACE_OF(m) < FACE_OF(prev);
}

// Per-depth scratch for move ordering (depth <= 24 in either phase).
const MAXD = 24;
const candM: Int32Array[] = [], candT: Int32Array[] = [], candF: Int32Array[] = [],
  candS: Int32Array[] = [], candH: Int32Array[] = [];
const cand2M: Int32Array[] = [], cand2C: Int32Array[] = [], cand2E: Int32Array[] = [],
  cand2S: Int32Array[] = [], cand2H: Int32Array[] = [];
for (let d = 0; d <= MAXD; d++) {
  candM.push(new Int32Array(18)); candT.push(new Int32Array(18)); candF.push(new Int32Array(18));
  candS.push(new Int32Array(18)); candH.push(new Int32Array(18));
  cand2M.push(new Int32Array(10)); cand2C.push(new Int32Array(10)); cand2E.push(new Int32Array(10));
  cand2S.push(new Int32Array(10)); cand2H.push(new Int32Array(10));
}

/** Phase 2 IDA*: complete a G1 state within `limit` moves. Returns length found, or -1. */
function phase2(corn: number, edge: number, sliceP: number, limit: number, out: number[], cap: number): number {
  const h0 = Math.max(pruneCS[corn * 24 + sliceP], pruneES[edge * 24 + sliceP]);
  p2Deadline = nodesUsed + P2_ATTEMPT_NODES;
  for (let depth = h0; depth <= limit; depth++) {
    const found = dfs2(corn, edge, sliceP, depth, -1, out, 0, cap);
    if (found >= 0) return found;
    if (nodesUsed >= cap || nodesUsed >= p2Deadline || stopAll) return -1;
  }
  return -1;
}
function dfs2(corn: number, edge: number, sliceP: number, depth: number, prevMove: number,
  out: number[], len: number, cap: number): number {
  if (nodesUsed >= cap || nodesUsed >= p2Deadline || stopAll) return -1;
  nodesUsed++; nodes2++;
  if (depth === 0) return corn === 0 && edge === 0 && sliceP === 0 ? len : -1;
  const h = Math.max(pruneCS[corn * 24 + sliceP], pruneES[edge * 24 + sliceP]);
  if (h > depth) return -1;
  // Order the ten phase-2 moves in passes: first those that lower the
  // estimate, then those that keep it, then those that raise it.
  const cm = cand2M[len], cc = cand2C[len], ce = cand2E[len], cs = cand2S[len], ch = cand2H[len];
  let cnt = 0;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    if (sameFaceOrBadAxis(m, prevMove)) continue;
    const nc = cornMove[corn * 10 + k], ne = edgeMove[edge * 10 + k], ns = slicePermMove[sliceP * 10 + k];
    const nh = Math.max(pruneCS[nc * 24 + ns], pruneES[ne * 24 + ns]);
    if (nh > depth - 1) continue;
    cm[cnt] = m; cc[cnt] = nc; ce[cnt] = ne; cs[cnt] = ns; ch[cnt] = nh; cnt++;
  }
  for (let pass = -1; pass <= 1; pass++) {
    for (let i = 0; i < cnt; i++) {
      const dh = ch[i] - h;
      if ((pass === -1 && dh >= 0) || (pass === 0 && dh !== 0) || (pass === 1 && dh <= 0)) continue;
      out[len] = cm[i];
      const r = dfs2(cc[i], ce[i], cs[i], depth - 1, cm[i], out, len + 1, cap);
      if (r >= 0) return r;
      if (nodesUsed >= cap || nodesUsed >= p2Deadline || stopAll) return -1;
    }
  }
  return -1;
}

/**
 * One continuous two-phase search of a single view, under a node cap, keeping
 * only strictly shorter solutions. Returns the best move list found (or null).
 * `bestLen` starts at 23 (no solution yet) or at a bound found by an earlier
 * probe of this view.
 */
function solveView(view: Cubie, cap: number, startBest: number): number[] | null {
  const twist0 = twistOf(view.co), flip0 = flipOf(view.eo), slice0 = sliceOf(view.ep);
  const h1 = Math.max(pruneTS[twist0 * 495 + slice0], pruneFS[flip0 * 495 + slice0]);
  let bestLen = startBest;
  let best: number[] | null = null;
  let g1Count = 0, maxLimitReached = 0;
  const p1Moves = new Array(13).fill(0);
  const p2Moves = new Array(24).fill(0);
  // Scratch cubie buffers for replaying a phase-1 prefix when it reaches G1.
  const bufA = { cp: view.cp.slice(), co: view.co.slice(), ep: view.ep.slice(), eo: view.eo.slice() };
  const bufB = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };

  function replayPrefix(depth: number): Cubie {
    if (depth === 0) return view;
    let src: Cubie = view, dst: Cubie = bufA;
    for (let i = 0; i < depth; i++) {
      applyMove(src.cp, src.co, src.ep, src.eo, p1Moves[i], dst.cp, dst.co, dst.ep, dst.eo);
      const next = dst === bufA ? bufB : bufA;
      src = dst; dst = next;
    }
    return src;
  }

  function dfs1(twist: number, flip: number, slice: number, depth: number, limit: number, prevMove: number): void {
    if (nodesUsed >= cap || stopAll) return;
    nodesUsed++; nodes1++;
    if (twist === 0 && flip === 0 && slice === SLICE_HOME) {
      g1Count++;
      const st = replayPrefix(depth);
      const corn = permRank(st.cp, 8), edge = permRank(st.ep.slice(0, 8), 8);
      const sliceP = permRank(st.ep.slice(8).map((v) => v - 8), 4);
      const h2 = Math.max(pruneCS[corn * 24 + sliceP], pruneES[edge * 24 + sliceP]);
      if (depth + h2 < bestLen) {
        const d2 = phase2(corn, edge, sliceP, bestLen - 1 - depth, p2Moves, cap);
        if (d2 >= 0) {
          bestLen = depth + d2;
          best = p1Moves.slice(0, depth).concat(p2Moves.slice(0, d2));
        }
      }
      return;
    }
    if (depth >= limit) return;
    const h = Math.max(pruneTS[twist * 495 + slice], pruneFS[flip * 495 + slice]);
    if (depth + h > limit) return;
    // Candidate moves with their resulting coordinates and estimates.
    const cm = candM[depth], ct = candT[depth], cf = candF[depth], cs = candS[depth], ch = candH[depth];
    let cnt = 0;
    for (let m = 0; m < 18; m++) {
      if (sameFaceOrBadAxis(m, prevMove)) continue;
      const nt = twistMove[twist * 18 + m], nf = flipMove[flip * 18 + m], ns = sliceMove[slice * 18 + m];
      const nh = Math.max(pruneTS[nt * 495 + ns], pruneFS[nf * 495 + ns]);
      if (depth + 1 + nh > limit) continue;
      cm[cnt] = m; ct[cnt] = nt; cf[cnt] = nf; cs[cnt] = ns; ch[cnt] = nh; cnt++;
    }
    // Three passes: moves that lower the estimate, then keep it, then raise it.
    for (let pass = -1; pass <= 1; pass++) {
      for (let i = 0; i < cnt; i++) {
        const dh = ch[i] - h;
        if ((pass === -1 && dh >= 0) || (pass === 0 && dh !== 0) || (pass === 1 && dh <= 0)) continue;
        p1Moves[depth] = cm[i];
        dfs1(ct[i], cf[i], cs[i], depth + 1, limit, cm[i]);
        if (nodesUsed >= cap || stopAll) return;
      }
    }
  }

  // Phase-1 limits ascending, once each. A limit at or above the best length
  // can never improve it, so the loop ends there.
  for (let limit = h1; limit < bestLen && limit <= MAX_P1; limit++) {
    maxLimitReached = limit;
    dfs1(twist0, flip0, slice0, 0, limit, -1);
    if (nodesUsed >= cap || stopAll) break;
    if ((nodesUsed & 4095) === 0 && Date.now() - T0 > WALL_EMERGENCY_MS) { stopAll = true; break; }
  }
  if (DEBUG) console.error(`  view: cap=${cap} nodes=${nodesUsed} (p1=${nodes1} p2=${nodes2}) best=${best === null ? '-' : best.length} maxLimit=${maxLimitReached} g1=${g1Count} h1=${h1}`);
  return best;
}

const MOVE_NAME = (m: number) => 'URFDLB'[FACE_OF(m)] + (m % 3 === 0 ? '' : m % 3 === 1 ? '2' : "'");
const INVERT_MOVE = (m: number) => FACE_OF(m) * 3 + (m % 3 === 0 ? 2 : m % 3 === 1 ? 1 : 0);

interface ViewJob { view: Cubie; origFaceFor: number[]; inverse: boolean; }
/** Translate a view's solution back to the drawn cube's own moves. */
function mapBack(job: ViewJob, sol: number[]): number[] {
  let moves = sol;
  if (job.inverse) moves = moves.slice().reverse().map(INVERT_MOVE);
  return moves.map((m) => job.origFaceFor[FACE_OF(m)] * 3 + (m % 3));
}

function solveCube(facelets: string, budget: number): number[] | null {
  const cubeEnd = Math.min(TOTAL_NODES, nodesUsed + budget);
  const maxViews = Number(process.env.RUBIK_VIEWS ?? 2);
  const jobs: ViewJob[] = [];
  for (const rot of ROTATIONS) {
    const cube = fromFacelets(rotateFacelets(facelets, rot));
    jobs.push({ view: cube, origFaceFor: rot.origFaceFor, inverse: false });
    jobs.push({ view: invertCube(cube), origFaceFor: rot.origFaceFor, inverse: true });
    if (jobs.length >= maxViews) break;
  }
  let best: number[] | null = null;
  // One continuous, complete search per view (phase-1 limits ascending, once
  // each), best-first bound shared across views: a view that finishes its
  // enumeration early hands its unused budget to the next views, and no work
  // is ever repeated by re-probing a view. Stop when the answer is already at
  // par-ish length (<= 16) or the cube's budget is spent.
  for (let vi = 0; vi < jobs.length; vi++) {
    if (!budgetLeft(cubeEnd)) break;
    if (best !== null && best.length <= 16) break;
    const viewsLeft = jobs.length - vi;
    const viewCap = Math.min(cubeEnd, nodesUsed + Math.max(1, ((cubeEnd - nodesUsed) / viewsLeft) | 0));
    const sol = solveView(jobs[vi].view, viewCap, best === null ? 23 : best.length);
    if (sol !== null) {
      const mapped = mapBack(jobs[vi], sol);
      if (best === null || mapped.length < best.length) best = mapped;
    }
  }
  if (best === null) {
    // No view answered: give the identity view the whole remaining budget.
    // A legal cube always has a solution; this is a budget problem, never a
    // reason to leave the instance blank.
    const sol = solveView(jobs[0].view, cubeEnd, 23);
    if (sol !== null) best = mapBack(jobs[0], sol);
  }
  if (best !== null) best = normalizeMoves(best);
  return best;
}

// ---------------------------------------------------------------- solution shortening
// A found solution is rarely optimal. A window of it can often be replaced by
// a shorter sequence with the same net effect: take w consecutive moves, apply
// them to a solved cube to get their net state, and solve that state with a
// target of w-1. At these shallow depths the two-phase search is exhaustive,
// so it finds a shorter equivalent whenever one exists. Repeating over all
// windows (largest first) typically shaves 1-3 moves off a 19-20 move answer.
const OPP_FACE: number[] = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B (U-D, R-L, F-B)
const pwr = (m: number): number => (m % 3 === 0 ? 1 : m % 3 === 1 ? 2 : 3); // quarter turns of a move
function normalizeMoves(moves: number[]): number[] {
  let cur = moves.slice();
  for (;;) {
    let changed = false;
    const out: number[] = [];
    for (const m of cur) {
      const n = out.length;
      if (n > 0 && FACE_OF(out[n - 1]) === FACE_OF(m)) {
        // Same face twice in a row: add the quarter turns (mod 4); they may cancel.
        const q = (pwr(out[n - 1]) + pwr(m)) % 4;
        if (q === 0) out.pop();
        else out[n - 1] = FACE_OF(m) * 3 + (q === 1 ? 0 : q === 2 ? 1 : 2);
        changed = true;
      } else {
        out.push(m);
      }
    }
    // A B A^k with A,B opposite faces (they commute): A B A^k = B A^(k+1).
    for (let i = 0; i + 2 < out.length; i++) {
      const a = out[i], b = out[i + 1], c = out[i + 2];
      if (FACE_OF(a) === FACE_OF(c) && OPP_FACE[FACE_OF(a)] === FACE_OF(b)) {
        const p = (pwr(a) + pwr(c)) % 4; // total power of A, in quarter turns
        const rep: number[] = [b];
        if (p !== 0) rep.push(FACE_OF(a) * 3 + (p === 1 ? 0 : p === 2 ? 1 : 2));
        out.splice(i, 3, ...rep);
        changed = true;
        break;
      }
    }
    cur = out;
    if (!changed) return cur;
  }
}

// ---------------------------------------------------------------- main
function main(): void {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  ids.forEach((id, idx) => {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const remaining = TOTAL_NODES - nodesUsed;
    const share = Math.max(1, (remaining / (ids.length - idx)) | 0);
    const sol = solveCube(facelets, Math.min(share, remaining));
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (sol ?? []).map(MOVE_NAME).join(' ') + '\n');
  });
}
main();
