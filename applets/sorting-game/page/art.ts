// Pixel art: one base cat, recoloured per colour; a house and a box.
// Each sprite is a grid of letters turned into an SVG data URL once and cached.

export interface CatColor {
  name: string;
  base: string;
}

export const CAT_COLORS: CatColor[] = [
  { name: "Ginger", base: "#f08a3c" },
  { name: "Sky", base: "#4fa6e0" },
  { name: "Rose", base: "#e8669e" },
  { name: "Mint", base: "#3fbf8f" },
  { name: "Lilac", base: "#9b72e3" },
  { name: "Lemon", base: "#e8c13a" },
  { name: "Cocoa", base: "#a56b45" },
  { name: "Slate", base: "#7e8796" },
  { name: "Cherry", base: "#e0504a" },
  { name: "Lime", base: "#8cc84b" },
  { name: "Navy", base: "#4a5fc9" },
  { name: "Ink", base: "#3c3a48" },
];

function hex(c: string): [number, number, number] {
  const v = parseInt(c.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function mix(a: string, b: string, t: number): string {
  const x = hex(a), y = hex(b);
  const m = x.map((v, i) => Math.round(v + (y[i] - v) * t));
  return "#" + m.map((v) => v.toString(16).padStart(2, "0")).join("");
}

// Left half of the cat, mirrored to make the face. b body, d stripe,
// l cream, p pink ear, k blush, e eye, w eye shine, n nose, m mouth.
const CAT_HALF = [
  "..b.....",
  "..bb....",
  "..bpb...",
  "..bppbbb",
  "..bbbbdb",
  ".bbbbbbb",
  ".bbwebbb",
  ".bbeebbb",
  ".blbbbbn",
  ".bbllllm",
  "..bbllll",
  "...bbbbb",
  "..bbblll",
  ".bbbllll",
  ".bdbllll",
  ".bbbllll",
  "..lll.ll",
];

// Closed, happy eyes (^ ^) replace rows 6 and 7.
const CLOSED_EYES = [".bbbebbb", ".bebebbb"];

// Tail pixels to the right of the body: [row, col].
const TAIL: [number, number][] = [[16, 16], [16, 17], [15, 17], [14, 18], [13, 18], [12, 18], [11, 18], [10, 17]];

// Hind leg raised to scratch behind the ear, two frames: leg pixels, paw pixels.
const SCRATCH_LEG: [number, number][][] = [
  [[14, 15], [13, 15], [13, 16], [12, 16], [11, 16], [10, 16], [9, 16], [8, 16], [7, 16], [6, 16], [5, 16], [12, 17], [11, 17], [10, 17], [9, 17], [8, 17], [7, 17], [6, 17]],
  [[14, 15], [13, 15], [13, 16], [12, 16], [11, 16], [10, 16], [9, 16], [8, 16], [7, 16], [12, 17], [11, 17], [10, 17], [9, 17], [8, 17]],
];
const SCRATCH_PAW: [number, number][][] = [
  [[4, 15], [4, 16], [3, 16], [5, 17]],
  [[6, 15], [6, 16], [5, 16], [7, 17]],
];

type Grid = string[][];

export type CatPose = "sit" | "blink" | "scratch1" | "scratch2";

function mirror(half: string[], width: number): Grid {
  return half.map((row) => {
    const full = (row + row.split("").reverse().join("")).split("");
    while (full.length < width) full.push(".");
    return full;
  });
}

function catGrid(pose: CatPose): Grid {
  const half = CAT_HALF.slice();
  if (pose !== "sit") { half[6] = CLOSED_EYES[0]; half[7] = CLOSED_EYES[1]; }
  if (pose === "scratch1" || pose === "scratch2") half[8] = ".bkbbbbn";
  const g = mirror(half, 19);
  if (pose === "scratch1" || pose === "scratch2") {
    const f = pose === "scratch1" ? 0 : 1;
    for (const c of [11, 12, 13]) g[16][c] = "."; // the raised foot leaves the floor
    for (const [r, c] of SCRATCH_LEG[f]) g[r][c] = "b";
    for (const [r, c] of SCRATCH_PAW[f]) g[r][c] = "l";
  } else {
    for (const [r, c] of TAIL) g[r][c] = "b";
  }
  return g;
}

// A cat held up by the scruff of its neck: head on top, front legs hanging
// limp in front of the belly, a long body, hind legs and tail dangling.
function scruffGrid(): Grid {
  const w = 16, hgt = 30;
  const g: Grid = Array.from({ length: hgt }, () => Array.from({ length: w }, () => "."));
  const head = CAT_HALF.slice(0, 11);
  head[8] = ".bkbbbbn"; // blush
  mirror(head, w).forEach((row, r) => { g[r] = row; });
  const fill = (r0: number, r1: number, c0: number, c1: number, ch: string) => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) g[r][c] = ch;
  };
  fill(11, 11, 5, 10, "b"); fill(11, 11, 6, 9, "l"); // neck
  fill(12, 23, 4, 11, "b"); // body
  fill(13, 23, 6, 9, "l"); // belly
  // front legs hanging limp in front of the belly, outlined so they read apart
  fill(12, 19, 3, 5, "b"); fill(13, 21, 6, 6, "o"); fill(20, 21, 3, 5, "l"); fill(22, 22, 3, 6, "o");
  fill(12, 19, 10, 12, "b"); fill(13, 21, 9, 9, "o"); fill(20, 21, 10, 12, "l"); fill(22, 22, 9, 12, "o");
  g[21][4] = "o"; g[21][11] = "o"; // toes
  // hind legs dangling apart, with feet
  fill(24, 26, 4, 6, "b"); fill(24, 26, 9, 11, "b"); fill(23, 25, 7, 8, "l");
  fill(27, 28, 4, 6, "l"); fill(27, 28, 9, 11, "l"); g[28][5] = "o"; g[28][10] = "o";
  // tail hanging from the rump
  for (const [r, c] of [[22, 13], [23, 13], [24, 14], [25, 14], [26, 14], [27, 14], [28, 13], [29, 13]] as [number, number][]) g[r][c] = "b";
  return g;
}

const HOUSE: string[] = [
  "...........cc.....",
  ".......r...cc.....",
  "......rrr..cc.....",
  ".....rrrrr.cc.....",
  "....rrrrrrrcc.....",
  "...rrrrrrrrrrr....",
  "..rrrrrrrrrrrrr...",
  ".rrrrrrrrrrrrrrr..",
  "rrrrrrrrrrrrrrrrr.",
  ".bbbbbbbbbbbbbbb..",
  ".bwwwbbbbbbbdddb..",
  ".bwkwbbbbbbdddddb.",
  ".bwwwbbbbbbdddddb.",
  ".bbbbbbbbbbddyddb.",
  ".bbbbbbbbbbdddddb.",
  ".bbbbbbbbbbdddddb.",
];

const BOX: string[] = [
  "................",
  ".tttttttttttttt.",
  ".tttttttsttttttt",
  ".ssssssssssssss.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkhkkksskkkkk.",
  ".kkhhhkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".ssssssssssssss.",
];

// The same box with its flaps thrown open and the dark inside showing.
const OPEN_BOX: string[] = [
  "t..............t",
  "tt............tt",
  ".tt..........tt.",
  ".sttiiiiiiiitts.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkhkkksskkkkk.",
  ".kkhhhkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".kkkkkkksskkkkk.",
  ".ssssssssssssss.",
];

// Adds a one-pixel outline (8-neighbour) around every filled pixel.
function outlined(rows: Grid): Grid {
  const h = rows.length + 2, w = Math.max(...rows.map((r) => r.length)) + 2;
  const g: Grid = Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => rows[r - 1]?.[c - 1] ?? "."));
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (g[r][c] !== ".") continue;
    let near = false;
    for (let dr = -1; dr <= 1 && !near; dr++) for (let dc = -1; dc <= 1; dc++) {
      const v = g[r + dr]?.[c + dc];
      if (v && v !== "." && v !== "o") { near = true; break; }
    }
    if (near) g[r][c] = "o";
  }
  return g;
}

function toSvg(g: Grid, palette: Record<string, string>): string {
  const rects: string[] = [];
  g.forEach((row, y) => row.forEach((ch, x) => {
    const fill = palette[ch];
    if (fill) rects.push(`<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${fill}"/>`);
  }));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g[0].length} ${g.length}" shape-rendering="crispEdges">${rects.join("")}</svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

const cache = new Map<string, string>();
function cached(key: string, make: () => string): string {
  let v = cache.get(key);
  if (!v) { v = make(); cache.set(key, v); }
  return v;
}

export const CAT_SIZE = { w: 21, h: 19 }; // pixels including the outline
export const SCRUFF_SIZE = { w: 18, h: 32 };
export const HOUSE_SIZE = { w: 20, h: 18 };
export const BOX_SIZE = { w: 18, h: 15 };

function catPalette(color: number): Record<string, string> {
  const base = CAT_COLORS[color % CAT_COLORS.length].base;
  return {
    b: base,
    d: mix(base, "#000000", 0.22),
    l: mix(base, "#fff6ea", 0.62),
    p: "#f6a9c0",
    k: "#f59ab4",
    e: "#1c1a24",
    w: "#ffffff",
    n: "#f27fa0",
    m: "#2a2230",
    o: mix(base, "#1a1422", 0.72),
  };
}

export function catSprite(color: number, pose: CatPose = "sit"): string {
  return cached(`cat-${pose}-${color}`, () => toSvg(outlined(catGrid(pose)), catPalette(color)));
}

export function scruffSprite(color: number): string {
  return cached(`scruff-${color}`, () => toSvg(outlined(scruffGrid()), catPalette(color)));
}

export function houseSprite(color: number): string {
  return cached("house" + color, () => {
    const base = CAT_COLORS[color % CAT_COLORS.length].base;
    return toSvg(outlined(HOUSE.map((r) => r.split(""))), {
      r: mix(base, "#000000", 0.28),
      c: mix(base, "#000000", 0.45),
      b: base,
      w: "#fff4c7",
      k: mix(base, "#000000", 0.35),
      d: mix(base, "#1a1422", 0.55),
      y: "#ffd76a",
      o: mix(base, "#1a1422", 0.75),
    });
  });
}

export function emptyHouseSprite(): string {
  return cached("house-empty", () => toSvg(outlined(HOUSE.map((r) => r.split(""))), {
    r: "#b9b2c4", c: "#a49cb0", b: "#d9d3e2", w: "#f3f0f7", k: "#b9b2c4", d: "#b0a8bc", y: "#e6e0ec", o: "#8f879c",
  }));
}

export function boxSprite(): string {
  return cached("box", () => toSvg(outlined(BOX.map((r) => r.split(""))), {
    t: "#e2b77a", s: "#b98648", k: "#d49d5c", h: "#f0c98f", o: "#6e4a24",
  }));
}

export function openBoxSprite(): string {
  return cached("box-open", () => toSvg(outlined(OPEN_BOX.map((r) => r.split(""))), {
    t: "#e2b77a", s: "#b98648", k: "#d49d5c", h: "#f0c98f", i: "#5e3d1c", o: "#6e4a24",
  }));
}

export function colorName(color: number): string {
  return CAT_COLORS[color % CAT_COLORS.length].name;
}
