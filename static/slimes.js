// Draws a slime as SVG from its look: colour, hat, outfit, glasses, personality.
// Everything is drawn in a 120 x 135 box; the body sits from y=28 to y=108.

let _svgId = 0;

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
  return "#" + [n >> 16, (n >> 8) & 255, n & 255].map((v) => f(v).toString(16).padStart(2, "0")).join("");
}

const BODY = "M14 96 C14 52 34 28 60 28 C86 28 106 52 106 96 C106 104 100 108 92 108 L28 108 C20 108 14 104 14 96 Z";

// Drawn behind the body.
const BACK = {
  cape: `<path d="M24 58 Q8 98 6 110 L114 110 Q112 98 96 58 Z" fill="#9b2c3f"/>
         <path d="M24 58 Q8 98 6 110 L20 110 Q24 90 34 62 Z" fill="#7d2032"/>`,
};

const OUTFIT = {
  tie: `<polygon points="56,88 64,88 62,93 58,93" fill="#a93226"/>
        <polygon points="58,93 62,93 65,105 60,110 55,105" fill="#c0392b"/>`,
  bowtie: `<polygon points="60,91 48,84 48,98" fill="#2c3e66"/>
           <polygon points="60,91 72,84 72,98" fill="#2c3e66"/>
           <circle cx="60" cy="91" r="3.5" fill="#1c2a4a"/>`,
  labcoat: `<path d="M14 96 C14 86 16 80 20 76 L46 92 L50 108 L28 108 C20 108 14 104 14 96 Z" fill="#fbfcff" stroke="#d5d9e4" stroke-width="1.2"/>
            <path d="M106 96 C106 86 104 80 100 76 L74 92 L70 108 L92 108 C100 108 106 104 106 96 Z" fill="#fbfcff" stroke="#d5d9e4" stroke-width="1.2"/>
            <rect x="24" y="95" width="11" height="8" rx="1.5" fill="none" stroke="#d5d9e4" stroke-width="1.2"/>
            <rect x="27" y="91" width="2.2" height="7" rx="1" fill="#3a7bd5"/>`,
  hoodie: `<path d="M17 82 Q60 96 103 82 C105 88 106 92 106 96 C106 104 100 108 92 108 L28 108 C20 108 14 104 14 96 C14 92 15 87 17 82 Z" fill="#5a6b8c"/>
           <path d="M44 99 L76 99 L72 108 L48 108 Z" fill="#4a5a78"/>
           <line x1="54" y1="89" x2="53" y2="99" stroke="#eef" stroke-width="1.6" stroke-linecap="round"/>
           <line x1="66" y1="89" x2="67" y2="99" stroke="#eef" stroke-width="1.6" stroke-linecap="round"/>`,
  scarf: `<path d="M19 80 Q60 95 101 80 L103 88 Q60 103 17 88 Z" fill="#e74c3c"/>
          <polygon points="76,90 87,88 92,107 81,109" fill="#d63b2c"/>
          <line x1="80" y1="96" x2="90" y2="94" stroke="#f6a39a" stroke-width="1.5"/>`,
};

const HAT = {
  wizard: `<polygon points="34,34 86,34 68,-18" fill="#4b3fa0"/>
           <ellipse cx="60" cy="34" rx="31" ry="6" fill="#3a3080"/>
           <path d="M64 6 l2 4 4 1 -3 3 1 4 -4 -2 -4 2 1 -4 -3 -3 4 -1z" fill="#ffd84d"/>
           <circle cx="52" cy="22" r="1.6" fill="#ffd84d"/>`,
  crown: `<polygon points="40,33 40,12 49,22 60,5 71,22 80,12 80,33" fill="#f4c542" stroke="#c99a1a" stroke-width="1.5" stroke-linejoin="round"/>
          <circle cx="60" cy="25" r="3" fill="#e74c3c"/><circle cx="48" cy="27" r="2" fill="#3a7bd5"/><circle cx="72" cy="27" r="2" fill="#3a7bd5"/>`,
  chef: `<circle cx="46" cy="9" r="12" fill="#fff" stroke="#dcdcdc"/>
         <circle cx="74" cy="9" r="12" fill="#fff" stroke="#dcdcdc"/>
         <circle cx="60" cy="2" r="14" fill="#fff" stroke="#dcdcdc"/>
         <rect x="43" y="12" width="34" height="20" rx="3" fill="#fff" stroke="#dcdcdc"/>`,
  beanie: `<path d="M33 34 C33 6 87 6 87 34 Z" fill="#e67e22"/>
           <rect x="30" y="27" width="60" height="10" rx="5" fill="#d35400"/>
           <circle cx="60" cy="5" r="6.5" fill="#f5b041"/>`,
  tophat: `<rect x="44" y="-8" width="32" height="38" rx="2" fill="#26262e"/>
           <rect x="44" y="19" width="32" height="6" fill="#c0392b"/>
           <ellipse cx="60" cy="31" rx="27" ry="5" fill="#26262e"/>`,
  pirate: `<path d="M26 35 Q60 -8 94 35 Q60 24 26 35 Z" fill="#26262e"/>
           <circle cx="60" cy="18" r="4.5" fill="#fff"/>
           <path d="M54 25 L66 29 M66 25 L54 29" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>`,
  flower: `<g transform="translate(88 38)">
             <circle cx="0" cy="-7" r="5" fill="#ff8fb1"/><circle cx="6.7" cy="-2.2" r="5" fill="#ff8fb1"/>
             <circle cx="4.1" cy="5.7" r="5" fill="#ff8fb1"/><circle cx="-4.1" cy="5.7" r="5" fill="#ff8fb1"/>
             <circle cx="-6.7" cy="-2.2" r="5" fill="#ff8fb1"/><circle cx="0" cy="0" r="3.8" fill="#ffd93d"/>
           </g>`,
};

const GLASSES = {
  round: `<circle cx="46" cy="66" r="10" fill="rgba(255,255,255,.18)" stroke="#333" stroke-width="2.5"/>
          <circle cx="74" cy="66" r="10" fill="rgba(255,255,255,.18)" stroke="#333" stroke-width="2.5"/>
          <line x1="56" y1="65" x2="64" y2="65" stroke="#333" stroke-width="2.5"/>`,
  shades: `<rect x="33" y="58" width="24" height="15" rx="6" fill="#1d1d2b"/>
           <rect x="63" y="58" width="24" height="15" rx="6" fill="#1d1d2b"/>
           <line x1="57" y1="63" x2="63" y2="63" stroke="#1d1d2b" stroke-width="3"/>
           <line x1="38" y1="62" x2="44" y2="62" stroke="#fff" stroke-opacity=".5" stroke-width="2" stroke-linecap="round"/>
           <line x1="68" y1="62" x2="74" y2="62" stroke="#fff" stroke-opacity=".5" stroke-width="2" stroke-linecap="round"/>`,
  monocle: `<circle cx="74" cy="66" r="11" fill="rgba(255,255,255,.2)" stroke="#b8860b" stroke-width="2.5"/>
            <path d="M84 71 Q93 88 85 104" fill="none" stroke="#b8860b" stroke-width="1.4" stroke-dasharray="2 2"/>`,
};

const MOUTH = {
  smile: `<path d="M53 79 Q60 87 67 79" fill="none" stroke="#2b2340" stroke-width="2.6" stroke-linecap="round"/>`,
  frown: `<path d="M53 84 Q60 78 67 84" fill="none" stroke="#2b2340" stroke-width="2.6" stroke-linecap="round"/>`,
  wavy: `<path d="M51 82 q4.5 -4 9 0 t9 0" fill="none" stroke="#2b2340" stroke-width="2.4" stroke-linecap="round"/>`,
  grin: `<path d="M51 78 Q60 92 69 78 Z" fill="#2b2340"/><path d="M55 84 Q60 88 65 84" fill="#ff7b8a"/>`,
  flat: `<line x1="54" y1="81" x2="66" y2="81" stroke="#2b2340" stroke-width="2.6" stroke-linecap="round"/>`,
};
const PERSONALITY_MOUTH = { grumpy: "frown", nervous: "wavy", pirate: "grin", cheerful: "grin", chill: "flat" };

function slimeSVG(slime, colors) {
  const id = "s" + _svgId++;
  const base = (colors && colors[slime.color]) || slime.color || "#8BD450";
  const light = shade(base, 0.45), dark = shade(base, -0.28);
  const mouth = MOUTH[PERSONALITY_MOUTH[slime.personality] || "smile"];
  const brows = slime.personality === "grumpy"
    ? `<path d="M38 54 L52 58 M82 54 L68 58" stroke="#2b2340" stroke-width="2.6" stroke-linecap="round"/>` : "";

  return `<svg viewBox="0 -25 120 137" xmlns="http://www.w3.org/2000/svg" class="slime-svg">
    <defs>
      <radialGradient id="${id}" cx="35%" cy="30%" r="80%">
        <stop offset="0" stop-color="${light}"/><stop offset=".55" stop-color="${base}"/><stop offset="1" stop-color="${dark}"/>
      </radialGradient>
    </defs>
    <ellipse cx="60" cy="109" rx="46" ry="5" fill="rgba(60,40,20,.18)"/>
    ${BACK[slime.outfit] || ""}
    <path d="${BODY}" fill="url(#${id})" stroke="${dark}" stroke-width="1.5"/>
    <ellipse cx="38" cy="46" rx="9" ry="6" fill="#fff" opacity=".55" transform="rotate(-30 38 46)"/>
    <circle cx="31" cy="57" r="2.5" fill="#fff" opacity=".5"/>
    ${OUTFIT[slime.outfit] || ""}
    <ellipse cx="34" cy="78" rx="6" ry="3.5" fill="#ff6b8a" opacity=".3"/>
    <ellipse cx="86" cy="78" rx="6" ry="3.5" fill="#ff6b8a" opacity=".3"/>
    <g class="eyes">
      <ellipse cx="46" cy="66" rx="5" ry="7" fill="#2b2340"/><circle cx="47.6" cy="63" r="1.9" fill="#fff"/>
      <ellipse cx="74" cy="66" rx="5" ry="7" fill="#2b2340"/><circle cx="75.6" cy="63" r="1.9" fill="#fff"/>
    </g>
    ${brows}
    ${mouth}
    ${GLASSES[slime.glasses] || ""}
    ${HAT[slime.hat] || ""}
  </svg>`;
}
