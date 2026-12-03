import { battleships } from "./battleships.js";
import { chess } from "./chess.js";

// Registry of games. Each game module exposes the same interface:
// create, applyMove, resign, needsAction, isOver, view, and optionally botMove / botLine.
export const GAMES = { battleships, chess };

export const CATALOGUE = [
  { id: "battleships", title: "Battleships", status: "live", blurb: battleships.blurb },
  { id: "chess", title: "Chess", status: "live", blurb: chess.blurb },
  { id: "word-tiles", title: "Word Tiles", status: "coming_soon", blurb: "Build words from letter tiles on a shared board." },
];
