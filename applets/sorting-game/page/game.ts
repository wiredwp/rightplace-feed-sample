// Kitty sorting game rules, level generator and solver. Pure functions, no UI.
//
// A shelf is a row of slots read left to right. Boxed cats sit at the left
// end; visible cats follow them. The right-most cat moves together with the
// same-coloured cats in a row beside it. They move to the right end of another
// shelf, only next to a cat of the same colour or onto an empty shelf; as many
// as fit there move and the rest stay where they were.
// A box opens as soon as it is the right-most thing on its shelf: when the cat
// next to it moves away or is cleared.
// A shelf that is full of cats of one colour (`group` equals `cap`) clears when
// that colour is one of the houses on top; the house then takes a new colour.

export const HOUSES = 3; // houses shown at a time

export interface Item {
  id: number;
  color: number;
  boxed: boolean;
}

export interface GameState {
  shelves: Item[][];
  houses: (number | null)[];
  queue: number[]; // colours not yet shown on a house, in order
  colors: number; // colours in this level
  cap: number; // slots per shelf
  group: number; // cats per colour; equals cap, so only a full shelf clears
}

export interface Move {
  from: number;
  to: number;
}

export interface Clear {
  shelf: number;
  color: number;
  house: number;
  ids: number[];
}

// ---- Random numbers ---------------------------------------------------------

export type Rng = () => number;

export function makeRng(seed: number): Rng {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(list: T[], rng: Rng): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---- Rules ------------------------------------------------------------------

export function clone(s: GameState): GameState {
  return { ...s, shelves: s.shelves.map((sh) => sh.map((it) => ({ ...it }))), houses: s.houses.slice(), queue: s.queue.slice() };
}

export function visibleCats(shelf: Item[]): Item[] {
  return shelf.filter((it) => !it.boxed);
}

export function topCat(shelf: Item[]): Item | null {
  const last = shelf[shelf.length - 1];
  return last && !last.boxed ? last : null;
}

export function canMove(s: GameState, m: Move): boolean {
  if (m.from === m.to) return false;
  const from = s.shelves[m.from];
  const to = s.shelves[m.to];
  if (!from || !to) return false;
  const cat = topCat(from);
  if (!cat || to.length >= s.cap) return false;
  const under = topCat(to);
  return to.length === 0 || (under !== null && under.color === cat.color);
}

export function legalMoves(s: GameState): Move[] {
  const out: Move[] = [];
  for (let from = 0; from < s.shelves.length; from++) {
    for (let to = 0; to < s.shelves.length; to++) if (canMove(s, { from, to })) out.push({ from, to });
  }
  return out;
}

// Opens every box that is now the right-most thing on its shelf.
function openBoxes(s: GameState): void {
  for (const sh of s.shelves) {
    const last = sh[sh.length - 1];
    if (last && last.boxed) last.boxed = false;
  }
}

// Same-coloured cats in a row at the right end of a shelf.
export function runLength(shelf: Item[]): number {
  let n = 0;
  const top = topCat(shelf);
  for (let i = shelf.length - 1; i >= 0 && top && !shelf[i].boxed && shelf[i].color === top.color; i--) n++;
  return n;
}

// How many cats a move carries: the whole row, or as many as fit.
export function moveCount(s: GameState, m: Move): number {
  if (!canMove(s, m)) return 0;
  return Math.min(runLength(s.shelves[m.from]), s.cap - s.shelves[m.to].length);
}

// Moves the cats and opens the box they uncover. Clears are separate.
export function applyMove(s: GameState, m: Move): GameState {
  const k = moveCount(s, m);
  const n = clone(s);
  const from = n.shelves[m.from];
  n.shelves[m.to].push(...from.splice(from.length - k, k));
  openBoxes(n);
  return n;
}

export function findClear(s: GameState): Clear | null {
  for (let i = 0; i < s.shelves.length; i++) {
    const cats = visibleCats(s.shelves[i]);
    if (cats.length !== s.group) continue;
    const color = cats[0].color;
    if (!cats.every((c) => c.color === color)) continue;
    const house = s.houses.indexOf(color);
    if (house < 0) continue;
    return { shelf: i, color, house, ids: cats.map((c) => c.id) };
  }
  return null;
}

function hasBoxed(s: GameState, color: number): boolean {
  return s.shelves.some((sh) => sh.some((it) => it.boxed && it.color === color));
}

// Removes the cleared cats, opens the box next to them and swaps the house colour.
export function applyClear(s: GameState, c: Clear): GameState {
  const n = clone(s);
  n.shelves[c.shelf] = n.shelves[c.shelf].filter((it) => it.boxed);
  openBoxes(n);
  // Next colour: the first in line whose cats are all uncovered, else the first in line.
  const ready = n.queue.findIndex((col) => !hasBoxed(n, col));
  n.houses[c.house] = n.queue.length > 0 ? n.queue.splice(ready >= 0 ? ready : 0, 1)[0] : null;
  return n;
}

export function settle(s: GameState): GameState {
  let cur = s;
  for (let c = findClear(cur); c; c = findClear(cur)) cur = applyClear(cur, c);
  return cur;
}

export function isWon(s: GameState): boolean {
  return s.shelves.every((sh) => sh.length === 0);
}

export function isStuck(s: GameState): boolean {
  return !isWon(s) && legalMoves(s).length === 0;
}

// ---- Solver -----------------------------------------------------------------
// Depth-first search over moves with a visited set and move ordering. Used to
// prove every generated level can be cleared, and for hints.

function stateKey(s: GameState): string {
  const shelves = s.shelves.map((sh) => sh.map((it) => (it.boxed ? "#" : "") + it.color).join(",")).sort().join("|");
  return shelves + "/" + s.houses.join(",") + "/" + s.queue.join(",");
}

function isPure(shelf: Item[]): boolean {
  return shelf.length > 0 && shelf.every((it) => !it.boxed && it.color === shelf[0].color);
}

function orderedMoves(s: GameState): Move[] {
  const moves = legalMoves(s);
  const scored: { m: Move; v: number }[] = [];
  let emptyUsed = false;
  for (const m of moves) {
    const from = s.shelves[m.from];
    const to = s.shelves[m.to];
    const cat = topCat(from)!;
    const fromRun = runLength(from);
    if (to.length === 0) {
      if (isPure(from)) continue; // moving a tidy shelf to an empty one gains nothing
      if (emptyUsed) continue; // every empty shelf is the same
      emptyUsed = true;
    }
    let v = 0;
    const isHouse = s.houses.includes(cat.color);
    if (to.length > 0) {
      v += 10 + runLength(to) * 4;
      if (isPure(to)) v += 8;
      const k = Math.min(fromRun, s.cap - to.length);
      if (isPure(to) && to.length + k === s.group && isHouse) v += 100;
      if (k < fromRun) v -= 6; // splits a row
    } else {
      v += fromRun === from.length ? -20 : 2;
    }
    if (from.length > fromRun && from[from.length - fromRun - 1].boxed) v += 12; // opens a box
    if (isHouse) v += 3;
    scored.push({ m, v });
  }
  return scored.sort((a, b) => b.v - a.v).map((x) => x.m);
}

export interface SolveResult {
  moves: Move[] | null; // a full solution, when found
  exhausted: boolean; // true when every reachable state was searched
}

// "Game over" is only declared when the search proved there is no way out.
export function analyse(start: GameState, nodeLimit = 30000): SolveResult {
  const visited = new Set<string>();
  const path: Move[] = [];
  let nodes = 0;
  const dfs = (s: GameState): boolean => {
    if (isWon(s)) return true;
    if (++nodes > nodeLimit) return false;
    const key = stateKey(s);
    if (visited.has(key)) return false;
    visited.add(key);
    for (const m of orderedMoves(s)) {
      path.push(m);
      if (dfs(settle(applyMove(s, m)))) return true;
      path.pop();
      if (nodes > nodeLimit) return false;
    }
    return false;
  };
  const found = dfs(settle(start));
  return { moves: found ? path.slice() : null, exhausted: !found && nodes <= nodeLimit };
}

export function solve(start: GameState, nodeLimit = 30000): Move[] | null {
  return analyse(start, nodeLimit).moves;
}

// True when the board can no longer be cleared, as proved by a full search.
export function isLost(s: GameState, nodeLimit = 40000): boolean {
  if (isWon(s)) return false;
  if (legalMoves(s).length === 0) return true;
  const r = analyse(s, nodeLimit);
  return r.moves === null && r.exhausted;
}

// ---- Level generator --------------------------------------------------------

export interface LevelShape {
  colors: number;
  shelves: number;
  cap: number;
  group: number;
  boxes: number;
}

// Each level adds shelves and, every few levels, more cats per shelf. A shelf
// clears only when it is full, so every colour has exactly `cap` cats.
export function levelShape(level: number): LevelShape {
  const cap = level <= 3 ? 4 : level <= 6 ? 5 : 6;
  const group = cap;
  const colors = Math.min(3 + level, 10);
  const shelves = Math.ceil((colors * group) / cap) + 2;
  const boxes = Math.min(level + 1, colors * group - shelves);
  return { colors, shelves, cap, group, boxes };
}

function randomLayout(shape: LevelShape, boxes: number, rng: Rng): GameState {
  const { colors, cap, group } = shape;
  const total = colors * group;
  const items: Item[] = shuffle(
    Array.from({ length: total }, (_, i) => ({ id: i + 1, color: Math.floor(i / group), boxed: false })),
    rng,
  );
  // Fill all but one shelf to random heights; the last one starts empty.
  const filled = shape.shelves - 1;
  const slots = shuffle(Array.from({ length: filled * cap }, (_, i) => i % filled), rng).slice(0, total);
  const counts = Array.from({ length: shape.shelves }, (_, i) => slots.filter((x) => x === i).length);
  const shelves: Item[][] = [];
  let k = 0;
  for (const n of shuffle(counts, rng)) { shelves.push(items.slice(k, k + n)); k += n; }
  // Boxes go at the left end; the right-most item of a shelf is never boxed.
  let left = boxes;
  for (const i of shuffle(shelves.map((_, j) => j), rng)) {
    if (left === 0) break;
    const n = Math.min(left, shelves[i].length - 1, 1 + Math.floor(rng() * 2));
    for (let j = 0; j < n; j++) shelves[i][j].boxed = true;
    left -= Math.max(n, 0);
  }
  const order = shuffle(Array.from({ length: colors }, (_, i) => i), rng);
  const s: GameState = { shelves, houses: [], queue: order, colors, cap, group };
  // First houses: colours whose cats are all uncovered come first.
  const open = order.filter((c) => !hasBoxed(s, c));
  const first = [...open, ...order.filter((c) => !open.includes(c))].slice(0, HOUSES);
  return { ...s, houses: first, queue: order.filter((c) => !first.includes(c)) };
}

function startsCleared(s: GameState): boolean {
  return s.shelves.some((sh) => {
    const cats = visibleCats(sh);
    return cats.length === s.group && cats.every((c) => c.color === cats[0].color);
  });
}

// Returns a level the solver has cleared, so a full solution always exists.
export function generateLevel(level: number, seed: number): GameState {
  const shape = levelShape(level);
  const rng = makeRng(seed);
  for (let boxes = shape.boxes; boxes >= 0; boxes--) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const s = randomLayout(shape, boxes, rng);
      if (startsCleared(s)) continue;
      if (solve(s, 20000)) return s;
    }
  }
  // Last resort: one more empty shelf and no boxes, still checked by the solver.
  for (;;) {
    const s = randomLayout({ ...shape, shelves: shape.shelves + 1 }, 0, rng);
    if (!startsCleared(s) && solve(s, 60000)) return s;
  }
}
