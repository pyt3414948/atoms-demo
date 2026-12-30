/* Inline SVG icon set (no external icon font or CDN dependency) */

const PATHS = {
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowUpRight: '<path d="M7 17L17 7M8 7h9v9"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  chevronUp: '<path d="M6 15l6-6 6 6"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 19.5c.5-3.2 2.9-5.3 6.2-5.3s5.7 2.1 6.2 5.3"/><path d="M16 5.2a3.2 3.2 0 010 6.1M17.6 14.5c2 .7 3.3 2.5 3.6 5"/>',
  cloud: '<path d="M7 18.5h10.2a4 4 0 00.7-7.9A6 6 0 006.3 9.3 4.7 4.7 0 007 18.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  circleCheck: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.3l2.4 2.4 4.7-4.9"/>',
  alertCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6h.01"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 018 0v2.5"/>',
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/>',
  zap: '<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12l1-8z"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0112 6c6 0 9.5 6 9.5 6a16.6 16.6 0 01-3.2 3.8M6.2 7.6A16 16 0 002.5 12S6 18 12 18c1.2 0 2.3-.2 3.4-.6"/><path d="M9.9 9.9a3 3 0 004.2 4.2"/>',
  code: '<path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 13.5V19a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5.5"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 5.7M20 5v6h-6"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M7 7l1 13h8l1-13M10 11v5M14 11v5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 00-2-2h-7a2 2 0 00-2 2v7a2 2 0 002 2h2"/>',
  history: '<path d="M4 12a8 8 0 108-8 8.2 8.2 0 00-5.8 2.4L4 8.5"/><path d="M4 4v4.5h4.5M12 8v4.5l3 1.8"/>',
  link: '<path d="M10 13.5a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1.3 1.3"/><path d="M14 10.5a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1.3-1.3"/>',
  desktop: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
  tablet: '<rect x="5.5" y="3" width="13" height="18" rx="2.5"/><path d="M11 17.8h2"/>',
  smartphone: '<rect x="7" y="2.5" width="10" height="19" rx="2.6"/><path d="M11 18.4h2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  message: '<path d="M20 11.5a7.5 7.5 0 01-7.5 7.5H8l-4 2 1.2-4.2A7.5 7.5 0 1120 11.5z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>',
  folder: '<path d="M3.5 7a2 2 0 012-2h4l2 2.2h7a2 2 0 012 2V18a2 2 0 01-2 2h-13a2 2 0 01-2-2V7z"/>',
  file: '<path d="M6 3h8l4 4v14H6V3z"/><path d="M14 3v4h4"/>',
  fileCode: '<path d="M6 3h8l4 4v14H6V3z"/><path d="M14 3v4h4M10 12l-2 2 2 2M14 12l2 2-2 2"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  wand: '<path d="M5 19L16 8M14 4l.9 2.1L17 7l-2.1.9L14 10l-.9-2.1L11 7l2.1-.9L14 4zM19 12l.6 1.4L21 14l-1.4.6L19 16l-.6-1.4L17 14l1.4-.6L19 12z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3z"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2.5"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14 7l3 3"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-2.8 8.3-7 10-4.2-1.7-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
  palette: '<path d="M12 3a9 9 0 100 18h1.5a2 2 0 001.4-3.4 1.8 1.8 0 011.3-3.1H18a3 3 0 003-3c0-4.7-4-8.5-9-8.5z"/><circle cx="7.8" cy="11" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="15" cy="7.8" r="1"/>',
  play: '<path d="M7 4.5l12 7.5-12 7.5V4.5z"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5v-15z"/><path d="M4 20.5A2.5 2.5 0 016.5 18H20"/>',
  terminal: '<path d="M4 6l6 6-6 6M12.5 18H20"/>',
  star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-3.6 3.4-6 7-6s6.4 2.4 7 6"/>',
  logout: '<path d="M10 4H6a2 2 0 00-2 2v12a2 2 0 002 2h4M14.5 8l4 4-4 4M18.5 12H9"/>',
  database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/><path d="M4.5 11.5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/>',
  triangle: '<path d="M12 4l8.5 15h-17L12 4z"/>',
  server: '<rect x="3.5" y="4" width="17" height="6.5" rx="2"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="2"/><path d="M7 7.2h.01M7 16.7h.01"/>'
};

export function icon(name, cls = "") {
  const content = PATHS[name] || PATHS.info;
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
}

/* The brand mark uses its own two-colour orbit inside a dark tile. */
export const BRAND_MARK_SVG = `<svg viewBox="0 0 32 32" width="100%" height="100%" fill="none" aria-hidden="true">
  <ellipse cx="16" cy="16" rx="11.5" ry="4.6" stroke="#8fa8ff" stroke-width="1.8" transform="rotate(35 16 16)"/>
  <ellipse cx="16" cy="16" rx="11.5" ry="4.6" stroke="#ffb45c" stroke-width="1.8" transform="rotate(-35 16 16)"/>
  <circle cx="16" cy="16" r="3.4" fill="#ffffff"/>
  <circle cx="24.5" cy="9.7" r="1.9" fill="#8fa8ff"/>
</svg>`;

export function brandMark(cls = "") {
  return `<span class="logo-mark ${cls}">${BRAND_MARK_SVG}</span>`;
}
