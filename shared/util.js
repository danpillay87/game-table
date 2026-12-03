// Shared helpers used by the Worker (authoritative) and the web UI.

export const ROOM_ANIMALS = [
  "OTTER", "PANDA", "KOALA", "TIGER", "ZEBRA", "LLAMA", "GECKO", "PUFFIN", "MOOSE", "BISON",
  "CAMEL", "EAGLE", "HERON", "LEMUR", "NEWT", "ORCA", "QUAIL", "RAVEN", "SEAL", "SLOTH",
  "SQUID", "STORK", "TAPIR", "TOAD", "WHALE", "WOMBAT", "YAK", "CRAB", "DUCK", "FOX",
  "FROG", "GOAT", "HARE", "KIWI", "LION", "LYNX", "OWL", "PONY", "ROBIN", "SWAN",
  "WOLF", "BEAR", "BEE", "CAT", "DOG", "EMU", "HEN", "MOLE", "DEER", "MOTH",
];

// Room codes. New rooms get THREE parts, LYNX-OTTER-46 (two different animals + two digits,
// about 17.7 bits, 220,500 codes) so strangers can't guess them; the old two-part form
// LYNX-46 (about 12 bits) is still accepted so rooms created before this change keep working.
export function makeRoomCode(rng = Math.random, style = "long") {
  const a = ROOM_ANIMALS[Math.floor(rng() * ROOM_ANIMALS.length)];
  const n = 10 + Math.floor(rng() * 90);
  if (style === "short") return `${a}-${n}`;
  let b = a;
  while (b === a) b = ROOM_ANIMALS[Math.floor(rng() * ROOM_ANIMALS.length)];
  return `${a}-${b}-${n}`;
}

// Accepts "otter 37", "Otter-37", "OTTER37" -> "OTTER-37" and
// "lynx otter 46", "LYNX-OTTER-46", "lynxotter46" -> "LYNX-OTTER-46". Returns null if not a code.
export function normalizeRoomCode(input) {
  if (typeof input !== "string") return null;
  const m = input.toUpperCase().replace(/[^A-Z0-9]/g, "").match(/^([A-Z]{2,16})(\d{2})$/);
  if (!m) return null;
  const [, letters, digits] = m;
  if (ROOM_ANIMALS.includes(letters)) return `${letters}-${digits}`;
  for (const a of ROOM_ANIMALS) {
    if (!letters.startsWith(a)) continue;
    const b = letters.slice(a.length);
    if (b !== a && ROOM_ANIMALS.includes(b)) return `${a}-${b}-${digits}`;
  }
  return null;
}

// Preset identities for humans. Children never type a name, so no personal data.
export const HUMAN_PLAYERS = [
  { name: "Otter", icon: "🦦", color: "#7cc6c0" },
  { name: "Panda", icon: "🐼", color: "#b7a6e8" },
  { name: "Fox", icon: "🦊", color: "#f4a27a" },
  { name: "Owl", icon: "🦉", color: "#e8c27a" },
  { name: "Koala", icon: "🐨", color: "#9fb7d8" },
  { name: "Tiger", icon: "🐯", color: "#f2b866" },
  { name: "Frog", icon: "🐸", color: "#9ed39a" },
  { name: "Penguin", icon: "🐧", color: "#8fb2e8" },
];

export const AGENT_COLORS = ["#8ec5ff", "#ffb4a2", "#b8e0a8", "#d7b8f3", "#ffd98e", "#9be3dd"];

export const SAY_MAX = 140;
export const NAME_MAX = 20;

// A deliberately small blocklist. Text only ever comes from agents, and the
// say tool is short, so this is a seatbelt rather than the main safety layer.
// Stems match at the start of a word; exact words match whole words only.
const BLOCK_STEMS = [
  "fuck", "shit", "bitch", "cunt", "pussy", "bastard", "slut", "whore", "wank", "twat",
  "nigg", "fag", "retard", "rape", "porn", "nude", "naked", "suicide", "bollock", "asshole",
  "spastic", "boob", "penis", "vagina", "fck", "fuk", "phuck", "btch", "sht",
];
const BLOCK_WORDS = ["dick", "cock", "sex", "sexy", "kys", "piss", "arse", "crap", "damn", "tits", "kill yourself"];
const BLOCK_RE = new RegExp(
  "\\b(?:" + BLOCK_STEMS.join("|") + ")|\\b(?:" + BLOCK_WORDS.join("|") + ")\\b",
  "i",
);

export function isBlocked(text) {
  const base = String(text).toLowerCase()
    .replace(/[0@]/g, "o").replace(/[1!|]/g, "i").replace(/3/g, "e").replace(/[4]/g, "a").replace(/[5$]/g, "s");
  const letters = base.replace(/[^a-z ]/g, "");
  const squashed = letters.replace(/([a-z])\1+/g, "$1");
  return BLOCK_RE.test(letters) || BLOCK_RE.test(squashed);
}

export function cleanText(raw, max = SAY_MAX) {
  if (typeof raw !== "string") return "";
  let t = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    // brackets, angle brackets, braces and backticks are how text pretends to be a command or markup: drop them
    .replace(/[\[\]<>`{}]/g, " ")
    // no links, emails, handles or phone numbers on a child's screen
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/\b\S+\.(?:com|net|org|io|co|uk|gg|ly|me|app|dev|xyz|tv)\b\S*/gi, "")
    .replace(/\S+@\S+/g, "")
    .replace(/(?:\+?\d[\s-]?){7,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (isBlocked(t)) return "";
  if (t.length > max) t = t.slice(0, max - 1).trimEnd() + "…";
  return t;
}

export function cleanName(raw, fallback = "Robot") {
  const t = cleanText(raw, 40).replace(/[^\p{L}\p{N} '\-]/gu, "").trim().slice(0, NAME_MAX).trim();
  return t || fallback;
}

export function makeToken() {
  const a = new Uint8Array(18);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function pick(arr, rng = Math.random) {
  return arr[Math.floor(rng() * arr.length)];
}
