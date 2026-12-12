// Kitty Sort: drag cats between shelves onto cats of the same colour, gather a
// full row of a house colour on one shelf, and watch them fly home.
// React and react-dom are provided by RightPlace at run time.

import { createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import "./page.css";
import {
  type Clear, type GameState, type Item, type Move,
  analyse, applyClear, applyMove, canMove, findClear, generateLevel, isLost, isWon, moveCount, runLength, visibleCats,
} from "./game";
import {
  type AppletStateLike, GameStore, LocalStore, PairStore, type ResourceDbLike, type ResourceSyncLike,
  type Snapshot as SavedSnapshot, type SyncStatusLike, errorCode,
} from "./save";
import { type CatPose, boxSprite, catSprite, colorName, emptyHouseSprite, houseSprite, openBoxSprite, scruffSprite } from "./art";

export interface MountReturn {
  unmount: () => void;
}

interface MountCtxLike extends AppletCtx {
  tabPath?: string;
}

type Theme = "dark" | "light";

// Page colours per theme. The background is a slow, soft gradient.
const COLORS = {
  dark: {
    g1: "#1d1b33", g2: "#2b2342", g3: "#1c3140", g4: "#2a2238",
    text: "#f3eff8", muted: "#c4bdd2", panel: "rgba(255,255,255,0.06)", card: "#2a2540", border: "rgba(255,255,255,0.14)",
    wood: "#8a5a3a", woodTop: "#a8724c", woodEdge: "#5e3b25", shadow: "rgba(0,0,0,0.35)",
    over: "rgba(255,255,255,0.12)", hint: "rgba(255,220,140,0.16)", accent: "#ffd48a",
    veil: "rgba(15,12,28,0.6)",
  },
  light: {
    g1: "#fde2e4", g2: "#e2ece9", g3: "#dfe7fd", g4: "#f6eac2",
    text: "#2c2838", muted: "#5d576b", panel: "rgba(255,255,255,0.55)", card: "#fffdf9", border: "rgba(60,50,80,0.14)",
    wood: "#b97a4b", woodTop: "#d39a68", woodEdge: "#8a5532", shadow: "rgba(70,50,90,0.18)",
    over: "rgba(255,255,255,0.7)", hint: "rgba(255,200,90,0.28)", accent: "#c07a1c",
    veil: "rgba(250,245,255,0.6)",
  },
};

// Sprite and layout sizes, in pixel-art units; one unit is --u CSS pixels.
const SLOT_W = 23;
const SHELF_H = 27; // cat row + plank + padding
const GAP_X = 18;
const GAP_Y = 22;

const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const newSeed = () => Math.floor(Math.random() * 1e9);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function hostTheme(): Theme {
  const root = document.documentElement;
  return root.classList.contains("dark") || root.dataset.theme === "dark" ? "dark" : "light";
}

function openedIds(prev: GameState, next: GameState): number[] {
  const wasBoxed = new Set(prev.shelves.flat().filter((it) => it.boxed).map((it) => it.id));
  return next.shelves.flat().filter((it) => !it.boxed && wasBoxed.has(it.id)).map((it) => it.id);
}

interface Snapshot {
  game: GameState;
  moves: number;
}

interface DragState {
  from: number;
  ids: number[];
  color: number;
  targets: number[];
}

interface PageSdk {
  appletState?: AppletStateLike;
  resourceDb?: ResourceDbLike;
  resourceSync?: ResourceSyncLike;
}

function Page({ ctx }: { ctx: MountCtxLike }) {
  const sdk = useMemo(() => (ctx.sdk ?? {}) as unknown as PageSdk, [ctx]);
  const [theme, setTheme] = useState<Theme>(hostTheme);
  const [boot] = useState(() => { const s = newSeed(); return { seed: s, game: generateLevel(1, s) }; });
  const [level, setLevel] = useState(1);
  const [seed, setSeed] = useState(boot.seed);
  const [game, setGame] = useState<GameState>(boot.game);
  const [moves, setMoves] = useState(0);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [landed, setLanded] = useState<Set<number>>(new Set());
  const [revealed, setRevealed] = useState<Set<number>>(new Set());
  const [hint, setHint] = useState<Move | null>(null);
  const [note, setNote] = useState("");
  const [lost, setLost] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [unit, setUnit] = useState(3);
  const [cols, setCols] = useState(3);

  const rootRef = useRef<HTMLDivElement>(null);
  const shelvesRef = useRef<HTMLDivElement>(null);
  const fxRef = useRef<HTMLDivElement>(null);
  const catEls = useRef(new Map<number, HTMLImageElement>());
  const shelfEls = useRef<(HTMLElement | null)[]>([]);
  const houseEls = useRef<(HTMLElement | null)[]>([]);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // Latest values for pointer handlers registered on window.
  const live = useRef({ game, lost, unit, dragging: false });
  live.current = { game, lost, unit, dragging: drag !== null };

  const resetView = () => {
    setHidden(new Set()); setLanded(new Set()); setRevealed(new Set()); setHint(null); setNote(""); setLost(false);
    clearFx();
  };

  // A fresh board for a level; the seed makes the same board again on Restart.
  const startLevel = (nextLevel: number, nextSeed: number) => {
    setLevel(nextLevel); setSeed(nextSeed); setGame(generateLevel(nextLevel, nextSeed));
    setMoves(0); setHistory([]); resetView();
  };

  // ---- Saving: one snapshot in the Resource's database, synced when sync is on.
  const store = useMemo<PairStore | null>(() => {
    const db = sdk.resourceDb ? new GameStore(sdk.resourceDb) : null;
    const local = sdk.appletState ? new LocalStore(sdk.appletState) : null;
    return db || local ? new PairStore(db, local) : null;
  }, [sdk]);
  const writer = useMemo(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, []);
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<"none" | "saved" | "error">("none");
  const [saveError, setSaveError] = useState("");
  const lastJson = useRef(""); // the snapshot this page last saved or applied
  const lastStamp = useRef(0); // its time; a newer row from another page is applied

  const applySaved = (snap: SavedSnapshot) => {
    lastJson.current = JSON.stringify(snap);
    setLevel(snap.level); setSeed(snap.seed); setGame(snap.game); setMoves(snap.moves);
    setHistory([]); resetView();
    if (findClear(snap.game)) window.setTimeout(() => alive.current && settleNow(), 400);
  };

  useEffect(() => {
    if (!store) { setLoaded(true); return; }
    let cancelled = false;
    store.load().then((saved) => {
      if (cancelled) return;
      if (saved) { lastStamp.current = saved.updatedAt; applySaved(saved.snapshot); }
      setSaveState("saved");
      setLoaded(true);
    }).catch((e) => { if (!cancelled) { setSaveState("error"); setSaveError(errorCode(e)); setLoaded(true); } });
    return () => { cancelled = true; };
  }, [store]);

  // Save after every settled change. Comparing with the last snapshot keeps a
  // page from writing back what it just received from another device.
  useEffect(() => {
    if (!store || !loaded) return;
    const snap: SavedSnapshot = { v: 1, level, seed, moves, game };
    const json = JSON.stringify(snap);
    if (json === lastJson.current) return;
    const t = window.setTimeout(() => {
      lastJson.current = json;
      const updatedAt = Math.max(Date.now(), lastStamp.current + 1);
      lastStamp.current = updatedAt;
      store.save({ snapshot: snap, updatedAt, writer })
        .then(() => { if (alive.current) { setSaveState("saved"); setSaveError(""); } })
        .catch((e) => { if (alive.current) { lastJson.current = ""; setSaveState("error"); setSaveError(errorCode(e)); } });
    }, 250);
    return () => window.clearTimeout(t);
  }, [store, loaded, level, seed, moves, game, writer]);

  // Another device's save arrives through sync as a newer row; take it while
  // nothing is moving here.
  useEffect(() => {
    if (!store || !store.synced || !loaded) return;
    const poll = window.setInterval(() => {
      if (live.current.dragging || !store.synced) return;
      store.load().then((saved) => {
        if (!saved || !alive.current || saved.writer === writer || saved.updatedAt <= lastStamp.current) return;
        if (live.current.dragging) return;
        lastStamp.current = saved.updatedAt;
        if (JSON.stringify(saved.snapshot) === lastJson.current) return;
        applySaved(saved.snapshot);
        setNote("Picked up the game from your other device.");
      }).catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(poll);
  }, [store, loaded, writer]);

  // ---- Sync switch for this Resource. ---------------------------------------
  const [sync, setSync] = useState<SyncStatusLike | null>(null);
  useEffect(() => {
    if (!sdk.resourceSync) return;
    let stopped = false;
    const read = () => sdk.resourceSync!.status().then((st) => !stopped && setSync(st)).catch(() => undefined);
    void read();
    const t = window.setInterval(read, 5000);
    return () => { stopped = true; window.clearInterval(t); };
  }, [sdk]);
  const toggleSync = async () => {
    const rs = sdk.resourceSync;
    if (!rs) return;
    try {
      setSync(sync?.enabled ? await rs.disable() : await rs.enable());
    } catch (e) {
      setNote(`Sync could not be changed: ${String((e as Error)?.message ?? e)}`);
    }
  };

  // ---- Responsive size: the largest unit at which every shelf fits. --------
  const measure = useCallback(() => {
    const root = rootRef.current;
    const host = root?.parentElement;
    const shelvesEl = shelvesRef.current;
    if (!root || !host || !shelvesEl) return;
    const n = live.current.game.shelves.length;
    const cap = live.current.game.cap;
    const w = Math.max(200, host.clientWidth - 40);
    const hh = host.clientHeight;
    const hAvail = hh > 0 ? Math.max(160, hh - shelvesEl.offsetTop - 28) : Infinity;
    let best = { u: 0, c: 1 };
    for (let c = 1; c <= n; c++) {
      const rows = Math.ceil(n / c);
      const uW = (w - (c - 1) * GAP_X) / c / (cap * SLOT_W + 4);
      const uH = (hAvail - (rows - 1) * GAP_Y) / rows / SHELF_H;
      const u = Math.min(uW, uH);
      if (u > best.u + 0.01) best = { u, c };
    }
    setUnit(clamp(Math.floor(best.u * 4) / 4, 1.25, 6));
    setCols(best.c);
  }, []);

  useLayoutEffect(() => { measure(); }, [measure, game.shelves.length, game.cap]);
  useEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(host);
    return () => ro.disconnect();
  }, [measure]);

  // ---- Game over: proved by a full search after every settled move. --------
  useEffect(() => {
    if (isWon(game)) { setLost(false); return; }
    const t = window.setTimeout(() => { if (alive.current) setLost(isLost(game)); }, 60);
    return () => window.clearTimeout(t);
  }, [game]);

  // ---- Idle life: now and then a cat blinks or scratches behind its ear. ----
  useEffect(() => {
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => { const t = window.setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    const pose = (img: HTMLImageElement, p: CatPose) => { const c = Number(img.dataset.color); if (img.isConnected) img.src = catSprite(c, p); };
    const tick = window.setInterval(() => {
      const imgs = [...catEls.current.values()].filter((el) => el.isConnected && el.dataset.idle === "1");
      if (imgs.length === 0) return;
      const img = imgs[Math.floor(Math.random() * imgs.length)];
      if (Math.random() < 0.35) {
        for (let k = 0; k < 10; k++) later(() => pose(img, k % 2 === 0 ? "scratch1" : "scratch2"), k * 130);
        later(() => pose(img, "sit"), 10 * 130);
      } else {
        pose(img, "blink");
        later(() => pose(img, "sit"), 150);
      }
    }, 1400);
    return () => { window.clearInterval(tick); timers.forEach((t) => window.clearTimeout(t)); };
  }, []);

  const c = COLORS[theme];
  const won = isWon(game);
  const homeCount = game.colors - new Set(game.shelves.flat().map((it) => it.color)).size;

  // ---- Opening a box: it shakes, bursts open and sinks away as the cat pops out.
  const opened = useRef(new Set<number>());
  useLayoutEffect(() => {
    const fresh = [...revealed].filter((id) => !opened.current.has(id));
    opened.current = new Set(revealed);
    const fx = fxRef.current;
    if (!fx || fresh.length === 0) return;
    const fr = fx.getBoundingClientRect();
    const u = live.current.unit;
    for (const id of fresh) {
      const slot = catEls.current.get(id)?.parentElement?.parentElement;
      if (!slot) continue;
      const r = slot.getBoundingClientRect();
      const w = 18 * u, hgt = 15 * u;
      const box = document.createElement("img");
      box.src = boxSprite();
      box.alt = "";
      box.className = "sg-box-fx";
      Object.assign(box.style, { width: `${w}px`, height: `${hgt}px`, left: `${r.left - fr.left + (r.width - w) / 2}px`, top: `${r.bottom - fr.top - hgt}px` });
      fx.appendChild(box);
      const shake = box.animate([
        { transform: "rotate(0deg)" }, { transform: "rotate(-7deg)" }, { transform: "rotate(7deg)" },
        { transform: "rotate(-5deg)" }, { transform: "rotate(4deg)" }, { transform: "rotate(0deg)" },
      ], { duration: 300, easing: "ease-in-out" });
      void shake.finished.catch(() => undefined).then(() => {
        box.src = openBoxSprite();
        return box.animate([
          { transform: "translateY(0) scale(1, 1)", opacity: 1 },
          { transform: "translateY(0) scale(1.2, 0.82)", opacity: 1, offset: 0.25 },
          { transform: `translateY(${4 * u}px) scale(1.05, 0.6)`, opacity: 0 },
        ], { duration: 420, easing: "ease-out", fill: "forwards" }).finished;
      }).catch(() => undefined).then(() => box.remove());
    }
  }, [revealed]);

  // ---- Clearing: the board clears at once and the flight home is only a
  // picture, so play goes on while cats are in the air. A house keeps showing
  // the colour being cleared until its cats have landed, then takes its next one.
  const [houseQueue, setHouseQueue] = useState<Record<number, number[]>>({});
  const fxGen = useRef(0);
  const houseChain = useRef(new Map<number, Promise<void>>());

  function clearFx() {
    fxGen.current++;
    houseChain.current.clear();
    setHouseQueue({});
    fxRef.current?.querySelectorAll(".sg-ghost").forEach((el) => el.remove());
  }

  function flyHome(clear: Clear, rects: DOMRect[]) {
    const fx = fxRef.current;
    if (!fx) return;
    const gen = fxGen.current;
    const fr = fx.getBoundingClientRect();
    const ghosts = rects.map((r) => {
      const el = document.createElement("img");
      el.src = catSprite(clear.color);
      el.alt = "";
      el.className = "sg-ghost";
      Object.assign(el.style, { left: `${r.left - fr.left}px`, top: `${r.top - fr.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      fx.appendChild(el);
      return { el, r };
    });
    setHouseQueue((q) => ({ ...q, [clear.house]: [...(q[clear.house] ?? []), clear.color] }));
    const prev = houseChain.current.get(clear.house) ?? Promise.resolve();
    const run = prev.then(async () => {
      if (gen !== fxGen.current) return;
      const house = houseEls.current[clear.house];
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (!house || reduce) { await wait(200); return; }
      const hr = house.getBoundingClientRect();
      await Promise.all(ghosts.map(({ el, r }, i) => {
        const dx = hr.left + hr.width / 2 - (r.left + r.width / 2);
        const dy = hr.top + hr.height * 0.62 - (r.top + r.height / 2);
        const spin = i % 2 === 0 ? 14 : -14;
        return el.animate([
          { transform: "translate(0px, 0px) scale(1) rotate(0deg)", opacity: 1 },
          { transform: `translate(${dx * 0.15}px, -36px) scale(1.1) rotate(${-spin / 2}deg)`, opacity: 1, offset: 0.18 },
          { transform: `translate(${dx * 0.55}px, ${dy * 0.5 - 90}px) scale(0.85) rotate(${spin}deg)`, opacity: 1, offset: 0.6 },
          { transform: `translate(${dx}px, ${dy}px) scale(0.22) rotate(0deg)`, opacity: 0 },
        ], { duration: 900, delay: i * 110, easing: "cubic-bezier(.45,.05,.35,1)", fill: "forwards" }).finished.catch(() => undefined);
      }));
      await house.animate([
        { transform: "scale(1)" }, { transform: "scale(1.18, 0.86)" }, { transform: "scale(0.94, 1.08)" }, { transform: "scale(1)" },
      ], { duration: 380, easing: "ease-out" }).finished.catch(() => undefined);
    }).finally(() => {
      ghosts.forEach(({ el }) => el.remove());
      if (gen !== fxGen.current) return;
      setHouseQueue((q) => {
        const rest = (q[clear.house] ?? []).slice(1);
        const n = { ...q };
        if (rest.length) n[clear.house] = rest; else delete n[clear.house];
        return n;
      });
    });
    houseChain.current.set(clear.house, run);
  }

  // Applies every clear the board allows now; the cats leave from where they sit.
  function settleNow() {
    const start = live.current.game;
    let cur = start;
    const steps: { clear: Clear; rects: DOMRect[] }[] = [];
    for (let clear = findClear(cur); clear; clear = findClear(cur)) {
      const shelfRect = shelfEls.current[clear.shelf]?.getBoundingClientRect();
      const rects = clear.ids
        .map((id) => catEls.current.get(id)?.getBoundingClientRect() ?? shelfRect)
        .filter((r): r is DOMRect => !!r);
      steps.push({ clear, rects });
      cur = applyClear(cur, clear);
    }
    if (steps.length === 0) return;
    const opened = openedIds(start, cur);
    setGame(cur);
    if (opened.length) setRevealed((prev) => new Set([...prev, ...opened]));
    for (const st of steps) flyHome(st.clear, st.rects);
  }

  const doMove = useCallback((m: Move) => {
    const g = live.current.game;
    if (!canMove(g, m)) return;
    const k = moveCount(g, m);
    const from = g.shelves[m.from];
    const moved = from.slice(from.length - k).map((it) => it.id);
    setHistory((hs) => [...hs, { game: g, moves }]);
    const next = applyMove(g, m);
    const opened = openedIds(g, next);
    setGame(next); setMoves((n) => n + 1); setHint(null); setNote("");
    setLanded(new Set(moved));
    if (opened.length) setRevealed((prev) => new Set([...prev, ...opened]));
    // Let the cats land first, then clear from the latest board.
    if (findClear(next)) window.setTimeout(() => { if (alive.current) settleNow(); }, 280);
  }, [moves]);

  const doMoveRef = useRef(doMove);
  doMoveRef.current = doMove;

  // ---- Drag and drop: pick a cat up by the scruff of its neck. -------------
  const startDrag = (e: { clientX: number; clientY: number; pointerId: number; preventDefault: () => void }, shelfIdx: number, item: Item) => {
    const { game: g, lost: l, unit: u } = live.current;
    if (l || isWon(g)) return;
    const shelf = g.shelves[shelfIdx];
    const run = runLength(shelf);
    const runItems = shelf.slice(shelf.length - run);
    if (!runItems.some((it) => it.id === item.id)) return; // only the row at the right end moves
    e.preventDefault();
    const fx = fxRef.current;
    if (!fx) return;
    const ids = runItems.map((it) => it.id);
    const targets = g.shelves.map((_, i) => i).filter((i) => canMove(g, { from: shelfIdx, to: i }));

    // The ghost: every cat of the row dangling, the right-most one under the pointer.
    const ghost = document.createElement("div");
    ghost.className = "sg-drag";
    const w = 18 * u, hgt = 32 * u;
    ids.slice().reverse().forEach((_, i) => {
      const img = document.createElement("img");
      img.src = scruffSprite(item.color);
      img.alt = "";
      img.className = "sg-drag__cat";
      Object.assign(img.style, { width: `${w}px`, height: `${hgt}px`, left: `${-i * w * 0.72}px`, top: `${i * u * 1.5}px`, zIndex: String(10 - i), animationDelay: `${-i * 160}ms` });
      ghost.appendChild(img);
    });
    fx.appendChild(ghost);
    const place = (x: number, y: number) => {
      const fr = fx.getBoundingClientRect();
      ghost.style.left = `${x - fr.left - w / 2}px`;
      ghost.style.top = `${y - fr.top - u * 2}px`;
    };
    place(e.clientX, e.clientY);
    // Moving the mouse swings the cats; the swing settles back on its own.
    ghost.style.transformOrigin = `${w / 2}px ${u * 2}px`;
    let lastX = e.clientX, push = 0, tilt = 0, frame = 0;
    const swing = () => {
      const target = Math.max(-22, Math.min(22, -push * 1.1));
      tilt += (target - tilt) * 0.18;
      push *= 0.82;
      ghost.style.transform = `rotate(${tilt.toFixed(2)}deg)`;
      frame = requestAnimationFrame(swing);
    };
    frame = requestAnimationFrame(swing);
    setDrag({ from: shelfIdx, ids, color: item.color, targets });
    setHint(null);

    let hover: number | null = null;
    const hit = (x: number, y: number): number | null => {
      for (let i = 0; i < shelfEls.current.length; i++) {
        const r = shelfEls.current[i]?.getBoundingClientRect();
        if (r && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 30 && y <= r.bottom + 12) return i;
      }
      return null;
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      place(ev.clientX, ev.clientY);
      push += ev.clientX - lastX;
      lastX = ev.clientX;
      const i = hit(ev.clientX, ev.clientY);
      if (i !== hover) { hover = i; setOver(i); }
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      cancelAnimationFrame(frame);
      ghost.style.transform = "";
      const to = ev.type === "pointerup" ? hit(ev.clientX, ev.clientY) : null;
      setOver(null);
      if (to !== null && targets.includes(to)) {
        ghost.remove();
        setDrag(null);
        void doMoveRef.current({ from: shelfIdx, to });
        return;
      }
      // Not a legal spot: the cats go back where they were.
      const home = catEls.current.get(ids[ids.length - 1])?.getBoundingClientRect();
      const gr = ghost.getBoundingClientRect();
      const back = home
        ? ghost.animate([{ transform: "translate(0,0)" }, { transform: `translate(${home.left + home.width / 2 - (gr.left + w / 2)}px, ${home.top - gr.top}px)` }], { duration: 220, easing: "ease-in", fill: "forwards" }).finished
        : Promise.resolve();
      void back.catch(() => undefined).then(() => { ghost.remove(); setDrag(null); });
      if (to !== null && to !== shelfIdx) setNote("Cats only sit next to a cat of the same colour, or on an empty shelf.");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  // ---- Buttons ---------------------------------------------------------------
  const undo = () => {
    if (drag || history.length === 0) return;
    const last = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setGame(last.game); setMoves(last.moves); resetView();
  };

  const restart = () => {
    if (drag) return;
    startLevel(level, seed);
  };

  const showHint = () => {
    if (won || lost) return;
    const r = analyse(game, 40000);
    if (r.moves && r.moves.length > 0) { setHint(r.moves[0]); setNote(""); }
    else setNote("No hint found from here. Try Undo.");
  };

  const vars = {
    "--u": `${unit}px`,
    "--sg-g1": c.g1, "--sg-g2": c.g2, "--sg-g3": c.g3, "--sg-g4": c.g4,
    "--sg-text": c.text, "--sg-muted": c.muted, "--sg-panel": c.panel, "--sg-card": c.card, "--sg-border": c.border,
    "--sg-wood": c.wood, "--sg-wood-top": c.woodTop, "--sg-wood-edge": c.woodEdge, "--sg-shadow": c.shadow,
    "--sg-over": c.over, "--sg-hint": c.hint, "--sg-accent": c.accent, "--sg-veil": c.veil,
  } as Record<string, string>;

  const dragging = new Set(drag?.ids ?? []);
  const saveLabel = !store
    ? "Not saved"
    : saveState === "error" ? `Could not save${saveError ? ` (${saveError})` : ""}`
    : !store.synced && store.dbError ? `Saved on this device; sync unavailable (${store.dbError})`
    : !store.synced ? "Saved on this device; open it as a project item to sync"
    : !sync?.enabled ? "Saved on this device"
    : sync.state === "blocked" ? `Sync paused${sync.code ? ` (${sync.code})` : ""}`
    : sync.state === "syncing" ? "Saved and synced"
    : "Saved, sync starting";
  const message = note || "Drag the right-most cat. Cats of one colour in a row move together.";

  const overlay = won
    ? h("div", { className: "sg-overlay" },
        h("div", { className: "sg-overlay__card" },
          h("h2", { className: "sg-overlay__title" }, "Every kitty is home!"),
          h("div", { className: "sg-overlay__cats" },
            Array.from({ length: Math.min(game.colors, 6) }, (_, k) => h("img", { key: k, className: "sg-overlay__cat", src: catSprite(k), alt: "" }))),
          h("span", { className: "sg-overlay__text" }, `Level ${level} cleared in ${moves} moves.`),
          h(Button, { className: "sg-overlay__next", onClick: () => startLevel(level + 1, newSeed()) }, "Next level"),
        ))
    : lost
      ? h("div", { className: "sg-overlay" },
          h("div", { className: "sg-overlay__card" },
            h("h2", { className: "sg-overlay__title" }, "Game over"),
            h("img", { className: "sg-overlay__cat", src: catSprite(game.houses.find((x) => x !== null) ?? 0, "blink"), alt: "" }),
            h("span", { className: "sg-overlay__text" }, "These shelves can no longer all be cleared."),
            h("div", { className: "sg-overlay__actions" },
              h(Button, { className: "sg-overlay__undo", variant: "outline", onClick: undo, disabled: history.length === 0 }, "Undo"),
              h(Button, { className: "sg-overlay__restart", variant: "outline", onClick: restart }, "Restart level"),
              h(Button, { className: "sg-overlay__new", onClick: () => startLevel(level, newSeed()) }, "New board"),
            ),
          ))
      : null;

  return h(
    "div",
    { ref: rootRef, className: "sg-page comp-sorting-game-page", "data-theme": theme, style: vars },
    h("div", { className: "sg-page__toolbar" },
      h("div", null,
        h("h1", { className: "sg-page__title" }, "Kitty Sort"),
        h("div", { className: "sg-page__stats" },
          h("span", { className: "sg-page__stat" }, `Level ${level}`),
          h("span", { className: "sg-page__stat" }, `Moves ${moves}`),
          h("span", { className: "sg-page__stat" }, `Colours home ${homeCount} / ${game.colors}`),
          h("span", { className: "sg-page__stat sg-page__save" }, saveLabel),
        ),
      ),
      h("div", { className: "sg-page__actions" },
        h(Button, { className: "sg-page__hint", variant: "outline", onClick: showHint, disabled: won || lost }, "Hint"),
        h(Button, { className: "sg-page__undo", variant: "outline", onClick: undo, disabled: history.length === 0 }, "Undo"),
        h(Button, { className: "sg-page__restart", variant: "outline", onClick: restart }, "Restart"),
        h(Button, { className: "sg-page__new", variant: "outline", onClick: () => startLevel(level, newSeed()) }, "New board"),
        sdk.resourceSync
          ? h(Button, { className: "sg-page__sync", variant: "outline", onClick: toggleSync, title: sync?.code ?? sync?.state ?? "" }, sync?.enabled ? "Sync on" : "Sync off")
          : null,
        h(Button, { className: "sg-page__theme-toggle comp-sorting-game-page__theme-toggle", variant: "outline", onClick: () => setTheme(theme === "dark" ? "light" : "dark") },
          theme === "dark" ? "Light mode" : "Dark mode"),
      ),
    ),
    h("div", { className: "sg-houses" },
      game.houses.map((real, i) => houseQueue[i]?.[0] ?? real).map((color, i) => h("div", {
          key: `${i}-${color ?? "none"}`,
          className: "sg-house",
          "data-rp-id": `house-${i}`,
          "data-rp-type": "sorting-game.house",
          "data-rp-label": color === null ? "Empty house" : `${colorName(color)} house`,
        },
        h("img", {
          ref: (el: HTMLImageElement | null) => { houseEls.current[i] = el; },
          className: "sg-house__img",
          src: color === null ? emptyHouseSprite() : houseSprite(color),
          alt: color === null ? "Empty house" : `${colorName(color)} house`,
          draggable: false,
        }),
        h("span", { className: "sg-house__label" }, color === null ? "Done" : colorName(color)),
      )),
    ),
    h("div", { className: `sg-message${note ? " sg-message--alert" : ""}`, role: "status" }, message),
    h("div", { ref: shelvesRef, className: "sg-shelves", style: { gridTemplateColumns: `repeat(${cols}, auto)` } },
      game.shelves.map((shelf, i) => {
        const cats = visibleCats(shelf);
        const run = runLength(shelf);
        const cls = ["sg-shelf",
          drag && over === i && i !== drag.from ? "sg-shelf--over" : "",
          hint?.from === i ? "sg-shelf--hint-from" : "",
          hint?.to === i ? "sg-shelf--hint-to" : ""].filter(Boolean).join(" ");
        const slots = Array.from({ length: game.cap }, (_, k) => shelf[k] ?? null);
        return h("div", {
            key: i,
            ref: (el: HTMLDivElement | null) => { shelfEls.current[i] = el; },
            className: cls,
            "aria-label": `Shelf ${i + 1}: ${cats.map((ct) => colorName(ct.color)).join(", ") || "empty"}`,
            "data-rp-id": `shelf-${i}`,
            "data-rp-type": "sorting-game.shelf",
            "data-rp-label": `Shelf ${i + 1}`,
          },
          h("div", { className: "sg-shelf__slots" },
            slots.map((it, k) => {
              if (it === null) return h("div", { key: k, className: "sg-shelf__slot" });
              if (it.boxed) {
                return h("div", { key: k, className: "sg-shelf__slot" },
                  h("img", { className: "sg-box", src: boxSprite(), alt: "Box", draggable: false }));
              }
              const movable = k >= shelf.length - run;
              const gone = hidden.has(it.id) || dragging.has(it.id);
              return h("div", { key: k, className: "sg-shelf__slot" },
                h("div", {
                    className: `sg-cat-wrap${movable ? " sg-cat-wrap--movable" : ""}`,
                    style: { animationDelay: `${-((it.id * 377) % 3400)}ms` },
                    onPointerDown: movable ? (e: { clientX: number; clientY: number; pointerId: number; preventDefault: () => void }) => startDrag(e, i, it) : undefined,
                  },
                  h("img", {
                    key: it.id,
                    ref: (el: HTMLImageElement | null) => { if (el) catEls.current.set(it.id, el); else if (catEls.current.get(it.id) && !catEls.current.get(it.id)!.isConnected) catEls.current.delete(it.id); },
                    className: ["sg-cat",
                      landed.has(it.id) ? "sg-cat--landed" : "",
                      revealed.has(it.id) ? "sg-cat--revealed" : "",
                      gone ? "sg-cat--hidden" : ""].filter(Boolean).join(" "),
                    src: catSprite(it.color),
                    alt: `${colorName(it.color)} cat`,
                    draggable: false,
                    "data-color": String(it.color),
                    "data-idle": gone ? "0" : "1",
                    "data-rp-id": `cat-${it.id}`,
                    "data-rp-type": "sorting-game.cat",
                    "data-rp-label": `${colorName(it.color)} cat`,
                  }),
                ));
            }),
          ),
          h("div", { className: "sg-shelf__plank" }),
        );
      }),
    ),
    h("div", { className: "sg-fx", ref: fxRef }),
    overlay,
  );
}

export function mount(container: HTMLElement, ctx: MountCtxLike): MountReturn {
  // Host-managed tabs render their own chrome.
  if (ctx.tabPath === "settings" || ctx.tabPath === "agent" || ctx.tabPath === "automate") {
    return { unmount: () => {} };
  }
  const root: Root = createRoot(container);
  root.render(h(Page, { ctx }));
  return { unmount: () => root.unmount() };
}
