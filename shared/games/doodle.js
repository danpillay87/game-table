// Guess My Doodle (freeform): the drawer draws anything, with no word required (they may type or pick a secret word if they like).
// The other player types any guess; the drawer says "Yes, that's it!" (or a secret word is matched forgivingly) and the pen passes on.
// Robots guess with text. Agents may draw with simple shapes (converted to strokes here).
import { pick, cleanText } from "../util.js";

export const ROUNDS = 10;
export const COLORS = { ink: "#3d3553", coral: "#ff7f6a", sky: "#5aa9e6", mint: "#4fc08d", butter: "#f2c14e", lilac: "#9b7fe0", brown: "#a0714f" };
const COLOR_KEYS = Object.keys(COLORS);
const MAX_STROKES = 300, MAX_POINTS = 240, MAX_SHAPES = 40;

// ---------- shapes -> strokes (coordinates 0-100, x right, y down) ----------
const r1 = (n) => Math.round(Math.max(0, Math.min(100, Number(n) || 0)) * 10) / 10;
function arcPts(cx, cy, rx, ry, a0, a1, steps) {
  const pts = [];
  const n = steps || Math.max(8, Math.round(Math.abs(a1 - a0) / 10));
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    pts.push([r1(cx + rx * Math.cos(a)), r1(cy + ry * Math.sin(a))]);
  }
  return pts;
}
// Returns { strokes } or { error }.
export function shapesToStrokes(shapes) {
  if (!Array.isArray(shapes) || !shapes.length) return { error: 'Send a list of shapes, like [{"shape":"circle","x":50,"y":50,"r":20}].' };
  if (shapes.length > MAX_SHAPES) return { error: `Up to ${MAX_SHAPES} shapes per move.` };
  const out = [];
  for (const s of shapes) {
    const c = COLOR_KEYS.includes(s.color) ? s.color : "ink";
    const t = String(s.shape || s.type || "").toLowerCase();
    let p;
    if (t === "line") p = [[r1(s.x1), r1(s.y1)], [r1(s.x2), r1(s.y2)]];
    else if (t === "circle") p = arcPts(+s.x, +s.y, +s.r, +s.r, 0, 360, 36);
    else if (t === "oval" || t === "ellipse") p = arcPts(+s.x, +s.y, +s.rx, +s.ry, 0, 360, 36);
    else if (t === "arc") p = arcPts(+s.x, +s.y, +s.r, +(s.ry ?? s.r), +(s.start ?? 0), +(s.end ?? 180));
    else if (t === "rect") { const x = +s.x, y = +s.y, w = +s.w, h = +s.h; p = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(([a, b]) => [r1(a), r1(b)]); }
    else if (t === "dot") p = arcPts(+s.x, +s.y, 1.2, 1.2, 0, 360, 8);
    else if (t === "triangle" || t === "polyline" || t === "polygon") {
      if (!Array.isArray(s.points) || s.points.length < 2 || s.points.length > 50) return { error: `${t} needs 2-50 points like [[10,10],[50,50]].` };
      p = s.points.map(([a, b]) => [r1(a), r1(b)]);
      if (t !== "polyline" || s.closed) p.push(p[0]);
    } else return { error: `Unknown shape "${t}". Use line, circle, oval, arc, rect, triangle, polyline or dot.` };
    if (p.some(([a, b]) => !Number.isFinite(a) || !Number.isFinite(b))) return { error: `A ${t} has a missing number.` };
    out.push({ c, p, w: s.thick ? 2 : 1 });
  }
  return { strokes: out };
}

// ---------- the word list: preset, child-friendly, each with a simple recipe ----------
const L = (x1, y1, x2, y2, color) => ({ shape: "line", x1, y1, x2, y2, color });
const C = (x, y, r, color) => ({ shape: "circle", x, y, r, color });
const O = (x, y, rx, ry, color) => ({ shape: "oval", x, y, rx, ry, color });
const A = (x, y, r, start, end, color, ry) => ({ shape: "arc", x, y, r, ry, start, end, color });
const R = (x, y, w, h, color) => ({ shape: "rect", x, y, w, h, color });
const T = (points, color) => ({ shape: "triangle", points, color });
const P = (points, color, closed = false) => ({ shape: "polyline", points, color, closed });
const D = (x, y, color = "ink") => ({ shape: "dot", x, y, color });
const starPts = (cx, cy, ro, ri) => Array.from({ length: 10 }, (_, i) => { const a = ((-90 + i * 36) * Math.PI) / 180, r = i % 2 ? ri : ro; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
const heartPts = () => Array.from({ length: 33 }, (_, i) => { const t = (i / 32) * 2 * Math.PI; return [50 + 2 * 16 * Math.sin(t) ** 3, 48 - 2 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]; });

export const WORDS = [
  { word: "sun", emoji: "☀️", recipe: [C(50, 50, 17, "butter"), ...[0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const r = (a * Math.PI) / 180; return L(50 + 23 * Math.cos(r), 50 + 23 * Math.sin(r), 50 + 33 * Math.cos(r), 50 + 33 * Math.sin(r), "butter"); })] },
  { word: "moon", emoji: "🌙", aka: ["crescent"], recipe: [A(50, 50, 28, 60, 300, "butter"), A(64, 50, 22, 108, 252, "butter"), D(30, 40), D(70, 22, "butter")] },
  { word: "star", emoji: "⭐", recipe: [P(starPts(50, 52, 34, 14), "butter", true)] },
  { word: "house", emoji: "🏠", aka: ["home"], recipe: [R(26, 48, 48, 36, "coral"), T([[20, 48], [50, 20], [80, 48]], "brown"), R(44, 64, 12, 20, "brown"), R(31, 55, 9, 9, "sky"), R(60, 55, 9, 9, "sky")] },
  { word: "tree", emoji: "🌳", recipe: [R(45, 58, 10, 30, "brown"), C(50, 40, 22, "mint"), C(36, 50, 12, "mint"), C(64, 50, 12, "mint")] },
  { word: "flower", emoji: "🌸", aka: ["daisy", "rose"], recipe: [C(50, 34, 6, "butter"), C(50, 22, 7, "coral"), C(61, 31, 7, "coral"), C(57, 44, 7, "coral"), C(43, 44, 7, "coral"), C(39, 31, 7, "coral"), L(50, 41, 50, 88, "mint"), O(60, 66, 8, 4, "mint")] },
  { word: "car", emoji: "🚗", aka: ["auto", "taxi"], recipe: [R(16, 50, 68, 18, "coral"), P([[28, 50], [36, 36], [62, 36], [72, 50]], "coral"), C(32, 70, 7), C(68, 70, 7), R(40, 39, 9, 9, "sky"), R(52, 39, 9, 9, "sky")] },
  { word: "boat", emoji: "⛵", aka: ["ship", "sailboat", "yacht"], recipe: [P([[16, 62], [84, 62], [70, 76], [30, 76]], "sky", true), L(50, 62, 50, 20, "brown"), T([[53, 22], [53, 58], [78, 58]], "coral"), A(50, 86, 34, 200, 340, "sky", 4)] },
  { word: "fish", emoji: "🐟", recipe: [O(44, 50, 26, 15, "sky"), T([[68, 50], [88, 34], [88, 66]], "sky"), D(30, 46), A(34, 50, 8, -40, 40)] },
  { word: "cat", emoji: "🐱", aka: ["kitty", "kitten"], recipe: [C(50, 56, 24), T([[31, 42], [34, 20], [47, 34]]), T([[69, 42], [66, 20], [53, 34]]), D(41, 52), D(59, 52), T([[47, 60], [53, 60], [50, 64]], "coral"), L(20, 58, 38, 62), L(20, 66, 38, 64), L(80, 58, 62, 62), L(80, 66, 62, 64)] },
  { word: "apple", emoji: "🍎", recipe: [C(50, 58, 24, "coral"), L(50, 34, 54, 20, "brown"), O(62, 26, 8, 4, "mint")] },
  { word: "balloon", emoji: "🎈", recipe: [O(50, 38, 18, 22, "coral"), T([[47, 62], [53, 62], [50, 58]], "coral"), P([[50, 62], [45, 72], [55, 82], [50, 94]])] },
  { word: "cake", emoji: "🎂", aka: ["birthday cake"], recipe: [R(24, 50, 52, 32, "lilac"), P([[24, 58], [32, 64], [40, 58], [48, 64], [56, 58], [64, 64], [72, 58], [76, 61]], "coral"), R(47, 34, 6, 16, "butter"), O(50, 29, 3, 5, "coral")] },
  { word: "cup", emoji: "☕", aka: ["mug", "teacup", "coffee", "tea"], recipe: [P([[30, 38], [34, 78], [62, 78], [66, 38]], "sky", true), A(66, 56, 10, -90, 90, "sky"), P([[40, 30], [44, 24], [40, 18]], "ink"), P([[52, 30], [56, 24], [52, 18]], "ink")] },
  { word: "hat", emoji: "🎩", aka: ["top hat"], recipe: [R(36, 26, 28, 42), L(20, 68, 80, 68), R(36, 56, 28, 6, "coral")] },
  { word: "heart", emoji: "❤️", aka: ["love"], recipe: [P(heartPts(), "coral", true)] },
  { word: "cloud", emoji: "☁️", recipe: [C(36, 54, 14, "sky"), C(54, 46, 19, "sky"), C(70, 56, 13, "sky"), L(26, 66, 80, 66, "sky")] },
  { word: "snowman", emoji: "⛄", aka: ["snow man"], recipe: [C(50, 70, 20, "sky"), C(50, 38, 14, "sky"), D(45, 35), D(55, 35), T([[50, 40], [50, 44], [62, 42]], "coral"), D(50, 64), D(50, 74), R(40, 16, 20, 8)] },
  { word: "rainbow", emoji: "🌈", recipe: [A(50, 76, 38, 180, 360, "coral"), A(50, 76, 32, 180, 360, "butter"), A(50, 76, 26, 180, 360, "mint"), A(50, 76, 20, 180, 360, "sky"), A(50, 76, 14, 180, 360, "lilac")] },
  { word: "ice cream", emoji: "🍦", aka: ["icecream", "ice cream cone", "cone", "ice lolly"], recipe: [T([[34, 50], [66, 50], [50, 90]], "butter"), L(40, 60, 58, 72, "brown"), L(60, 60, 44, 76, "brown"), C(50, 40, 16, "lilac"), D(50, 22, "coral")] },
  { word: "kite", emoji: "🪁", recipe: [P([[50, 12], [72, 38], [50, 68], [28, 38]], "coral", true), L(50, 12, 50, 68, "coral"), L(28, 38, 72, 38, "coral"), P([[50, 68], [44, 76], [56, 84], [48, 94]])] },
  { word: "rocket", emoji: "🚀", aka: ["spaceship", "space ship"], recipe: [P([[40, 72], [40, 34], [50, 14], [60, 34], [60, 72]], "lilac", true), T([[40, 56], [28, 74], [40, 72]], "coral"), T([[60, 56], [72, 74], [60, 72]], "coral"), C(50, 42, 6, "sky"), T([[44, 72], [56, 72], [50, 88]], "butter")] },
  { word: "umbrella", emoji: "☂️", aka: ["brolly"], recipe: [A(50, 46, 32, 180, 360, "coral"), L(18, 46, 82, 46, "coral"), L(50, 46, 50, 80), A(45, 80, 5, 0, 180)] },
  { word: "lollipop", emoji: "🍭", aka: ["lolly", "candy", "sweet"], recipe: [C(50, 36, 18, "coral"), C(50, 36, 11, "butter"), C(50, 36, 4, "lilac"), L(50, 54, 50, 92)] },
  { word: "glasses", emoji: "👓", aka: ["spectacles", "specs"], recipe: [C(33, 50, 13), C(67, 50, 13), A(50, 50, 4, 180, 360), L(20, 48, 10, 42), L(80, 48, 90, 42)] },
  { word: "mountain", emoji: "🏔️", aka: ["mountains", "hill", "hills"], recipe: [T([[10, 82], [38, 30], [66, 82]], "brown"), T([[40, 82], [66, 40], [92, 82]], "brown"), P([[30, 45], [38, 30], [46, 45], [40, 42], [36, 46]], "sky", true)] },
  { word: "egg", emoji: "🥚", recipe: [O(50, 52, 19, 25, "butter")] },
  { word: "ghost", emoji: "👻", recipe: [P([...[[26, 82]], ...[[26, 44]], ...Array.from({ length: 13 }, (_, i) => { const a = ((180 + i * 15) * Math.PI) / 180; return [50 + 24 * Math.cos(a), 44 + 24 * Math.sin(a)]; }), [74, 82], [66, 74], [58, 82], [50, 74], [42, 82], [34, 74], [26, 82]], "lilac"), O(42, 44, 3, 5), O(58, 44, 3, 5)] },
  { word: "robot", emoji: "🤖", recipe: [R(32, 22, 36, 30, "sky"), R(28, 56, 44, 30, "sky"), C(42, 36, 4), C(58, 36, 4), L(42, 46, 58, 46), L(50, 22, 50, 12), D(50, 10, "coral"), L(28, 62, 18, 74), L(72, 62, 82, 74)] },
  { word: "crown", emoji: "👑", aka: ["king", "queen"], recipe: [P([[22, 66], [22, 34], [36, 50], [50, 24], [64, 50], [78, 34], [78, 66]], "butter", true), D(50, 58, "coral"), D(36, 60, "sky"), D(64, 60, "sky")] },
  { word: "clock", emoji: "🕰️", aka: ["watch"], recipe: [C(50, 50, 32), L(50, 50, 50, 28), L(50, 50, 64, 58), D(50, 22), D(78, 50), D(50, 78), D(22, 50)] },
  { word: "snail", emoji: "🐌", recipe: [C(46, 52, 18, "coral"), C(46, 52, 10, "coral"), C(46, 52, 3, "coral"), P([[20, 72], [80, 72], [82, 62], [72, 62]], "mint"), L(76, 62, 72, 48, "mint"), L(80, 62, 84, 48, "mint")] },
  { word: "spider", emoji: "🕷️", recipe: [C(50, 52, 12), C(50, 34, 7), ...[-1, 1].flatMap((s) => [P([[50 + s * 10, 46], [50 + s * 26, 34], [50 + s * 32, 44]]), P([[50 + s * 11, 50], [50 + s * 30, 46], [50 + s * 36, 56]]), P([[50 + s * 11, 56], [50 + s * 28, 60], [50 + s * 32, 72]]), P([[50 + s * 9, 60], [50 + s * 22, 72], [50 + s * 24, 84]])]), L(50, 22, 50, 6)] },
  { word: "key", emoji: "🔑", recipe: [C(28, 50, 12, "butter"), L(40, 50, 84, 50, "butter"), L(72, 50, 72, 60, "butter"), L(80, 50, 80, 62, "butter")] },
  { word: "butterfly", emoji: "🦋", recipe: [O(34, 38, 14, 12, "lilac"), O(66, 38, 14, 12, "lilac"), O(36, 62, 11, 10, "coral"), O(64, 62, 11, 10, "coral"), L(50, 30, 50, 72), L(50, 30, 44, 18), L(50, 30, 56, 18)] },
  { word: "banana", emoji: "🍌", recipe: [A(56, 30, 38, 100, 200, "butter"), A(56, 26, 28, 96, 196, "butter"), L(27, 39, 30, 38, "butter"), L(48, 66, 52, 58, "brown")] },
  { word: "pizza", emoji: "🍕", recipe: [T([[24, 26], [76, 26], [50, 86]], "butter"), A(50, 26, 26, 180, 360, "brown", 6), C(42, 38, 5, "coral"), C(58, 40, 5, "coral"), C(50, 58, 5, "coral")] },
  { word: "bird", emoji: "🐦", recipe: [O(46, 56, 22, 14, "sky"), C(66, 40, 10, "sky"), T([[75, 38], [86, 42], [75, 45]], "butter"), D(68, 38), L(40, 70, 38, 84, "coral"), L(52, 70, 54, 84, "coral"), P([[24, 52], [12, 44], [16, 60]], "sky")] },
  { word: "bee", emoji: "🐝", aka: ["bumblebee", "bumble bee"], recipe: [O(50, 58, 22, 15, "butter"), L(42, 44, 42, 72), L(52, 43, 52, 73), L(62, 46, 62, 70), O(42, 36, 9, 12, "sky"), O(58, 36, 9, 12, "sky"), D(30, 54), T([[72, 58], [82, 56], [72, 62]])] },
  { word: "book", emoji: "📖", recipe: [P([[50, 28], [20, 22], [20, 74], [50, 80], [80, 74], [80, 22], [50, 28], [50, 80]], "coral"), L(28, 36, 44, 39), L(28, 46, 44, 49), L(56, 39, 72, 36), L(56, 49, 72, 46)] },
];
const WORD_BY = new Map(WORDS.map((w) => [w.word, w]));

// ---------- forgiving matching (used only when the drawer set a secret word) ----------
const PREFIXES = ["is it", "is this", "this is", "it is", "it s", "its", "i think it is", "i think it s", "i think", "maybe", "perhaps", "could it be", "is that", "that s", "a", "an", "the", "some", "my guess is", "um"];
export function normalizeGuess(text) {
  let t = String(text || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6; i++) {
    const hit = PREFIXES.find((p) => t.startsWith(p + " "));
    if (!hit) break;
    t = t.slice(hit.length).trim();
  }
  return t;
}
// Within one small slip: a missing or extra letter, two letters swapped, or (longer words only) one wrong letter.
function oneSlip(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  if (a.length === b.length) {
    let diff = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return a.length >= 7;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (l.length - s.length !== 1) return false;
  for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  return false;
}
const singulars = (c) => [c, c.endsWith("ies") ? c.slice(0, -3) + "y" : null, c.endsWith("es") ? c.slice(0, -2) : null, c.endsWith("s") ? c.slice(0, -1) : null].filter(Boolean);
// Does the guess match the secret word? Ignores case, spaces, "is it a...", plurals and one small typo.
export function matchesWord(text, word, aka = []) {
  const g = normalizeGuess(text).replace(/ /g, "");
  if (!g || !word) return false;
  const forms = [word, ...aka].map((f) => normalizeGuess(f).replace(/ /g, "")).filter(Boolean);
  return forms.some((f) => singulars(f).some((fs) => singulars(g).some((gs) => oneSlip(gs, fs))));
}
export function guessMatches(text, word) {
  return matchesWord(text, word, WORD_BY.get(word)?.aka || []);
}

function shuffle(a, rng = Math.random) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// A few ideas for the drawer who wants a secret word. Totally optional.
function newRound(gs, rng) {
  const used = new Set(gs.history.map((h) => h.word));
  const pool = shuffle(WORDS.map((w) => w.word).filter((w) => !used.has(w)), rng);
  gs.options = pool.slice(0, 3);
  gs.word = null;
  gs.strokes = [];
  gs.guesses = [];
  gs.done = false;
  gs.fresh = false;
  gs.doneFresh = false;
  gs.unreviewed = false;
  gs.guessMark = 0;
  gs.phase = "draw";
}

function finishGame(gs, how = "all rounds played") {
  gs.phase = "finished";
  gs.turn = null;
  gs.winner = gs.scores[0] === gs.scores[1] ? null : gs.scores[0] > gs.scores[1] ? 0 : 1;
  gs.result = how;
}

// End the current round. `answer` is the guess that was accepted, if any.
function endRound(gs, how, answer) {
  const guesser = 1 - gs.drawer;
  const right = how === "guessed";
  if (right) { gs.scores[guesser] += 2; gs.scores[gs.drawer] += 1; }
  gs.history.push({ round: gs.roundNo, drawer: gs.drawer, word: gs.word, answer: answer ?? null, guessed: right, how, guesses: gs.guesses.map((g) => g.text) });
  gs.lastRound = { round: gs.roundNo, drawer: gs.drawer, word: gs.word, answer: answer ?? null, emoji: gs.word ? WORD_BY.get(gs.word)?.emoji : null, guessed: right, how, strokes: gs.strokes };
  gs.turn = null;
  if (gs.roundNo >= ROUNDS) finishGame(gs);
  else gs.phase = "roundover";
}

const NEXT_RE = /^(next|pass( the pen)?|again|keep( the pen)?|draw again)$/i;

export const doodle = {
  id: "doodle",
  title: "Guess My Doodle",
  blurb: "Draw anything you like while your friend guesses.",
  seats: 2,
  rules: [
    `Freeform: the drawer draws ANYTHING, with no word needed, while the other player guesses anything they like. Up to ${ROUNDS} rounds, and the child draws first.`,
    "Robots (Reachy, Coglet) can't draw: they are guessers. Keep the pen with the child when a robot plays (the child taps 'Draw again'). Agents that can describe shapes may draw, see below.",
    "GUESS (the robot move): make_move({\"guess\":\"a sleepy dragon\"}) or just say it as plain text: make_move(\"a sleepy dragon\"). Any words, up to 40 characters, as many guesses as you like. Rude words are blocked. You can guess as soon as there is something on the canvas (state.board.strokes, or call get_drawing for a small PNG).",
    "Everyone's guesses show live in state.board.guesses (by: \"you\" or \"opponent\"). The drawer says 'Yes, that's it!' to end the round: make_move({\"accept\":true}) accepts the latest guess (or {\"accept\":3} for guess number 3). The guesser scores 2, the drawer 1.",
    "OPTIONAL secret word: the drawer may set one before any guess: make_move({\"word\":\"cat\"}) to type one, {\"random\":true} to pick one, {\"nosecret\":true} to remove it. With a secret word the guess is checked for you, forgivingly: ignores case and spaces, 'Is it a cat?', plurals and one small typo all count. The guesser then sees state.board.word_length.",
    "Drawers: make_move({\"shapes\":[{\"shape\":\"circle\",\"x\":50,\"y\":50,\"r\":20,\"color\":\"butter\"}], \"done\": true}) on a 100x100 canvas (x right, y down). Shapes: line(x1,y1,x2,y2), circle(x,y,r), oval(x,y,rx,ry), arc(x,y,r,start,end in degrees, clockwise from 3 o'clock), rect(x,y,w,h), triangle(points), polyline(points, closed?), dot(x,y). Colors: " + COLOR_KEYS.join(", ") + ". Send several moves, then done:true. make_move({\"undo\":true}) and {\"clear\":true} also work. The drawer can also give up the round with make_move(\"reveal\").",
    "PASS THE PEN: when a round ends (phase \"roundover\"), either player makes make_move({\"next\":\"pass\"}) to swap who draws, or {\"next\":\"again\"} to draw again. make_move({\"end\":true}) finishes the game (higher score wins).",
    "Old moves still work: {\"choose\":\"cat\"} sets a secret word like {\"word\":\"cat\"}.",
  ],

  create(rng = Math.random) {
    const gs = { phase: "waiting", roundNo: 1, drawer: 0, turn: null, scores: [0, 0], history: [], winner: null, last: null, moves: 0 };
    newRound(gs, rng);
    gs.phase = "waiting";
    return gs;
  },

  start(gs, ctx) {
    if (gs.phase !== "waiting") return;
    gs.drawer = ctx.firstSeat ?? 0;
    gs.turn = gs.drawer;
    gs.phase = "draw";
  },

  // ctx.kinds: ["human","agent"]
  applyMove(gs, seat, move, ctx) {
    if (gs.phase === "choose") gs.phase = "draw"; // a room from before the freeform update
    if (gs.phase === "finished") return { error: "The game is over." };
    if (gs.phase === "waiting") return { error: "Waiting for a second player to sit down." };
    let m = move;
    if (typeof move === "string") {
      const t = move.trim();
      m = /^(reveal|give up|skip)$/i.test(t) ? { reveal: true }
        : /^done$/i.test(t) ? { done: true }
        : /^(end|finish|finish game)$/i.test(t) ? { end: true }
        : /^(pass( the pen)?|next)$/i.test(t) ? { next: "pass" }
        : /^(again|keep( the pen)?|draw again)$/i.test(t) ? { next: "again" }
        : /^(yes|that'?s it!?|correct)$/i.test(t) && seat === gs.drawer ? { accept: true }
        : { guess: move };
    } else m = move || {};
    const drawer = seat === gs.drawer;
    gs.moves++;
    const rng = ctx?.rng || Math.random;

    if (m.end) {
      if (gs.phase !== "draw" && gs.phase !== "roundover") return { error: "Nothing to finish yet." };
      finishGame(gs, "finished early");
      gs.last = { seat, type: "end" };
      return { ok: true, event: { kind: "end", text: "finished the game" } };
    }

    if (m.next !== undefined) {
      if (gs.phase !== "roundover") return { error: "Next round starts when this one is over." };
      const pass = !/^(again|keep|same|stay)/i.test(String(m.next));
      if (pass) gs.drawer = 1 - gs.drawer;
      gs.roundNo++;
      gs.turn = gs.drawer;
      newRound(gs, rng);
      gs.last = { seat, type: "next", passed: pass };
      return { ok: true, event: { kind: "next", passed: pass, text: pass ? "passed the pen" : "is drawing again" } };
    }

    if (m.word !== undefined || m.choose !== undefined || m.random || m.nosecret) {
      if (!drawer || gs.phase !== "draw") return { error: "Only the drawer can set a secret word, while drawing." };
      if (gs.guesses.length) return { error: "The guesses have started, so the secret word can't change now." };
      if (m.nosecret) { gs.word = null; gs.last = { seat, type: "choose" }; return { ok: true, event: { kind: "choose", text: "doesn't need a secret word" }, quiet: true }; }
      let w;
      if (m.random) w = shuffle(WORDS.map((x) => x.word).filter((x) => x !== gs.word), rng)[0];
      else {
        w = cleanText(String(m.word ?? m.choose), 24).toLowerCase().replace(/[^\p{L} '\-]/gu, "").replace(/\s+/g, " ").trim();
        if (w.length < 2) return { error: "Type a secret word (letters only), like \"cat\", or send {\"random\":true}." };
      }
      gs.word = w;
      gs.last = { seat, type: "choose" };
      return { ok: true, event: { kind: "choose", text: "picked a secret word" }, quiet: true };
    }

    if (m.reveal) {
      if (!drawer || gs.phase !== "draw") return { error: "Only the drawer can end the round, during the drawing." };
      endRound(gs, "revealed", null);
      gs.last = { seat, type: "reveal", word: gs.lastRound.word };
      return { ok: true, event: { kind: "reveal", word: gs.lastRound.word, text: gs.lastRound.word ? `showed the answer: ${gs.lastRound.word}` : "ended the round" } };
    }

    if (m.accept !== undefined) {
      if (!drawer || gs.phase !== "draw") return { error: "Only the drawer can say 'Yes, that's it!'." };
      if (!gs.guesses.length) return { error: "No guesses yet." };
      const g = m.accept === true || m.accept === "latest" ? gs.guesses[gs.guesses.length - 1] : gs.guesses.find((x, i) => (x.n ?? i + 1) === Number(m.accept));
      if (!g) return { error: `No guess number ${m.accept}. See state.board.guesses.` };
      g.right = true;
      endRound(gs, "guessed", g.text);
      gs.last = { seat, type: "accept", text: g.text };
      return { ok: true, event: { kind: "accept", guess: g.text, right: true, text: `said yes, it's "${g.text}"!` } };
    }

    if (m.stroke || m.shapes || m.undo || m.clear || m.done) {
      if (!drawer) return { error: "Only the drawer draws this round." };
      if (gs.phase !== "draw") return { error: "Not drawing right now." };
      let added = 0;
      if (m.clear) gs.strokes = [];
      if (m.undo) gs.strokes.pop();
      if (m.stroke) {
        const s = m.stroke;
        const p = Array.isArray(s.p) ? s.p.slice(0, MAX_POINTS).map(([x, y]) => [r1(x), r1(y)]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)) : [];
        if (!p.length) return { error: "Empty stroke." };
        gs.strokes.push({ c: COLOR_KEYS.includes(s.c) ? s.c : "ink", p, w: s.w === 2 ? 2 : 1 });
        added++;
      }
      if (m.shapes) {
        const r = shapesToStrokes(m.shapes);
        if (r.error) return { error: r.error };
        gs.strokes.push(...r.strokes);
        added += r.strokes.length;
      }
      if (gs.strokes.length > MAX_STROKES) gs.strokes = gs.strokes.slice(-MAX_STROKES);
      if (m.done) { gs.done = true; gs.doneFresh = true; }
      gs.fresh = true;
      gs.unreviewed = false;
      gs.last = { seat, type: "draw", added };
      return { ok: true, event: { kind: "draw", added, done: !!m.done, text: m.done ? "finished drawing" : `drew ${added} line${added === 1 ? "" : "s"}` }, quiet: !m.done };
    }

    if (m.guess !== undefined) {
      if (drawer) return { error: "You're drawing this round, so you can't guess!" };
      if (gs.phase !== "draw") return { error: "Nothing to guess right now." };
      if (!gs.strokes.length) return { error: "Wait until there's something on the canvas." };
      if (gs.guesses.length >= 40) return { error: "That's a lot of guesses! Ask the drawer to take a look." };
      const raw = String(m.guess).trim();
      let text = cleanText(raw, 40).replace(/[^\p{L}\p{N} '\-]/gu, "").replace(/\s+/g, " ").trim();
      if (!text) return { error: raw ? "Try different words for that guess, please." : "Guess anything, like \"a sleepy dragon\"." };
      const right = gs.word ? guessMatches(text, gs.word) : false;
      gs.guesses.push({ n: gs.guesses.length + 1, seat, text, right });
      gs.fresh = false;
      gs.doneFresh = false;
      gs.guessMark = gs.strokes.length;
      gs.unreviewed = !gs.word;
      gs.last = { seat, type: "guess", text, right };
      const word = gs.word;
      if (right) endRound(gs, "guessed", text);
      return { ok: true, event: { kind: "guess", guess: text, right, word: right ? word : undefined, text: right ? `guessed it: ${word}!` : `guessed "${text}"` } };
    }
    return { error: 'Moves: {"guess":"..."}, {"accept":true}, {"shapes":[...],"done":true}, {"word":"cat"}, {"next":"pass"}, {"end":true} or "reveal".' };
  },

  resign(gs, seat) {
    gs.phase = "finished";
    gs.winner = 1 - seat;
    gs.turn = null;
    gs.resigned = seat;
    gs.result = "resignation";
  },

  isOver: (gs) => gs.phase === "finished",
  needsAction(gs, seat) {
    if (gs.phase === "choose") return seat === gs.drawer;
    if (gs.phase === "draw") return seat === gs.drawer ? (!gs.done || !!gs.unreviewed) : gs.strokes.length > 0 && !!gs.fresh;
    return false;
  },

  turnPrompt(gs, seat, actionable) {
    if (gs.phase === "roundover") return 'Round over: either player can pass the pen with make_move({"next":"pass"}) or draw again with {"next":"again"}.';
    if (!actionable) return null;
    if (seat === gs.drawer) return gs.unreviewed ? "Your turn: is the latest guess right? Say yes with make_move({\"accept\":true})." : "Your turn to draw.";
    return 'Your turn to guess anything: make_move({"guess":"..."}).';
  },

  view(gs, seat, ctx) {
    if (gs.phase === "choose") gs.phase = "draw";
    const names = ctx.names;
    const me = seat === 0 || seat === 1 ? seat : null;
    const drawing = me !== null && me === gs.drawer;
    const guessing = me !== null && me !== gs.drawer;
    const drawerName = me === gs.drawer ? "You" : names[gs.drawer] || "They";
    const parts = [];
    const lr = gs.lastRound;
    if (gs.phase === "waiting") parts.push("Guess My Doodle: waiting for both players.");
    else if (gs.phase === "finished") {
      parts.push(`Final score: ${names[0]} ${gs.scores[0]}, ${names[1]} ${gs.scores[1]}.`);
      parts.push(gs.winner === null ? "It's a draw!" : gs.winner === me ? "You won!" : `${names[gs.winner]} won.`);
    } else if (gs.phase === "roundover") {
      parts.push(lr?.guessed ? `Round ${gs.roundNo} is over: "${lr.answer}" was right${lr.word ? ` (the word was ${lr.word})` : ""}.` : `Round ${gs.roundNo} is over${lr?.word ? `: the word was ${lr.word}` : ""}.`);
      parts.push('Pass the pen (make_move({"next":"pass"})) or draw again ({"next":"again"}).');
    } else {
      parts.push(`Round ${gs.roundNo} of ${ROUNDS}. ${drawerName === "You" ? "You are" : drawerName + " is"} drawing.`);
      if (drawing) {
        parts.push(gs.word ? `Your secret word is "${gs.word}".` : "No secret word: draw anything you like.");
        parts.push(gs.guesses.length ? `Guesses so far: ${gs.guesses.map((g) => `${g.n ?? ""}. ${g.text}`).join("; ")}. Say yes to the right one with {"accept":n}.` : "Draw, then send done:true.");
      }
      if (guessing) {
        parts.push(gs.strokes.length ? `There are ${gs.strokes.length} lines on the canvas. Look with get_drawing and guess anything: make_move({"guess":"..."}).${gs.word ? ` It's a secret word with ${gs.word.replace(/ /g, "").length} letters.` : ""}` : "Nothing drawn yet.");
        const wrong = gs.guesses.filter((g) => !g.right).map((g) => g.text);
        if (wrong.length) parts.push(`Guesses so far: ${wrong.join(", ")}.`);
      }
    }
    if (me !== null && gs.phase !== "waiting" && gs.phase !== "finished") parts.push(`Score: you ${gs.scores[me]}, ${names[1 - me] || "them"} ${gs.scores[1 - me]}.`);
    const wordInfo = gs.word ? WORD_BY.get(gs.word) : null;
    const showWord = drawing || gs.phase === "finished" || gs.phase === "roundover";
    const legal = [];
    if (gs.phase === "draw" && drawing) { legal.push('{"shapes":[...]}', '{"done":true}'); if (gs.guesses.length) legal.push('{"accept":true}'); if (!gs.guesses.length) legal.push('{"word":"<secret>"}', '{"random":true}'); legal.push('"reveal"'); }
    else if (gs.phase === "draw" && guessing && gs.strokes.length) legal.push('{"guess":"<anything>"}');
    else if (gs.phase === "roundover" && me !== null) legal.push('{"next":"pass"}', '{"next":"again"}', '{"end":true}');
    return {
      phase: gs.phase,
      legal_moves: legal,
      summary: parts.join(" "),
      board: {
        round: gs.roundNo, rounds: ROUNDS,
        drawer_seat: gs.drawer,
        you_are: me === null ? null : drawing ? "drawer" : "guesser",
        has_word: !!gs.word,
        // Suggestions only: the drawer may use one, or none.
        options: drawing && gs.phase === "draw" && !gs.word && !gs.guesses.length ? gs.options.map((w) => ({ word: w, emoji: WORD_BY.get(w).emoji })) : null,
        word: showWord ? gs.word : null,
        word_emoji: showWord && wordInfo ? wordInfo.emoji : null,
        word_length: guessing && gs.word && gs.phase === "draw" ? gs.word.replace(/ /g, "").length : null,
        choices: null,
        tries_left: null,
        done_drawing: !!gs.done,
        strokes: gs.strokes, // [{ c: color, p: [[x,y],...], w }] on a 0-100 canvas
        colors: COLORS,
        guesses: gs.guesses.map((g, i) => ({ n: g.n ?? i + 1, by: g.seat === me ? "you" : "opponent", text: g.text, right: g.right })),
        scores: gs.scores,
        last_round: lr ? { ...lr, strokes: undefined } : null,
        history: gs.history.map((h) => ({ round: h.round, drawer: h.drawer, word: h.word, answer: h.answer, guessed: h.guessed })),
        shape_help: "line(x1,y1,x2,y2) circle(x,y,r) oval(x,y,rx,ry) arc(x,y,r,start,end) rect(x,y,w,h) triangle(points) polyline(points,closed) dot(x,y); colors " + COLOR_KEYS.join("/"),
        result: gs.result ?? null,
      },
    };
  },

  // Pebble draws from a word's recipe, and guesses kindly. With a secret word: one miss, then usually right.
  // With no word: silly-but-sweet guesses from the word list, and the child says yes.
  botMove(gs, seat, rng = Math.random) {
    if (seat === gs.drawer) {
      if (!gs.word) return { word: pick(gs.options, rng) };
      if (gs.unreviewed) return { done: true };
      return { shapes: WORD_BY.get(gs.word)?.recipe || WORDS[0].recipe, done: true };
    }
    const mine = gs.guesses.filter((g) => g.seat === seat);
    if (gs.word && WORD_BY.has(gs.word)) {
      if (mine.length === 0 && rng() < 0.6) {
        const pool = WORDS.map((w) => w.word).filter((w) => w !== gs.word);
        return { guess: pick(pool, rng) };
      }
      return { guess: gs.word };
    }
    const pool = WORDS.map((w) => w.word).filter((w) => !gs.guesses.some((g) => g.text === w));
    return { guess: pick(pool.length ? pool : WORDS.map((w) => w.word), rng) };
  },

  // Pebble waits for the child to finish (or draw a fair bit more) before each guess.
  botReady(gs, seat) {
    if (gs.phase !== "draw") return false;
    if (seat === gs.drawer) return true;
    if (!gs.strokes.length || !gs.fresh) return false;
    if (gs.guesses.filter((g) => g.seat === seat).length >= 8) return false;
    return !!gs.doneFresh || gs.strokes.length - (gs.guessMark || 0) >= 6;
  },

  botLine(event, bySelf, rng = Math.random) {
    if (!event) return null;
    if (event.kind === "guess") {
      if (bySelf) return event.right ? pick(["Yay, I got it!", "Is it... yes! I knew it!"], rng) : pick([`Is it a ${event.guess}?`, `Hmm... a ${event.guess}?`], rng);
      return event.right ? pick(["You got it! Brilliant!", "Yes! Well done!"], rng) : pick(["Not quite! Look again.", "Ooh, close! Try again."], rng);
    }
    if (event.kind === "accept" && !bySelf) return "Yay, I got it!";
    if (event.kind === "draw" && event.done && bySelf) return "Ta-da! What do you think it is?";
    if (event.kind === "draw" && event.done && !bySelf) return "Ooh, let me look at your drawing...";
    if (event.kind === "reveal") return bySelf ? "Here's the answer!" : "Oh, so that's what it was!";
    return null;
  },
};

export { WORD_BY };
