// Where the Game Table backend lives. Override with ?api=https://... for testing.
const params = new URLSearchParams(location.search);
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
export const API = (params.get("api") || (local ? "http://127.0.0.1:8799" : "https://game-table.danpillay87.workers.dev")).replace(/\/$/, "");
