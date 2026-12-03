import { battleships } from "./battleships.js";

// Registry of games. Each game module exposes the same interface:
// create, applyMove, resign, needsAction, isOver, view, and optionally botMove / botLine.
export const GAMES = { battleships };

export const CATALOGUE = [
  { id: "battleships", title: "Battleships", status: "live", blurb: battleships.blurb },
  { id: "chess", title: "Chess", status: "coming_soon", blurb: "The classic game of kings, queens and clever pawns." },
  { id: "word-tiles", title: "Word Tiles", status: "coming_soon", blurb: "Build words from letter tiles on a shared board." },
];
