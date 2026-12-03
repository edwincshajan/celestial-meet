export function renderLogo({ darkBg = true, compact = false } = {}) {
  const wordColor = darkBg ? '#FFFFFF' : '#0B0B0F';
  const subColor = darkBg ? '#9CA4B5' : '#525866';
  const tileBg = darkBg ? '' : `<rect width="32" height="32" rx="8" fill="#0B0B0F" />`;
  return `
    <span style="display:inline-flex;align-items:center;gap:10px;line-height:1;">
      <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        ${tileBg}
        <ellipse cx="16" cy="16" rx="12.4" ry="6.4" transform="rotate(42 16 16)" stroke="#D62828" stroke-width="2.6" />
        <ellipse cx="16" cy="16" rx="12.4" ry="6.4" transform="rotate(-42 16 16)" stroke="#155EEF" stroke-width="2.6" />
        <circle cx="16" cy="16" r="2.7" fill="#FFFFFF" />
      </svg>
      ${
        compact
          ? ''
          : `<span style="display:flex;flex-direction:column;">
              <strong style="font-size:16px;font-weight:700;letter-spacing:-0.02em;color:${wordColor};">Celestial Meet</strong>
              <span style="font-size:10.5px;font-weight:600;color:${subColor};letter-spacing:0.03em;">Connect. Learn. Achieve.</span>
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
  };
  const body = icons[name] || icons.dashboard;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
