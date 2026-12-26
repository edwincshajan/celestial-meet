export function renderLogo({ darkBg = true, compact = false } = {}) {
  const wordCls = darkBg ? 'cm-logo-word on-dark' : 'cm-logo-word';
  const subCls = darkBg ? 'cm-logo-sub on-dark' : 'cm-logo-sub';
  const wordColor = darkBg ? '#FFFFFF' : '#0B0B0F';
  const subColor = darkBg ? 'rgba(226, 232, 240, 0.88)' : '#525866';
  const tileBg = `<rect x="0.75" y="0.75" width="30.5" height="30.5" rx="7.5" fill="#0B0F1A" stroke="rgba(255,255,255,0.22)" stroke-width="1.2" />`;
  return `
    <span style="display:inline-flex;align-items:center;gap:10px;line-height:1.1;text-align:left;">
      <svg width="34" height="34" viewBox="0 0 32 32" fill="none" aria-hidden="true" style="flex-shrink:0;">
        ${tileBg}
        <ellipse cx="16" cy="16" rx="11.8" ry="6" transform="rotate(42 16 16)" stroke="#D62828" stroke-width="2.6" />
        <ellipse cx="16" cy="16" rx="11.8" ry="6" transform="rotate(-42 16 16)" stroke="#3B82F6" stroke-width="2.6" />
        <circle cx="16" cy="16" r="2.7" fill="#FFFFFF" />
      </svg>
      ${
        compact
          ? ''
          : `<span style="display:flex;flex-direction:column;text-align:left;gap:2px;">
              <strong class="${wordCls}" style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:${wordColor};">Celestial Meet</strong>
              <span class="${subCls}" style="font-size:10.5px;font-weight:600;color:${subColor};letter-spacing:0.03em;">Connect. Learn. Achieve.</span>
            </span>`
      }
    </span>
  `;
}

export function renderIcon(name, size = 18) {
  const icons = {
    meetings: `<path d="M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><path d="M16 10l5-3v10l-5-3"/>`,
    chat: `<path d="M4 5h16v11H8l-4 4V5z"/>`,
    mail: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>`,
    calendar: `<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>`,
    scheduler: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`,
    whiteboard: `<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 17l-2 4M17 17l2 4M8 10h8"/>`,
    clips: `<rect x="3" y="5" width="18" height="14" rx="2"/><polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none"/>`,
    videos: `<path d="M4 6h16v12H4z"/><path d="M9 3h6M10 10l5 2.5L10 15z"/>`,
    rooms: `<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M14 12h2"/>`,
    visitors: `<circle cx="9" cy="8" r="3"/><path d="M4 19c0-3 2.5-5 5-5s5 2 5 5M16 8h5M16 12h5"/>`,
    exams: `<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12l2 2 4-4"/>`,
    attendance: `<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 2h6v3H9z"/><path d="M9 12l2 2 4-4"/>`,
    library: `<path d="M4 5a2 2 0 0 1 2-2h5v16H6a2 2 0 0 0-2 2V5z"/><path d="M20 5a2 2 0 0 0-2-2h-5v16h5a2 2 0 0 1 2 2V5z"/>`,
    dashboard: `<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>`,
    mobile: `<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>`,
    more: `<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>`,
    admin: `<path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/>`,
    user: `<circle cx="12" cy="8" r="4"/><path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6"/>`,
    heart: `<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>`,
    heartFilled: `<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z" fill="currentColor"/>`,
    bell: `<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>`,
    search: `<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>`,
    sliders: `<line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2" fill="currentColor"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="15" cy="17" r="2" fill="currentColor"/>`,
    settings: `<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>`,
    download: `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>`,
    globe: `<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z"/>`,
    trash: `<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>`,
    logout: `<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>`,
    chevronLeft: `<polyline points="15 18 9 12 15 6"/>`,
    chevronRight: `<polyline points="9 18 15 12 9 6"/>`,
    camera: `<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>`,
  };
  const body = icons[name] || icons.dashboard;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
