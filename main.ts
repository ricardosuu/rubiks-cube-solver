// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Kociemba two-phase search, written from scratch in this session: an own cubie
// model, own coordinates, own move and pruning tables (built at run time), and an
// own IDA* search that spends a counted node budget, never the wall clock, so two
// runs write the same bytes. The search runs the two-phase algorithm on three
// axes (the UD, FB and RL axes in turn), first to a short solution at phase-1
// depth at most 11, then to the best it can find at phase-1 depth 12.
//
// Node 22, standard library only. Reads /input/<id>/cube.txt (i001..i010) and
// writes /output/<id>/solution.txt, moves separated by blanks, half-turn metric.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cube
// Faces in Kociemba order. A facelet string is 54 letters, the faces U, R, F, D,
// L, B, nine facelets each, row by row as the face is seen from outside the cube.
const FACES = 'URFDLB';

// Corner positions URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and edge positions
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. Each entry lists the facelet
// indices of the position, the U/D facelet first for a corner. The indices come
// from the net: face f occupies 9f..9f+8, rows top to bottom as seen from outside.
const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
// The colours of the cubie that belongs at each position, in the same order as
// the facelets above: the U/D colour first for a corner.
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** A cube in cubie form: cp/co the 8 corners, ep/eo the 12 edges. */
interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** The cube a facelet string names, or null when it names none a cube can be in. */
function parseCube(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[fl[(ori + 1) % 3]];
    const c2 = s[fl[(ori + 2) % 3]];
    const j = CORNER_COLORS.findIndex(
      (cc) => cc[0] === s[fl[ori]] && cc[1] === c1 && cc[2] === c2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

/** The facelet string of a cube. */
function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELETS[i][(n + c.co[i]) % 3]] = CORNER_COLORS[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELETS[i][(n + c.eo[i]) % 2]] = EDGE_COLORS[c.ep[i]][n];
    }
  }
  return out.join('');
}

// The six quarter turns, as cubie permutations and orientation changes. For a
// move, cp[to] is the position the cubie now at `to` came from, and co[to] the
// twist it gains (likewise ep/eo for the edges). Derived from the geometry: a
// clockwise turn as seen looking at the face, so a U turn sends UBR->URF,
// URF->UFL, UFL->ULB, ULB->UBR, and so on; a quarter turn of R, F, L or B
// twists the corners it moves, a quarter turn of F or B flips the edges it moves.
const BASIC = [
  // U
  {
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // R
  {
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // F
  {
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  // D
  {
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // L
  {
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // B
  {
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

/** Applies one quarter turn of a face to a cube, in place. */
function applyBasic(c: Cubie, face: number): void {
  const m = BASIC[face];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

/** Applies a move number (face x 3 + power: 0 quarter, 1 half, 2 counter-quarter). */
function applyMove(c: Cubie, move: number): void {
  const face = (move / 3) | 0;
  for (let k = 0; k <= move % 3; k++) applyBasic(c, face);
}

/** Applies a list of move numbers. */
function applyMoves(c: Cubie, moves: number[]): Cubie {
  for (const m of moves) applyMove(c, m);
  return c;
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** The name of move number m: U, U2, U', R, ... */
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}

/** Lehmer rank of a permutation of 0..k-1. */
function permRank(seq: number[]): number {
  let r = 0;
  for (let i = 0; i < seq.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < seq.length; j++) if (seq[j] < seq[i]) smaller++;
    r += smaller * FACT[seq.length - 1 - i];
  }
  return r;
}

/** The permutation of 0..k-1 with a Lehmer rank. */
function permUnrank(rank: number, k: number): number[] {
  const pool = Array.from({ length: k }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (rank / f) | 0;
    rank -= idx * f;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

/** Colexicographic rank of a sorted k-subset of {0..n-1}: sum of C(s_i, i+1). */
function combRank(pos: number[]): number {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += binom(pos[i], i + 1);
  return r;
}

/** The sorted k-subset of {0..n-1} with a colexicographic rank. */
function combUnrank(rank: number, k: number, n: number): number[] {
  const out = new Array<number>(k);
  let hi = n - 1;
  for (let i = k; i >= 1; i--) {
    let p = i - 1;
    while (p < hi && binom(p + 1, i) <= rank) p++;
    out[i - 1] = p;
    rank -= binom(p, i);
    hi = p - 1;
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
// A subset coordinate names where a run of pieces sits and in what order:
// index = combRank(positions in scan order) * k! + permRank(pieces in forward
// position order). The scan order is the position order (0..n-1), except for
// the slice edges, which are scanned from the far end, as Kociemba's FRtoBR
// does, so that the slice combination of the subgroup is 0. The permutation
// always follows forward position order, so the solved state ranks 0 in every
// coordinate. The numbering is arbitrary; what matters is that encode, decode,
// the move tables and the pruning tables all use the same one.

interface SubsetCoord {
  /** number of positions (8 corners or 12 edges) */
  n: number;
  /** first and last piece of the run */
  lo: number;
  hi: number;
  /** scan order over the positions */
  scan: number[];
  /** size of the coordinate */
  size: number;
}

function makeSubsetCoord(n: number, lo: number, hi: number, reverse: boolean): SubsetCoord {
  const k = hi - lo + 1;
  const scan = Array.from({ length: n }, (_, i) => (reverse ? n - 1 - i : i));
  return { n, lo, hi, scan, size: binom(n, k) * FACT[k] };
}

/** Reads a subset coordinate from a permutation array (cp or ep). The combination
 *  ranks the set of positions in scan order; the permutation ranks the run's
 *  pieces in forward position order, so the solved state always ranks 0. */
function subsetGet(coord: SubsetCoord, perm: number[]): number {
  const k = coord.hi - coord.lo + 1;
  const positions: number[] = [];
  const pieces: number[] = [];
  for (let s = 0; s < coord.n; s++) {
    const p = perm[coord.scan[s]];
    if (p >= coord.lo && p <= coord.hi) positions.push(s);
  }
  for (let pos = 0; pos < coord.n; pos++) {
    const p = perm[pos];
    if (p >= coord.lo && p <= coord.hi) pieces.push(p - coord.lo);
  }
  return combRank(positions) * FACT[k] + permRank(pieces);
}

/**
 * Writes a subset coordinate into a permutation array: the run's pieces go to
 * the ranked positions in the ranked order, every other slot is -1. The -1s
 * ride along untouched when a move is applied, and the coordinate only ever
 * reads the run's pieces, so a half-filled cube is enough to build move tables.
 */
function subsetSet(coord: SubsetCoord, perm: number[], index: number): void {
  const k = coord.hi - coord.lo + 1;
  for (let i = 0; i < coord.n; i++) perm[i] = -1;
  const comb = (index / FACT[k]) | 0;
  const pieces = permUnrank(index % FACT[k], k);
  const scanPositions = combUnrank(comb, k, coord.n);
  const realPositions = scanPositions.map((s) => coord.scan[s]).sort((a, b) => a - b);
  for (let j = 0; j < k; j++) perm[realPositions[j]] = coord.lo + pieces[j];
}

// The coordinates of the two-phase algorithm.
const TWIST_N = 2187; // 3^7 corner twists
const FLIP_N = 2048; // 2^11 edge flips
const COORD = {
  twist: {
    get(c: Cubie): number {
      let v = 0;
      for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
      return v;
    },
    set(c: Cubie, v: number): void {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        c.co[i] = v % 3;
        parity += c.co[i];
        v = (v / 3) | 0;
      }
      c.co[7] = (3 - (parity % 3)) % 3;
    },
  },
  flip: {
    get(c: Cubie): number {
      let v = 0;
      for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
      return v;
    },
    set(c: Cubie, v: number): void {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        c.eo[i] = v % 2;
        parity += c.eo[i];
        v = (v / 2) | 0;
      }
      c.eo[11] = (2 - (parity % 2)) % 2;
    },
  },
  frtobr: makeSubsetCoord(12, 8, 11, true),
  urftodlf: makeSubsetCoord(8, 0, 5, false),
  urtoul: makeSubsetCoord(12, 0, 2, false),
  ubtodf: makeSubsetCoord(12, 3, 5, false),
  urtodf: makeSubsetCoord(12, 0, 5, false),
};

/** The parity (even/odd) of a corner permutation. */
function cornerParity(c: Cubie): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  }
  return s % 2;
}

// ---------------------------------------------------------------- tables
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2_MOVE = new Uint8Array(18);
for (const m of MOVES2) IS_PHASE2_MOVE[m] = 1;

// The moves allowed after a move of face f: never the same face twice running,
// and opposite faces only in the order U then D, R then L, F then B, so that
// commuting pairs are only ever tried one way round.
function allowedMoves(lastFace: number, phase2: boolean): number[] {
  const out: number[] = [];
  const faces = phase2 ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5];
  for (const f of faces) {
    if (lastFace !== 6 && (f === lastFace || f === lastFace - 3)) continue;
    for (let p = 0; p < 3; p++) {
      const m = f * 3 + p;
      if (phase2 && !IS_PHASE2_MOVE[m]) continue;
      out.push(m);
    }
  }
  return out;
}
const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) => allowedMoves(last, false));
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) => allowedMoves(last, true));

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  frtobr: Int32Array;
  urftodlf: Int32Array;
  urtoul: Int32Array;
  ubtodf: Int32Array;
  urtodf: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  sliceUrfParity: Uint8Array;
  sliceUrtodfParity: Uint8Array;
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495; // combinations of 4 slice-edge positions out of 12
const N_SLICE_PERM = 24; // permutations of the 4 slice edges
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

/**
 * A move table: for every state of a coordinate and every one of the 18 moves,
 * the coordinate after the move. Built by setting a cube to the state (the
 * other pieces left as -1, which ride along untouched) and turning it.
 */
function buildMoveTable(
  size: number,
  set: (c: Cubie, i: number) => void,
  get: (c: Cubie) => number,
): Int32Array {
  const table = new Int32Array(size * 18);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    set(c, i);
    for (let face = 0; face < 6; face++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(c, face);
        table[i * 18 + face * 3 + k] = get(c);
      }
      applyBasic(c, face); // the fourth turn restores the set state
    }
  }
  return table;
}

/** Breadth-first distances from 0 over a coordinate space, by queue. */
function buildPruning(
  size: number,
  moves: number[],
  next: (state: number, move: number) => number,
): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = next(s, m);
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

function buildTables(): Tables {
  const twist = buildMoveTable(N_TWIST, (c, i) => COORD.twist.set(c, i), (c) => COORD.twist.get(c));
  const flip = buildMoveTable(N_FLIP, (c, i) => COORD.flip.set(c, i), (c) => COORD.flip.get(c));
  const frtobr = buildMoveTable(
    COORD.frtobr.size,
    (c, i) => subsetSet(COORD.frtobr, c.ep, i),
    (c) => subsetGet(COORD.frtobr, c.ep),
  );
  const urftodlf = buildMoveTable(
    N_URFTODLF,
    (c, i) => subsetSet(COORD.urftodlf, c.cp, i),
    (c) => subsetGet(COORD.urftodlf, c.cp),
  );
  const urtoul = buildMoveTable(
    N_URTOUL,
    (c, i) => subsetSet(COORD.urtoul, c.ep, i),
    (c) => subsetGet(COORD.urtoul, c.ep),
  );
  const ubtodf = buildMoveTable(
    N_UBTODF,
    (c, i) => subsetSet(COORD.ubtodf, c.ep, i),
    (c) => subsetGet(COORD.ubtodf, c.ep),
  );
  // The URtoDF table only has the subgroup rows (20160): a row is the state of
  // the six UD edges among the eight non-slice positions. Columns for moves
  // outside phase 2 may hold values past the subgroup range; they are never
  // read, because phase 2 only ever uses phase-2 moves.
  const urtodf = buildMoveTable(
    N_URTODF,
    (c, i) => subsetSet(COORD.urtodf, c.ep, i),
    (c) => subsetGet(COORD.urtodf, c.ep),
  );

  // Merge: the URtoDF coordinate of a subgroup cube from its URtoUL and UBtoDF
  // coordinates. Inside the subgroup both are under 336 (the three edges sit
  // among the eight non-slice positions), so the table is 336 x 336; a pair
  // whose edges collide names no cube and maps to -1.
  const merge = new Int32Array(336 * 336);
  const a = solvedCubie();
  const b = solvedCubie();
  for (let x = 0; x < 336; x++) {
    subsetSet(COORD.urtoul, a.ep, x);
    for (let y = 0; y < 336; y++) {
      subsetSet(COORD.ubtodf, b.ep, y);
      let bad = false;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * 336 + y] = bad ? -1 : subsetGet(COORD.urtodf, b.ep);
    }
  }

  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: (twist, slice) and (flip, slice). The slice combination
  // after a move depends only on the combination, so the representative with
  // the slice edges in order (permutation 0) stands for the whole class.
  const sliceTwist = buildPruning(N_TWIST * N_SLICE, allMoves, (i, m) => {
    const tw = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return twist[tw * 18 + m] * N_SLICE + ((frtobr[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0);
  });
  const sliceFlip = buildPruning(N_FLIP * N_SLICE, allMoves, (i, m) => {
    const flipv = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return flip[flipv * 18 + m] * N_SLICE + ((frtobr[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0);
  });
  // Phase-2 pruning: (URFtoDLF, slice permutation, parity) and (URtoDF, slice
  // permutation, parity). Inside the subgroup the slice combination is fixed,
  // so the slice coordinate here is just the permutation of the four slice
  // edges (0..23), which is the FRtoBR value itself. A quarter turn flips the
  // corner parity; a half turn leaves it.
  const parityAfter = (parity: number, m: number): number =>
    m % 3 === 1 ? parity : parity ^ 1;
  const sliceUrfParity = buildPruning(N_URFTODLF * N_SLICE_PERM * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const slice = rest % N_SLICE_PERM;
    const urf = (rest / N_SLICE_PERM) | 0;
    return (urftodlf[urf * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  const sliceUrtodfParity = buildPruning(N_URTODF * N_SLICE_PERM * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const slice = rest % N_SLICE_PERM;
    const urt = (rest / N_SLICE_PERM) | 0;
    return (urtodf[urt * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  return {
    twist, flip, frtobr, urftodlf, urtoul, ubtodf, urtodf, merge,
    sliceTwist, sliceFlip, sliceUrfParity, sliceUrtodfParity,
  };
}

// ---------------------------------------------------------------- the search
/** A node budget shared by every search in the run. Counted, never the clock. */
interface Budget {
  used: number;
  limit: number;
}

interface SolveOptions {
  /** longest total solution to look for */
  maxLength: number;
  /** phase-1 depths to enumerate, inclusive */
  d1min: number;
  d1max: number;
  /** stop at the first solution found */
  first: boolean;
  /** nodes this call may spend on top of the shared budget */
  callCap: number;
  budget: Budget;
  tables: Tables;
}

/**
 * The shortest solution of `cube` within maxLength moves and the node budget,
 * or null when none is found. Phase 1 by iterative deepening to the subgroup
 * <U, D, R2, F2, L2, B2>, then phase 2 inside the moves left; with `first` it
 * stops at its first solution, otherwise it keeps looking for shorter ones
 * until the phase-1 depths or the budget run out.
 */
function solveCube(cube: Cubie, opts: SolveOptions): number[] | null {
  const T = opts.tables;
  const budget = opts.budget;
  const callStart = budget.used;
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = subsetGet(COORD.frtobr, cube.ep);
  const slice0 = (frtobr0 / N_SLICE_PERM) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = subsetGet(COORD.urftodlf, cube.cp);
  const urtoul0 = subsetGet(COORD.urtoul, cube.ep);
  const ubtodf0 = subsetGet(COORD.ubtodf, cube.ep);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = opts.maxLength + 1;
  let stopped = false;

  const dist1 = (fl: number, tw: number, sl: number): number => {
    const a = T.sliceFlip[fl * N_SLICE + sl];
    const b = T.sliceTwist[tw * N_SLICE + sl];
    return a > b ? a : b;
  };
  const dist2 = (urt: number, urf: number, sl: number, par: number): number => {
    const a = T.sliceUrtodfParity[(urt * N_SLICE_PERM + sl) * 2 + par];
    const b = T.sliceUrfParity[(urf * N_SLICE_PERM + sl) * 2 + par];
    return a > b ? a : b;
  };
  const overBudget = (): boolean =>
    stopped || budget.used >= budget.limit || budget.used - callStart >= opts.callCap;

  function phase2(
    depth: number, togo: number, urt: number, urf: number, sl: number, par: number, last: number,
  ): boolean {
    budget.used++;
    if (overBudget()) {
      stopped = true;
      return false;
    }
    if (togo === 0) return dist2(urt, urf, sl, par) === 0;
    if (dist2(urt, urf, sl, par) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const np = m % 3 === 1 ? par : par ^ 1;
      if (
        phase2(
          depth + 1, togo - 1,
          T.urtodf[urt * 18 + m], T.urftodlf[urf * 18 + m], T.frtobr[sl * 18 + m], np,
          (m / 3) | 0,
        )
      ) return true;
      if (stopped) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urf = urftodlf0;
    let fr = frtobr0;
    let par = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urf = T.urftodlf[urf * 18 + m];
      fr = T.frtobr[fr * 18 + m];
      par = m % 3 === 1 ? par : par ^ 1;
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
    }
    const urt = T.merge[urtoul * 336 + ubtodf];
    if (urt < 0) return;
    const slice = fr % N_SLICE_PERM;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urt, urf, slice, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urt, urf, slice, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (opts.first) stopped = true;
        return;
      }
      if (stopped) return;
    }
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, sl: number, last: number): void {
    budget.used++;
    if (overBudget()) {
      stopped = true;
      return;
    }
    if (togo === 0) {
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IS_PHASE2_MOVE[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        T.flip[fl * 18 + m], T.twist[tw * 18 + m],
        (T.frtobr[sl * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0,
        (m / 3) | 0,
      );
      if (stopped) return;
    }
  }

  for (let d1 = opts.d1min; d1 <= opts.d1max && d1 < bestLen && !stopped; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

// ---------------------------------------------------------------- changing axis
// The two-phase algorithm is run on three axes in turn: the UD axis, the FB
// axis and the RL axis. Changing axis relabels the faces: the face that was F
// becomes U, and so on, which is a whole-cube rotation of the labels. A facelet
// moves to the position of the face it belongs to under the new naming (with
// the within-face turn the rotation brings), and its letter is renamed with
// the face. Both halves use the same rotation, worked out from the 3D
// coordinates of the facelets.
type Vec = [number, number, number];

function faceletXYZ(face: number, r: number, c: number): Vec {
  switch (face) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
const FACE_NORMALS: Vec[] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
function faceletRC(face: number, x: number, y: number, z: number): [number, number] {
  switch (face) {
    case 0: return [z + 1, x + 1];
    case 1: return [1 - y, 1 - z];
    case 2: return [1 - y, x + 1];
    case 3: return [1 - z, x + 1];
    case 4: return [1 - y, z + 1];
    default: return [1 - y, 1 - x];
  }
}
function faceOfNormal(nx: number, ny: number, nz: number): number {
  return FACE_NORMALS.findIndex((n) => n[0] === nx && n[1] === ny && n[2] === nz);
}

/** perm[newIdx] = oldIdx for a whole-cube rotation. */
function rotationPerm(rot: (x: number, y: number, z: number) => Vec): number[] {
  const p = new Array<number>(54);
  for (let face = 0; face < 6; face++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const [x, y, z] = faceletXYZ(face, r, c);
        const [x2, y2, z2] = rot(x, y, z);
        const [nx, ny, nz] = rot(...FACE_NORMALS[face]);
        const f2 = faceOfNormal(nx, ny, nz);
        const [r2, c2] = faceletRC(f2, x2, y2, z2);
        p[f2 * 9 + r2 * 3 + c2] = face * 9 + r * 3 + c;
      }
    }
  }
  return p;
}

interface Axis {
  name: string;
  /** facelet position permutation, null for the identity axis */
  perm: number[] | null;
  /** new letter of each old face letter: map[oldFace] = newFace */
  map: number[];
}

const AXES: Axis[] = [
  { name: 'ud', perm: null, map: [0, 1, 2, 3, 4, 5] },
  // F->U, U->B, B->D, D->F: the UD axis becomes the old FB axis.
  { name: 'fb', perm: rotationPerm((x, y, z) => [x, z, -y]), map: [5, 1, 0, 2, 4, 3] },
  // R->U, U->L, L->D, D->R: the UD axis becomes the old RL axis.
  { name: 'rl', perm: rotationPerm((x, y, z) => [-y, x, z]), map: [4, 0, 2, 1, 3, 5] },
];

/** The facelet string of a cube seen from another axis. */
function transformFacelets(s: string, axis: Axis): string {
  if (!axis.perm) return s;
  return axis.perm
    .map((q) => FACES[axis.map[FACES.indexOf(s[q])]])
    .join('');
}

/** A move list in another axis's frame, back in the cube's own frame. */
function mapMovesBack(moves: number[], axis: Axis): number[] {
  const inv = new Array<number>(6);
  for (let f = 0; f < 6; f++) inv[axis.map[f]] = f;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Node budget for the whole set, in counted search nodes. At roughly twenty
// million nodes a second this is about fifteen seconds of search, well inside
// the sixty-second wall on a machine half this one's speed.
const GLOBAL_NODE_LIMIT = 300_000_000;
const GUARANTEE_CALL_CAP = 25_000_000;
const PASS1_CALL_CAP = 8_000_000;
const PASS2_CALL_CAP = 40_000_000;

function main(): void {
  const tables = buildTables();
  const budget: Budget = { used: 0, limit: GLOBAL_NODE_LIMIT };
  const ids = readdirSync(INPUT_DIR).sort();
  const best = new Map<string, number[]>();

  // Guarantee: a first solution for every cube, on the UD axis, so that every
  // instance is answered even if every improvement search runs out of budget.
  for (const id of ids) {
    const raw = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = parseCube(raw);
    if (cube === null) continue;
    const sol = solveCube(cube, {
      maxLength: 22, d1min: 0, d1max: 12, first: true,
      callCap: GUARANTEE_CALL_CAP, budget, tables,
    });
    if (sol !== null) best.set(id, sol);
  }

  // Pass 1: improve on all three axes at phase-1 depth at most 11. An axis
  // whose phase-1 lower bound already exceeds 11 cannot hold a solution
  // there, so it is skipped.
  for (const id of ids) {
    const raw = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    for (const axis of AXES) {
      const cube = parseCube(transformFacelets(raw, axis));
      if (cube === null) continue;
      const cur = best.get(id);
      const cap = cur ? cur.length - 1 : 22;
      const fl = COORD.flip.get(cube);
      const tw = COORD.twist.get(cube);
      const sl = (subsetGet(COORD.frtobr, cube.ep) / N_SLICE_PERM) | 0;
      const d1bound = Math.max(
        tables.sliceFlip[fl * N_SLICE + sl],
        tables.sliceTwist[tw * N_SLICE + sl],
      );
      if (d1bound > 11) continue;
      const sol = solveCube(cube, {
        maxLength: cap, d1min: 0, d1max: 11, first: false,
        callCap: PASS1_CALL_CAP, budget, tables,
      });
      if (sol !== null) {
        const back = mapMovesBack(sol, axis);
        if (!cur || back.length < cur.length) best.set(id, back);
      }
      if (budget.used >= budget.limit) break;
    }
    if (budget.used >= budget.limit) break;
  }

  // Pass 2: improve on the UD axis at phase-1 depth exactly 12, for cubes
  // still at 19 moves or more (or with no solution yet).
  for (const id of ids) {
    const cur = best.get(id);
    if (cur && cur.length < 19) continue;
    const raw = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = parseCube(raw);
    if (cube === null) continue;
    const sol = solveCube(cube, {
      maxLength: cur ? cur.length - 1 : 22, d1min: 12, d1max: 12, first: false,
      callCap: PASS2_CALL_CAP, budget, tables,
    });
    if (sol !== null && (!cur || sol.length < cur.length)) best.set(id, sol);
    if (budget.used >= budget.limit) break;
  }

  for (const id of ids) {
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    const sol = best.get(id);
    writeFileSync(
      join(OUTPUT_DIR, id, 'solution.txt'),
      sol ? sol.map(moveName).join(' ') + '\n' : '\n',
    );
  }
}

main();
