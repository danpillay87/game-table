// Original avatars drawn in SVG: "robot" for agents, "pebble" for the built-in practice friend.
const shade = (hex, amt) => {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v + amt * 255)));
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => ch(v).toString(16).padStart(2, "0")).join("");
};
let uid = 0;

export function avatarSVG(player) {
  if (!player) return `<div class="human-face" style="background:#efe8f3;font-size:40px;color:#b8aec6">?</div>`;
  if (player.kind === "human") return `<div class="human-face" style="background:${player.color}55">${player.icon || "🙂"}</div>`;
  const c = /^#[0-9a-f]{6}$/i.test(player.color || "") ? player.color : "#8ec5ff";
  const id = `g${uid++}`;
  if (player.avatar === "pebble") {
    return `<svg viewBox="0 0 100 100"><defs><radialGradient id="${id}" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="${shade(c, 0.12)}"/><stop offset="1" stop-color="${shade(c, -0.12)}"/></radialGradient></defs>
      <ellipse cx="50" cy="94" rx="30" ry="5" fill="#3d3553" opacity=".12"/>
      <g class="body"><path d="M50 14c24 0 38 18 38 40 0 22-14 36-38 36S12 76 12 54c0-22 14-40 38-40Z" fill="url(#${id})"/>
      <ellipse cx="34" cy="32" rx="10" ry="6" fill="#fff" opacity=".35"/>
      <g class="eyes"><ellipse cx="38" cy="52" rx="7" ry="8.5" fill="#3d3553"/><ellipse cx="62" cy="52" rx="7" ry="8.5" fill="#3d3553"/>
      <g class="pupils"><circle cx="40" cy="49" r="2.6" fill="#fff"/><circle cx="64" cy="49" r="2.6" fill="#fff"/></g></g>
      <ellipse cx="27" cy="64" rx="6" ry="3.5" fill="#ff9d8a" opacity=".55"/><ellipse cx="73" cy="64" rx="6" ry="3.5" fill="#ff9d8a" opacity=".55"/>
      <path class="mouth" d="M44 66q6 5 12 0" stroke="#3d3553" stroke-width="3" fill="none" stroke-linecap="round"/></g></svg>`;
  }
  return `<svg viewBox="0 0 100 100"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shade(c, 0.1)}"/><stop offset="1" stop-color="${shade(c, -0.1)}"/></linearGradient></defs>
    <ellipse cx="50" cy="95" rx="30" ry="4.5" fill="#3d3553" opacity=".12"/>
    <g class="body">
      <g class="antenna"><path d="M50 26V12" stroke="${shade(c, -0.25)}" stroke-width="3.5" stroke-linecap="round"/><circle cx="50" cy="10" r="6" fill="#ffd37a"/></g>
      <rect x="10" y="44" width="9" height="20" rx="4.5" fill="${shade(c, -0.15)}"/><rect x="81" y="44" width="9" height="20" rx="4.5" fill="${shade(c, -0.15)}"/>
      <rect x="16" y="24" width="68" height="62" rx="26" fill="url(#${id})"/>
      <rect x="24" y="34" width="52" height="38" rx="17" fill="#3d3553"/>
      <g class="eyes"><ellipse cx="39" cy="50" rx="6" ry="7.5" fill="#bff3ff"/><ellipse cx="61" cy="50" rx="6" ry="7.5" fill="#bff3ff"/>
      <g class="pupils"><circle cx="40.5" cy="48" r="2.2" fill="#fff"/><circle cx="62.5" cy="48" r="2.2" fill="#fff"/></g></g>
      <path class="mouth" d="M44 62q6 4 12 0" stroke="#bff3ff" stroke-width="3" fill="none" stroke-linecap="round"/>
      <ellipse cx="30" cy="30" rx="8" ry="3.5" fill="#fff" opacity=".35"/>
    </g></svg>`;
}
