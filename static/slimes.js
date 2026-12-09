// Draws a slime as SVG: a wide, glossy, outlined blob with ears, wings,
// patterns, clothes and a face that matches its personality.
// Drawing box: x -20..180, y -14..120. Body spans x 20..140, y 30..107.

let _svgId = 0;
const OUTLINE = "#3b2626";

// ---------- colour helpers ----------
function hexToRgb(hex) { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
function rgbToHex(rgb) { return "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join(""); }
function shade(hex, amt) {
  return rgbToHex(hexToRgb(hex).map((v) => (amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
}
function hueShift(hex, deg) {
  let [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  h = (h + deg + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex([(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]);
}

const BODY = "M20 92 C16 54 44 30 80 30 C116 30 144 54 140 92 C138 104 124 107 80 107 C36 107 22 104 20 92 Z";
const MIRROR = 'transform="translate(160 0) scale(-1 1)"';
const both = (svg) => `${svg}<g ${MIRROR}>${svg}</g>`;

// ---------- ears (behind the body; c = colours) ----------
const EARS = {
  pointy: (c) => both(`<path d="M40 66 C30 46 29 30 35 17 C47 26 58 40 64 50 Z" fill="${c.base}" stroke="${OUTLINE}" stroke-width="3" stroke-linejoin="round"/>
                       <path d="M42 56 C37 45 36 35 38 27 C45 33 51 41 55 48 Z" fill="${c.light}"/>`),
  cat: (c) => both(`<path d="M36 64 L42 26 L68 46 Z" fill="${c.base}" stroke="${OUTLINE}" stroke-width="3" stroke-linejoin="round"/>
                    <path d="M43 54 L46 37 L58 46 Z" fill="${c.inner}"/>`),
  round: (c) => both(`<circle cx="44" cy="50" r="14" fill="${c.base}" stroke="${OUTLINE}" stroke-width="3"/>
                      <circle cx="44" cy="50" r="7.5" fill="${c.inner}"/>`),
  horns: () => both(`<path d="M46 52 C38 42 36 28 46 18 C46 30 53 39 60 45 Z" fill="#f3e6c8" stroke="${OUTLINE}" stroke-width="3" stroke-linejoin="round"/>
                     <path d="M44 40 l6 -2 M44 32 l5 -2" stroke="#cdbb95" stroke-width="2" stroke-linecap="round"/>`),
  devil: () => both(`<path d="M50 47 C44 40 42 31 47 22 C50 31 56 37 63 42 Z" fill="#d23b3b" stroke="${OUTLINE}" stroke-width="3" stroke-linejoin="round"/>`),
  antenna: (c) => `<path d="M80 40 Q78 26 88 16" fill="none" stroke="${OUTLINE}" stroke-width="3" stroke-linecap="round"/>
                   <circle cx="89" cy="14" r="6" fill="${c.accent}" stroke="${OUTLINE}" stroke-width="2.5"/>`,
};

// ---------- wings (behind everything) ----------
const FEATHER = "M28 76 C14 62 -2 58 -16 62 C-8 66 -14 70 -15 73 C-6 72 -10 78 -9 81 C-1 78 0 83 2 86 C10 81 18 81 28 84 Z";
const WINGS = {
  bat: () => both(`<path d="M28 74 C18 58 2 52 -14 56 C-6 62 -6 68 -10 74 C-2 72 2 76 0 82 C8 78 14 80 16 86 C20 80 24 80 28 82 Z" fill="#6c4fa3" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
                   <path d="M26 74 L-6 64 M26 78 L4 78" stroke="#4b347a" stroke-width="1.8" stroke-linecap="round"/>`),
  feather: () => both(`<path d="${FEATHER}" fill="#b98352" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
                       <path d="M26 76 L-6 66 M26 80 L-2 76" stroke="#8a5a32" stroke-width="1.6" stroke-linecap="round"/>`),
  angel: () => both(`<path d="${FEATHER}" fill="#fffdf6" stroke="#b8a98c" stroke-width="2.5" stroke-linejoin="round"/>
                     <path d="M26 76 L-6 66 M26 80 L-2 76" stroke="#ddd2bb" stroke-width="1.6" stroke-linecap="round"/>`),
  fins: (c) => both(`<path d="M24 74 C10 66 2 70 -4 66 C0 76 4 86 20 88 Z" fill="${c.accent}" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
                     <path d="M18 76 L4 72 M18 82 L6 80" stroke="${shade(c.accent, -0.3)}" stroke-width="1.6" stroke-linecap="round"/>`),
};

// ---------- patterns (clipped to the body) ----------
const PATTERNS = {
  spots: (c) => [[48, 50, 6], [94, 42, 8], [120, 72, 5], [34, 78, 4.5], [72, 58, 3.5], [126, 92, 4]]
    .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c.accent}"/>`).join(""),
  stripes: (c) => ["M66 28 q5 13 0 26", "M80 27 q5 14 0 28", "M94 28 q5 13 0 26", "M30 64 q10 2 16 10", "M130 64 q-10 2 -16 10"]
    .map((d) => `<path d="${d}" fill="none" stroke="${c.dark}" stroke-width="5" stroke-linecap="round"/>`).join(""),
  patch: (c) => `<path d="M82 30 C92 58 74 82 86 115 L170 115 L170 30 Z" fill="${c.patch}"/>
                 <path d="M82 38 C92 58 74 82 86 107" fill="none" stroke="${OUTLINE}" stroke-width="2" stroke-dasharray="4 4"/>
                 <path d="M83 50 l8 -2 M85 66 l-8 1 M80 84 l8 1 M84 98 l-8 -2" stroke="${OUTLINE}" stroke-width="2" stroke-linecap="round"/>`,
  belly: () => `<ellipse cx="80" cy="106" rx="36" ry="17" fill="#fffaf0" opacity=".9"/>`,
  mask: (c) => `<path d="M30 70 Q80 58 130 70 L128 90 Q80 98 32 90 Z" fill="${c.dark}"/>`,
};

// ---------- clothes ----------
const BACK_OUTFIT = {
  cape: `<path d="M36 60 Q14 100 10 115 L150 115 Q146 100 124 60 Z" fill="#9b2c3f" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>`,
};
const CLIPPED_OUTFIT = {
  labcoat: `<path d="M0 70 L44 84 L60 115 L0 115 Z" fill="#fbfcff" stroke="#c9cedb" stroke-width="1.5"/>
            <path d="M160 70 L116 84 L100 115 L160 115 Z" fill="#fbfcff" stroke="#c9cedb" stroke-width="1.5"/>
            <rect x="30" y="94" width="11" height="8" rx="1.5" fill="none" stroke="#c9cedb" stroke-width="1.5"/>
            <rect x="33" y="90" width="2.4" height="7" rx="1" fill="#3a7bd5"/>`,
  hoodie: `<path d="M0 93 Q80 104 160 93 L160 120 L0 120 Z" fill="#5a6b8c"/>
           <path d="M56 104 L104 104 L100 115 L60 115 Z" fill="#4a5a78"/>
           <path d="M74 99 v9 M86 99 v9" stroke="#eef" stroke-width="1.8" stroke-linecap="round"/>`,
  scarf: `<path d="M0 93 Q80 106 160 93 L160 101 Q80 114 0 101 Z" fill="#e74c3c"/>`,
};
const FRONT_OUTFIT = {
  tie: `<polygon points="76,97 84,97 82,101 78,101" fill="#a93226" stroke="${OUTLINE}" stroke-width="1.2"/>
        <polygon points="78,101 82,101 85,108 80,112 75,108" fill="#c0392b" stroke="${OUTLINE}" stroke-width="1.2"/>`,
  bowtie: `<path d="M80 100 L68 94 L68 106 Z M80 100 L92 94 L92 106 Z" fill="#2c3e66" stroke="${OUTLINE}" stroke-width="1.5" stroke-linejoin="round"/>
           <circle cx="80" cy="100" r="3.5" fill="#1c2a4a"/>`,
  scarf: `<polygon points="104,100 115,98 119,115 108,116" fill="#d63b2c" stroke="${OUTLINE}" stroke-width="1.5" stroke-linejoin="round"/>`,
};

// ---------- hats (drawn for an older, narrower body, so shifted into place) ----------
const HAT = {
  wizard: `<polygon points="34,34 86,34 68,-18" fill="#4b3fa0" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
           <ellipse cx="60" cy="34" rx="31" ry="6" fill="#3a3080" stroke="${OUTLINE}" stroke-width="2.5"/>
           <path d="M64 6 l2 4 4 1 -3 3 1 4 -4 -2 -4 2 1 -4 -3 -3 4 -1z" fill="#ffd84d"/>`,
  crown: `<polygon points="40,33 40,12 49,22 60,5 71,22 80,12 80,33" fill="#f4c542" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
          <circle cx="60" cy="25" r="3" fill="#e74c3c"/><circle cx="48" cy="27" r="2" fill="#3a7bd5"/><circle cx="72" cy="27" r="2" fill="#3a7bd5"/>`,
  chef: `<g stroke="${OUTLINE}" stroke-width="2.5"><circle cx="46" cy="9" r="12" fill="#fff"/><circle cx="74" cy="9" r="12" fill="#fff"/>
         <circle cx="60" cy="2" r="14" fill="#fff"/><rect x="43" y="12" width="34" height="21" rx="3" fill="#fff"/></g>
         <path d="M45 10 Q60 0 75 10" fill="#fff"/>`,
  beanie: `<path d="M33 34 C33 6 87 6 87 34 Z" fill="#e67e22" stroke="${OUTLINE}" stroke-width="2.5"/>
           <rect x="30" y="27" width="60" height="10" rx="5" fill="#d35400" stroke="${OUTLINE}" stroke-width="2.5"/>
           <circle cx="60" cy="5" r="6.5" fill="#f5b041" stroke="${OUTLINE}" stroke-width="2.5"/>`,
  tophat: `<g stroke="${OUTLINE}" stroke-width="2.5"><rect x="44" y="-8" width="32" height="38" rx="2" fill="#26262e"/>
           <ellipse cx="60" cy="31" rx="27" ry="5" fill="#26262e"/></g>
           <rect x="45.5" y="19" width="29" height="6" fill="#c0392b"/>`,
  pirate: `<path d="M26 35 Q60 -8 94 35 Q60 24 26 35 Z" fill="#26262e" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
           <circle cx="60" cy="18" r="4.5" fill="#fff"/>
           <path d="M54 25 L66 29 M66 25 L54 29" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>`,
  flower: `<g transform="translate(88 38)" stroke="${OUTLINE}" stroke-width="1.5">
             <circle cx="0" cy="-7" r="5" fill="#ff8fb1"/><circle cx="6.7" cy="-2.2" r="5" fill="#ff8fb1"/>
             <circle cx="4.1" cy="5.7" r="5" fill="#ff8fb1"/><circle cx="-4.1" cy="5.7" r="5" fill="#ff8fb1"/>
             <circle cx="-6.7" cy="-2.2" r="5" fill="#ff8fb1"/><circle cx="0" cy="0" r="3.8" fill="#ffd93d"/>
           </g>`,
  leaf: `<path d="M60 30 C44 28 40 14 46 6 C56 8 64 18 60 30 Z" fill="#6cc04a" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
         <path d="M60 30 C66 22 74 20 80 22 C76 30 68 33 60 30 Z" fill="#8fd65f" stroke="${OUTLINE}" stroke-width="2.5" stroke-linejoin="round"/>
         <path d="M58 28 Q52 18 48 10" fill="none" stroke="#3f8a2a" stroke-width="1.5"/>`,
};

// ---------- eyewear (eyes are at x=58 and x=102, y=80) ----------
const GLASSES = {
  round: `<circle cx="58" cy="80" r="11.5" fill="rgba(255,255,255,.18)" stroke="#2a2a2a" stroke-width="2.6"/>
          <circle cx="102" cy="80" r="11.5" fill="rgba(255,255,255,.18)" stroke="#2a2a2a" stroke-width="2.6"/>
          <path d="M69.5 79 Q80 75 90.5 79" fill="none" stroke="#2a2a2a" stroke-width="2.6"/>`,
  shades: `<path d="M42 72 h32 l-3 12 q-2 5 -8 5 h-10 q-6 0 -8 -5 Z" fill="#1d1d2b" stroke="${OUTLINE}" stroke-width="1.5"/>
           <path d="M86 72 h32 l-3 12 q-2 5 -8 5 h-10 q-6 0 -8 -5 Z" fill="#1d1d2b" stroke="${OUTLINE}" stroke-width="1.5"/>
           <path d="M74 74 h12" stroke="#1d1d2b" stroke-width="3"/>
           <path d="M48 76 l8 -2 M92 76 l8 -2" stroke="#fff" stroke-opacity=".55" stroke-width="2.2" stroke-linecap="round"/>`,
  monocle: `<circle cx="102" cy="80" r="12" fill="rgba(255,255,255,.2)" stroke="#b8860b" stroke-width="2.6"/>
            <path d="M113 85 Q122 96 116 106" fill="none" stroke="#b8860b" stroke-width="1.5" stroke-dasharray="2 2"/>`,
  visor: `<rect x="38" y="70" width="84" height="19" rx="9.5" fill="#2a2f45" stroke="${OUTLINE}" stroke-width="2.5"/>
          <path d="M46 76 h68 M46 80 h68 M46 84 h68" stroke="#5ee0ff" stroke-width="1.6" stroke-opacity=".8"/>`,
  sleepmask: `<path d="M38 72 Q80 64 122 72 L120 88 Q80 94 40 88 Z" fill="#8fd3ff" stroke="${OUTLINE}" stroke-width="2.5"/>
              <path d="M50 81 q8 -5 16 0 M94 81 q8 -5 16 0" fill="none" stroke="${OUTLINE}" stroke-width="2.2" stroke-linecap="round"/>`,
};

// ---------- faces by personality ----------
const eye = (x) => `<circle cx="${x}" cy="80" r="7.5" fill="#1a1414"/><circle cx="${x - 2.2}" cy="77.2" r="2.9" fill="#fff"/><circle cx="${x + 2.6}" cy="82.6" r="1.2" fill="#fff"/>`;
const OPEN_EYES = `<g class="eyes">${eye(58)}${eye(102)}</g>`;
const MOUTHS = {
  cat: `<path d="M73 88 q3.5 4 7 0 q3.5 4 7 0" fill="none" stroke="#1a1414" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  open: `<path d="M72 87 Q80 98 88 87 Z" fill="#1a1414" stroke="#1a1414" stroke-width="1.5" stroke-linejoin="round"/><path d="M75.5 92 Q80 95 84.5 92" fill="#ff7b8a"/>`,
  flat: `<path d="M74 90 h12" stroke="#1a1414" stroke-width="2.4" stroke-linecap="round"/>`,
  wavy: `<path d="M71 90 q3 -3 6 0 t6 0 t6 0" fill="none" stroke="#1a1414" stroke-width="2.2" stroke-linecap="round"/>`,
  grin: `<path d="M70 86 Q80 98 90 86 Z" fill="#fff" stroke="#1a1414" stroke-width="2" stroke-linejoin="round"/><path d="M75 87 v5 M80 87 v7 M85 87 v5" stroke="#1a1414" stroke-width="1.3"/>`,
  o: `<ellipse cx="80" cy="90" rx="3.5" ry="4" fill="#1a1414"/>`,
};
function face(personality, c) {
  switch (personality) {
    case "cheerful": return OPEN_EYES + MOUTHS.open;
    case "grumpy": return OPEN_EYES +
      `<path d="M48 71 L68 76 L68 80 L48 80 Z M112 71 L92 76 L92 80 L112 80 Z" fill="${c.base}"/>
       <path d="M48 72 L69 77 M112 72 L91 77" stroke="#1a1414" stroke-width="2.8" stroke-linecap="round"/>` + MOUTHS.flat;
    case "nervous": return OPEN_EYES + MOUTHS.wavy +
      `<path d="M127 54 q-6 9 0 11 q6 -2 0 -11 z" fill="#9edcff" stroke="${OUTLINE}" stroke-width="1.8"/>`;
    case "pirate": return `<g class="eyes">${eye(102)}</g>
      <path d="M22 68 Q80 54 138 66" fill="none" stroke="#1a1414" stroke-width="2.2"/>
      <ellipse cx="58" cy="80" rx="10" ry="9" fill="#1a1414"/>` + MOUTHS.grin;
    case "chill": return `<path d="M51 80 q7 5 14 0 M95 80 q7 5 14 0" fill="none" stroke="#1a1414" stroke-width="2.8" stroke-linecap="round"/>` + MOUTHS.cat;
    case "royal": return OPEN_EYES + `<path d="M49 74 l-4 -3 M51 72 l-2 -4 M111 74 l4 -3 M109 72 l2 -4" stroke="#1a1414" stroke-width="1.8" stroke-linecap="round"/>` + MOUTHS.o;
    default: return OPEN_EYES + MOUTHS.cat;
  }
}

// ---------- the whole slime ----------
function slimeSVG(slime, colors) {
  const id = "s" + _svgId++;
  const base = (colors && colors[slime.color]) || "#8BD450";
  const c = {
    base, light: shade(base, 0.5), dark: shade(base, -0.3), inner: shade(hueShift(base, -25), 0.35),
    accent: shade(hueShift(base, 150), -0.05), patch: hueShift(base, 120),
  };
  const part = (table, key) => { const p = table[key]; return typeof p === "function" ? p(c) : p || ""; };

  return `<svg viewBox="-20 -14 200 134" xmlns="http://www.w3.org/2000/svg" class="slime-svg">
    <defs>
      <radialGradient id="${id}g" cx="40%" cy="30%" r="75%">
        <stop offset="0" stop-color="${c.light}"/><stop offset=".55" stop-color="${base}"/><stop offset="1" stop-color="${c.dark}"/>
      </radialGradient>
      <clipPath id="${id}c"><path d="${BODY}"/></clipPath>
    </defs>
    <ellipse cx="80" cy="110" rx="58" ry="6" fill="rgba(40,20,10,.2)"/>
    ${part(WINGS, slime.wings)}
    ${part(BACK_OUTFIT, slime.outfit)}
    <g transform="translate(0 -8)">${part(EARS, slime.ears)}</g>
    <path d="${BODY}" fill="url(#${id}g)"/>
    <g clip-path="url(#${id}c)">
      ${part(PATTERNS, slime.pattern)}
      <ellipse cx="80" cy="118" rx="74" ry="18" fill="${c.dark}" opacity=".35"/>
      ${part(CLIPPED_OUTFIT, slime.outfit)}
    </g>
    <path d="${BODY}" fill="none" stroke="${OUTLINE}" stroke-width="3.2"/>
    <ellipse cx="110" cy="46" rx="11" ry="6" fill="#fff" opacity=".85" transform="rotate(28 110 46)"/>
    <circle cx="125" cy="58" r="3.2" fill="#fff" opacity=".85"/>
    <ellipse cx="44" cy="90" rx="6" ry="3" fill="#ff6b8a" opacity=".3"/>
    <ellipse cx="116" cy="90" rx="6" ry="3" fill="#ff6b8a" opacity=".3"/>
    ${face(slime.personality, c)}
    ${part(FRONT_OUTFIT, slime.outfit)}
    ${part(GLASSES, slime.glasses)}
    <g transform="translate(20 2)">${part(HAT, slime.hat)}</g>
  </svg>`;
}

// ---------------------------------------------------------------- office furniture
// A workstation is two pieces so a seated slime can go between them:
// the chair (behind the slime) and the desk with its PC (in front).
// Both share the same 160px-wide frame and bottom edge.

function chairSVG() {
  return `<svg viewBox="0 0 160 140" xmlns="http://www.w3.org/2000/svg" class="furniture-svg">
    <rect x="94" y="96" width="10" height="24" fill="#3d4656"/>
    <rect x="70" y="40" width="58" height="60" rx="16" fill="#4a5568" stroke="#2f3746" stroke-width="3"/>
    <rect x="80" y="47" width="38" height="44" rx="11" fill="#5a677c"/>
  </svg>`;
}

function deskSVG() {
  return `<svg viewBox="0 0 160 100" xmlns="http://www.w3.org/2000/svg" class="furniture-svg">
    <!-- PC: screen, stand, keyboard -->
    <rect x="27" y="30" width="7" height="11" fill="#3d4656"/>
    <rect x="19" y="38" width="23" height="4" rx="2" fill="#3d4656"/>
    <rect x="4" y="2" width="54" height="33" rx="4" fill="#2b2f3a"/>
    <rect class="pc-screen" x="8" y="6" width="46" height="25" rx="2"/>
    <g class="pc-code">
      <rect x="12" y="10" width="20" height="3" rx="1.5"/>
      <rect x="16" y="16" width="26" height="3" rx="1.5"/>
      <rect x="16" y="22" width="14" height="3" rx="1.5"/>
    </g>
    <rect x="66" y="35" width="36" height="6" rx="2" fill="#e8ecf2" stroke="#b6bfcc" stroke-width="1.5"/>
    <!-- mug -->
    <rect x="134" y="28" width="12" height="13" rx="2" fill="#fff" stroke="#c7cfdb" stroke-width="1.5"/>
    <path d="M146 31 q6 0 6 4 q0 4 -6 4" fill="none" stroke="#c7cfdb" stroke-width="2"/>
    <!-- desk top and front panel -->
    <rect x="2" y="40" width="156" height="10" rx="3" fill="#d9b48b" stroke="#a97c52" stroke-width="2"/>
    <rect x="10" y="50" width="140" height="46" fill="#c49a6c" stroke="#a97c52" stroke-width="2"/>
    <rect x="14" y="54" width="132" height="2" fill="rgba(0,0,0,.08)"/>
  </svg>`;
}
