import { apiFetch, esc, playZoomChime, showToast } from '../api.js';

export async function renderMeetingRoomPage(container, ctx, meetingId) {
  const { user, navigate } = ctx;
  container.innerHTML = `<div class="card"><div class="boot-spinner"></div><p>Connecting to meeting room…</p></div>`;

  let ticketObj = null;
  try {
    const raw = sessionStorage.getItem(`cm_ticket_${meetingId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!user || parsed.displayName === user.name) {
        ticketObj = parsed;
      }
    }
  } catch {
    ticketObj = null;
  }

  if (!ticketObj && user) {
    let savedPasscode = '';
    try {
      savedPasscode = sessionStorage.getItem(`cm_room_passcode_${meetingId}`) || '';
      if (savedPasscode) sessionStorage.removeItem(`cm_room_passcode_${meetingId}`);
    } catch { savedPasscode = ''; }
    try {
      ticketObj = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}/join`, {
        method: 'POST',
        json: savedPasscode ? { passcode: savedPasscode } : {},
      });
      sessionStorage.setItem(`cm_ticket_${meetingId}`, JSON.stringify(ticketObj));
    } catch (err) {
      container.innerHTML = `<div class="card-soft-red"><strong>Cannot join room:</strong> ${esc(err.message)}</div>`;
      return;
    }
  }

  if (!ticketObj) {
    container.innerHTML = `<div class="card"><h2>Room Access Required</h2><p>Please sign in or use a valid invite link to enter this meeting.</p><button class="btn btn-primary" id="rm-signin">Sign In</button></div>`;
    document.getElementById('rm-signin')?.addEventListener('click', () => navigate('/signin'));
    return;
  }

  const data = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}`, {
    headers: { 'x-participant-ticket': ticketObj.ticket },
  });

  let meeting = data.meeting;
  if (ticketObj?.meetingId && ticketObj.meetingId !== meetingId) {
    sessionStorage.setItem(`cm_ticket_${ticketObj.meetingId}`, JSON.stringify(ticketObj));
    meetingId = ticketObj.meetingId;
  }
  let participants = data.participants || [];
  let invites = data.invites || [];
  const iceConfig = data.ice;
  const isHost = Boolean(user && (user.id === meeting.host_id || user.role === 'admin'));
  const getSelfParticipant = () => participants.find((p) => p.id === ticketObj.participantId);
  const isCohost = () => getSelfParticipant()?.role === 'cohost' || ticketObj.role === 'cohost';
  const isPrivileged = () => isHost || isCohost();

  const roomPerms = {
    allowParticipantShare: Boolean(meeting.allow_participant_share),
    allowParticipantRecord: Boolean(meeting.allow_participant_record),
    allowParticipantWhiteboard: Boolean(meeting.allow_participant_whiteboard),
    isLocked: Boolean(meeting.is_locked),
    waitingRoomEnabled: Boolean(meeting.waiting_room_enabled),
  };
  let shieldInfoOpen = false;
  let askUnmuteModal = null;
  let joinChimePlayed = false;
  let directoryUsersCache = null;

  let callingState = null;
  let callingRingTimer = null;
  try {
    const rawCall = sessionStorage.getItem(`cm_calling_peer_${meetingId}`);
    if (rawCall) {
      sessionStorage.removeItem(`cm_calling_peer_${meetingId}`);
      callingState = JSON.parse(rawCall);
    }
  } catch { callingState = null; }

  function stopCallingState() {
    if (callingRingTimer) {
      clearInterval(callingRingTimer);
      callingRingTimer = null;
    }
    callingState = null;
  }

  let autoAvPref = null;
  try {
    const rawAv = sessionStorage.getItem(`cm_auto_av_${meetingId}`);
    if (rawAv) {
      sessionStorage.removeItem(`cm_auto_av_${meetingId}`);
      autoAvPref = JSON.parse(rawAv);
    }
  } catch { autoAvPref = null; }
  const myGrantedPerms = {
    screen_share: false,
    recording: false,
    whiteboard: false,
  };
  let pendingPermRequests = []; // [{ participantId, displayName, permission }]
  let permModalType = null; // null | 'screen_share' | 'recording' | 'whiteboard'
  let wbFullscreen = false;

  const canShareScreen = () => isPrivileged() || roomPerms.allowParticipantShare || myGrantedPerms.screen_share;
  const canRecord = () => isPrivileged() || roomPerms.allowParticipantRecord || myGrantedPerms.recording;
  const canEditWhiteboard = () => isPrivileged() || roomPerms.allowParticipantWhiteboard || myGrantedPerms.whiteboard;

  let localStream = null;
  let screenStream = null;
  let audioEnabled = false;
  let videoEnabled = false;
  let screenSharing = false;
  let avPromptDismissed = false;
  let mediaRecorder = null;
  let recordedChunks = [];
  let recordingStartTime = 0;
  let recordingPausedAt = 0;
  let recordingPausedTotalMs = 0;
  let recordingTimerInterval = null;
  let recordingCompositeTimer = null;
  let syntheticRecordingStream = null;
  let recMenuOpen = false;
  let recCaptureTarget = isHost ? 'cloud' : 'local'; // 'cloud' | 'local'
  let latestLocalRecUrl = '';
  let latestLocalRecName = '';
  let uploadRetryQueue = null;

  let showWhiteboard = sessionStorage.getItem(`cm_open_wb_${meetingId}`) === '1';
  if (showWhiteboard) sessionStorage.removeItem(`cm_open_wb_${meetingId}`);
  let stageFocus = showWhiteboard ? 'whiteboard' : 'auto'; // 'auto' | 'whiteboard' | 'screen' | 'split' | 'cameras'
  let viewLayout = 'gallery'; // 'gallery' | 'speaker'
  let dockMenu = null; // null | 'security' | 'reactions' | 'end'
  let wbSharedBy = null;
  let wbElements = [];
  try {
    wbElements = JSON.parse(data.whiteboard?.elements_json || '[]');
  } catch { wbElements = []; }
  let wbTool = 'pen'; // 'select' | 'pen' | 'highlighter' | 'eraser' | 'rect' | 'ellipse' | 'arrow' | 'line' | 'text' | 'sticky'
  let wbColor = '#155EEF';
  let wbStrokeWidth = 2.5;
  let wbZoom = 1;
  let wbRedoStack = [];
  let wbSelectedId = null;
  let wbDragOffset = null;
  let wbDrawing = false;
  let wbDraftEl = null;

  const peers = new Map(); // participantId -> RTCPeerConnection
  const remoteStreams = new Map(); // participantId -> MediaStream
  const pendingIce = new Map(); // participantId -> RTCIceCandidateInit[]
  const makingOffer = new Map(); // participantId -> boolean
  const ignoreOffer = new Map(); // participantId -> boolean
  const suppressNegotiation = new Map(); // participantId -> boolean
  const peerIceStates = new Map(); // participantId -> string
  const iceRestartTimers = new Map(); // participantId -> timeoutId
  const raisedHands = new Set(); // participantId
  const activeReactions = new Map(); // participantId -> { emoji, timer }
  let audioPlayBlocked = false;
  let natRelayWarning = false;
  const chatMessages = [];
  let activeDrawer = null; // null | 'participants' | 'chat' | 'attendance' | 'invites'
  let unreadChat = 0;
  let roomAttendance = null;

  async function refreshRoomAttendance() {
    if (!user) return;
    try {
      roomAttendance = await apiFetch(`/api/attendance?meetingId=${encodeURIComponent(meeting.id)}`);
    } catch {
      roomAttendance = null;
    }
  }

  const ZOOM_ICONS = {
    shield: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3B82F6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>`,
    micOn: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2"/><path d="M12 19v3M8 22h8"/></svg>`,
    micOff: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M9 5a3 3 0 0 1 6 0v5"/><path d="M12 19v3M8 22h8"/></svg>`,
    camOn: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/><path d="M16 10l5-3v10l-5-3"/></svg>`,
    camOff: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M16 16v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"/><path d="M10.5 5H14a2 2 0 0 1 2 2v3.5"/><path d="M16 10l5-3v10l-3.5-2.1"/></svg>`,
    users: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    chat: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    share: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M12 14V8"/><path d="M9 11l3-3 3 3"/><path d="M8 21h8"/></svg>`,
    wb: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M7 17l-2 4M17 17l2 4M8 10h8"/></svg>`,
    record: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/></svg>`,
    invite: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
    miniMicOn: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#3B82F6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2"/></svg>`,
    miniMicOff: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#F87171" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M9 5a3 3 0 0 1 6 0v5"/><path d="M5 10v2a7 7 0 0 0 12 5"/></svg>`,
    wbSelect: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3l7 17 2.5-6.5L20 11 4 3z"/></svg>`,
    wbPen: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19l7-7 3 3-7 7-4 1 1-4z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>`,
    wbHighlight: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>`,
    wbEraser: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H7L3 16c-.6-.6-.6-1.5 0-2.1l9.9-9.9c.6-.6 1.5-.6 2.1 0l6 6c.6.6.6 1.5 0 2.1L13 20"/></svg>`,
    wbRect: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2"/></svg>`,
    wbEllipse: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/></svg>`,
    wbArrow: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="19" x2="19" y2="5"/><polyline points="10 5 19 5 19 14"/></svg>`,
    wbLine: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="20" x2="20" y2="4"/></svg>`,
    wbText: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>`,
    wbSticky: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3z"/><polyline points="15 3 15 9 21 9"/></svg>`,
    wbUndo: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`,
    wbRedo: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>`,
    settings: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    recPause: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`,
    recResume: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    recStop: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`,
    security: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>`,
    reactions: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>`,
  };

  const SETTINGS_STORAGE_KEY = 'cm_zoom_settings_v1';
  const DEFAULT_ZOOM_SETTINGS = {
    mirrorVideo: true,
    hdVideo: true,
    lowLightBoost: false,
    touchUpLevel: 0,
    showTileNames: true,
    hideNonVideo: false,
    showTimer: true,
    reduceMotion: false,
    muteOnJoin: false,
    noiseSuppression: 'auto',
    autoMicGain: true,
    spacebarUnmute: true,
    virtualBg: 'none',
    recChime: true,
    micDeviceId: '',
    camDeviceId: '',
    speakerDeviceId: '',
  };

  function loadZoomSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_ZOOM_SETTINGS };
      return { ...DEFAULT_ZOOM_SETTINGS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_ZOOM_SETTINGS };
    }
  }

  let zoomSettings = loadZoomSettings();
  let settingsOpen = false;
  let settingsTab = 'general';
  let mediaDevicesState = { audioinput: [], videoinput: [], audiooutput: [] };
  let speakerTestActive = false;
  let speakerTestTimer = null;
  let pushToTalkActive = false;

  function saveZoomSettings(patch = {}) {
    zoomSettings = { ...zoomSettings, ...patch };
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(zoomSettings));
    } catch { /* ignore storage errors */ }
  }

  function getVideoFilterCss() {
    const brightness = 1 + (zoomSettings.lowLightBoost ? 0.16 : 0) + (Number(zoomSettings.touchUpLevel || 0) / 100) * 0.08;
    const contrast = 1 - (Number(zoomSettings.touchUpLevel || 0) / 100) * 0.06;
    const saturate = 1 + (Number(zoomSettings.touchUpLevel || 0) / 100) * 0.08;
    return `brightness(${brightness.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${saturate.toFixed(2)})`;
  }

  async function refreshMediaDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      mediaDevicesState = {
        audioinput: list.filter((d) => d.kind === 'audioinput'),
        videoinput: list.filter((d) => d.kind === 'videoinput'),
        audiooutput: list.filter((d) => d.kind === 'audiooutput'),
      };
    } catch { /* ignore permission-gated enumeration */ }
  }

  function getAudioSinkContainer() {
    let sink = document.getElementById('cm-remote-audio-sink');
    if (!sink) {
      sink = document.createElement('div');
      sink.id = 'cm-remote-audio-sink';
      sink.style.display = 'none';
      document.body.appendChild(sink);
    }
    return sink;
  }

  function syncRemoteAudioElement(remoteId, stream) {
    if (!stream || !stream.getAudioTracks().length) return;
    const sink = getAudioSinkContainer();
    let audioEl = document.getElementById(`cm-remote-audio-${remoteId}`);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.id = `cm-remote-audio-${remoteId}`;
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      sink.appendChild(audioEl);
    }
    if (audioEl.srcObject !== stream) {
      audioEl.srcObject = stream;
    }
    audioEl.volume = 1;
    // Let sender track.enabled drive remote muting rather than DB lag
    audioEl.muted = false;
    if (zoomSettings.speakerDeviceId && typeof audioEl.setSinkId === 'function') {
      audioEl.setSinkId(zoomSettings.speakerDeviceId).catch(() => {});
    }
    const tryPlay = () => {
      const p = audioEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          if (err && err.name === 'NotAllowedError' && !audioPlayBlocked) {
            audioPlayBlocked = true;
            draw();
          }
        });
      }
    };
    audioEl.onloadedmetadata = tryPlay;
    tryPlay();
  }

  function unlockRemoteAudioPlayback() {
    const wasBlocked = audioPlayBlocked;
    audioPlayBlocked = false;
    document.querySelectorAll('#cm-remote-audio-sink audio').forEach((el) => {
      el.muted = false;
      el.volume = 1;
      el.play().catch(() => {});
    });
    document.querySelectorAll('#room-video-grid video, #shared-screen-video').forEach((v) => {
      v.play().catch(() => {});
    });
    if (wasBlocked) draw();
  }

  function applySpeakerSink() {
    if (!zoomSettings.speakerDeviceId) return;
    document.querySelectorAll('#cm-remote-audio-sink audio').forEach((el) => {
      if (typeof el.setSinkId === 'function') {
        el.setSinkId(zoomSettings.speakerDeviceId).catch(() => {});
      }
    });
  }

  function playTestChime(freqA = 523.25, freqB = 659.25) {
    playZoomChime(freqA > 550 ? 'chime' : 'attend');
  }

  function formatElapsed() {
    if (meeting.status !== 'live' || !meeting.started_at) return meeting.status === 'waiting' ? 'Waiting' : 'Ended';
    const sec = Math.max(0, Math.floor((Date.now() - Date.parse(meeting.started_at)) / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  const initialInvite = sessionStorage.getItem(`cm_new_invite_${meetingId}`);
  if (initialInvite) sessionStorage.removeItem(`cm_new_invite_${meetingId}`);

  let latestInviteUrl = initialInvite ? `${window.location.origin}/join/${initialInvite}` : '';

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/signaling?meetingId=${encodeURIComponent(meeting.id)}&ticket=${encodeURIComponent(ticketObj.ticket)}`);
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
  });
  const onRoomPointerUnlock = () => unlockRemoteAudioPlayback();
  container.addEventListener('pointerdown', onRoomPointerUnlock);

  const elapsedInterval = setInterval(() => {
    const el = document.getElementById('zoom-elapsed-timer');
    if (el) el.textContent = formatElapsed();
  }, 1000);

  let audioCtx = null;
  let audioMeterRaf = null;
  let smoothedMicLevel = 0;
  let localSpeaking = false;
  let lastSpokeAt = 0;

  function syncLocalSpeakingDom() {
    const active = Boolean(audioEnabled && localSpeaking);
    document.getElementById('toggle-mic-btn')?.classList.toggle('is-speaking', active);
    document.getElementById('local-zoom-tile')?.classList.toggle('speaking', active);
    document.getElementById(`participant-row-${ticketObj.participantId}`)?.classList.toggle('is-speaking', active);
  }

  function stopAudioMeter() {
    if (audioMeterRaf) {
      cancelAnimationFrame(audioMeterRaf);
      audioMeterRaf = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch { /* ignore */ }
      audioCtx = null;
    }
    smoothedMicLevel = 0;
    localSpeaking = false;
    lastSpokeAt = 0;
    const shell = document.querySelector('.zoom-shell');
    if (shell) shell.style.setProperty('--mic-level', '0');
    const meterFill = document.getElementById('settings-mic-meter-fill');
    if (meterFill) meterFill.style.width = '0%';
    syncLocalSpeakingDom();
  }

  function startAudioMeter() {
    stopAudioMeter();
    if (!audioEnabled || !localStream) return;
    const tracks = localStream.getAudioTracks();
    if (!tracks.length) return;
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return;
    try {
      audioCtx = new AudioContextCtor();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const src = audioCtx.createMediaStreamSource(new MediaStream([tracks[0]]));
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.85;
      src.connect(analyser);
      const timeBins = new Uint8Array(analyser.fftSize);
      const SPEECH_THRESHOLD = 0.022;
      const HANGOVER_MS = 460;

      const tick = () => {
        if (!audioEnabled || !audioCtx) return;
        analyser.getByteTimeDomainData(timeBins);
        let sumSq = 0;
        for (let i = 0; i < timeBins.length; i++) {
          const centered = (timeBins[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / timeBins.length);
        const now = Date.now();
        if (rms >= SPEECH_THRESHOLD) {
          lastSpokeAt = now;
        }
        const speakingNow = (now - lastSpokeAt) < HANGOVER_MS;
        const target = speakingNow ? Math.min(1, Math.max(0.22, rms * 5.2)) : 0;
        const alpha = target > smoothedMicLevel ? 0.28 : 0.12;
        smoothedMicLevel += (target - smoothedMicLevel) * alpha;
        if (smoothedMicLevel < 0.01) smoothedMicLevel = 0;

        const shell = document.querySelector('.zoom-shell');
        if (shell) shell.style.setProperty('--mic-level', smoothedMicLevel.toFixed(3));
        const meterFill = document.getElementById('settings-mic-meter-fill');
        if (meterFill) meterFill.style.width = `${Math.round(smoothedMicLevel * 100)}%`;
        if (speakingNow !== localSpeaking) {
          localSpeaking = speakingNow;
          syncLocalSpeakingDom();
        }
        audioMeterRaf = requestAnimationFrame(tick);
      };
      audioMeterRaf = requestAnimationFrame(tick);
    } catch {
      /* ignore if Web Audio fails */
    }
  }

  function renderAnimatedMic(compact = false) {
    return `<span class="zoom-mic-eq" aria-hidden="true"><i></i><i></i><i></i></span>${compact ? '' : ZOOM_ICONS.miniMicOn}`;
  }

  function onRoomKeyDown(ev) {
    if (ev.key === 'Escape' && settingsOpen) {
      ev.preventDefault();
      settingsOpen = false;
      draw();
      return;
    }
    const tag = ev.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ev.target?.isContentEditable) return;

    if (ev.code === 'Space' && zoomSettings.spacebarUnmute && !ev.repeat && !audioEnabled && localStream) {
      ev.preventDefault();
      pushToTalkActive = true;
      audioEnabled = true;
      localStream.getAudioTracks().forEach((t) => { t.enabled = true; });
      startAudioMeter();
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      draw();
      return;
    }

    if (ev.altKey) {
      const k = ev.key.toLowerCase();
      if (k === 'a') { ev.preventDefault(); document.getElementById('toggle-mic-btn')?.click(); }
      else if (k === 'v') { ev.preventDefault(); document.getElementById('toggle-cam-btn')?.click(); }
      else if (k === 'h') { ev.preventDefault(); container.querySelector('[data-open-drawer="chat"]')?.click(); }
      else if (k === 'u') { ev.preventDefault(); container.querySelector('[data-open-drawer="participants"]')?.click(); }
      else if (k === 'r') {
        ev.preventDefault();
        if (mediaRecorder && mediaRecorder.state !== 'inactive') stopBrowserRecording();
        else startBrowserRecording(isHost ? 'cloud' : 'local');
      }
    }
  }

  function onRoomKeyUp(ev) {
    if (ev.code === 'Space' && pushToTalkActive) {
      ev.preventDefault();
      pushToTalkActive = false;
      audioEnabled = false;
      localStream?.getAudioTracks().forEach((t) => { t.enabled = false; });
      stopAudioMeter();
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      draw();
    }
  }

  window.addEventListener('keydown', onRoomKeyDown);
  window.addEventListener('keyup', onRoomKeyUp);

  function closePeerConnection(remoteId) {
    const timer = iceRestartTimers.get(remoteId);
    if (timer) {
      clearTimeout(timer);
      iceRestartTimers.delete(remoteId);
    }
    const pc = peers.get(remoteId);
    if (pc) {
      try { pc.onnegotiationneeded = null; pc.onicecandidate = null; pc.ontrack = null; pc.close(); } catch { /* ignore */ }
    }
    peers.delete(remoteId);
    pendingIce.delete(remoteId);
    makingOffer.delete(remoteId);
    ignoreOffer.delete(remoteId);
    suppressNegotiation.delete(remoteId);
    peerIceStates.delete(remoteId);
    remoteStreams.delete(remoteId);
    document.getElementById(`cm-remote-audio-${remoteId}`)?.remove();
    natRelayWarning = [...peerIceStates.values()].some((s) => s === 'failed');
  }

  function cleanupRoom() {
    clearInterval(elapsedInterval);
    stopCallingState();
    if (speakerTestTimer) clearTimeout(speakerTestTimer);
    if (recordingCompositeTimer) clearInterval(recordingCompositeTimer);
    if (recordingTimerInterval) clearInterval(recordingTimerInterval);
    if (latestLocalRecUrl) {
      try { URL.revokeObjectURL(latestLocalRecUrl); } catch { /* ignore */ }
      latestLocalRecUrl = '';
    }
    for (const r of activeReactions.values()) {
      if (r.timer) clearTimeout(r.timer);
    }
    activeReactions.clear();
    raisedHands.clear();
    window.removeEventListener('keydown', onRoomKeyDown);
    window.removeEventListener('keyup', onRoomKeyUp);
    container.removeEventListener('pointerdown', onRoomPointerUnlock);
    stopAudioMeter();
    try { ws.close(); } catch { /* ignore */ }
    for (const id of [...peers.keys()]) closePeerConnection(id);
    document.getElementById('cm-remote-audio-sink')?.remove();
    syntheticRecordingStream?.getTracks().forEach((t) => t.stop());
    localStream?.getTracks().forEach((t) => t.stop());
    screenStream?.getTracks().forEach((t) => t.stop());
    if (window.__cmRoomCleanup === cleanupRoom) window.__cmRoomCleanup = null;
  }
  window.__cmRoomCleanup = cleanupRoom;

  async function flushPendingIce(remoteId, pc) {
    const queued = pendingIce.get(remoteId);
    if (!queued || queued.length === 0 || !pc.remoteDescription) return;
    pendingIce.set(remoteId, []);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch { /* ignore late/invalid candidate */ }
    }
  }

  async function negotiateWithPeer(remoteId, pc) {
    if (!pc || pc.signalingState !== 'stable' || makingOffer.get(remoteId)) return;
    try {
      makingOffer.set(remoteId, true);
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      if (ws.readyState === WebSocket.OPEN && pc.localDescription) {
        ws.send(JSON.stringify({ type: 'offer', targetParticipantId: remoteId, payload: pc.localDescription }));
      }
    } catch {
      /* ignore transient negotiation error */
    } finally {
      makingOffer.set(remoteId, false);
    }
  }

  function createPeerConnection(remoteId, initTransceivers = true) {
    if (peers.has(remoteId)) return peers.get(remoteId);
    const pc = new RTCPeerConnection({
      iceServers: iceConfig.iceServers,
      iceCandidatePoolSize: 4,
    });
    pendingIce.set(remoteId, []);
    makingOffer.set(remoteId, false);
    ignoreOffer.set(remoteId, false);
    suppressNegotiation.set(remoteId, false);
    peerIceStates.set(remoteId, 'new');

    if (initTransceivers) {
      const localAudio = localStream?.getAudioTracks()?.[0] || null;
      const activeVideo = (screenSharing && screenStream?.getVideoTracks()?.[0]) || localStream?.getVideoTracks()?.[0] || null;
      const videoOwner = (screenSharing && screenStream) ? screenStream : localStream;
      if (localAudio) {
        const sA = pc.addTrack(localAudio, localStream);
        optimizeSenderEncoding(sA, 'audio', false);
      } else {
        try { pc.addTransceiver('audio', { direction: 'sendrecv' }); } catch { /* ignore */ }
      }
      if (activeVideo) {
        const sV = pc.addTrack(activeVideo, videoOwner);
        optimizeSenderEncoding(sV, 'video', Boolean(screenSharing));
      } else {
        try { pc.addTransceiver('video', { direction: 'sendrecv' }); } catch { /* ignore */ }
      }
    }

    pc.onnegotiationneeded = () => {
      if (suppressNegotiation.get(remoteId)) return;
      negotiateWithPeer(remoteId, pc);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ice_candidate', targetParticipantId: remoteId, payload: ev.candidate }));
      }
    };

    const handleStateChange = () => {
      const state = pc.iceConnectionState || pc.connectionState || 'new';
      peerIceStates.set(remoteId, state);
      const prevTimer = iceRestartTimers.get(remoteId);
      if (prevTimer) {
        clearTimeout(prevTimer);
        iceRestartTimers.delete(remoteId);
      }
      if (state === 'failed') {
        natRelayWarning = !iceConfig.mediaStatus?.turnConfigured;
        if (typeof pc.restartIce === 'function') {
          try { pc.restartIce(); } catch { /* ignore */ }
        }
        negotiateWithPeer(remoteId, pc);
        draw();
      } else if (state === 'disconnected') {
        const t = setTimeout(() => {
          if (peers.get(remoteId) === pc && pc.iceConnectionState === 'disconnected') {
            try { pc.restartIce?.(); } catch { /* ignore */ }
            negotiateWithPeer(remoteId, pc);
          }
        }, 2800);
        iceRestartTimers.set(remoteId, t);
        renderVideoGrid();
      } else if (state === 'connected' || state === 'completed') {
        const wasWarn = natRelayWarning;
        natRelayWarning = [...peerIceStates.values()].some((s) => s === 'failed');
        if (wasWarn && !natRelayWarning) draw();
        else renderVideoGrid();
      } else {
        renderVideoGrid();
      }
    };

    pc.oniceconnectionstatechange = handleStateChange;
    pc.onconnectionstatechange = handleStateChange;

    pc.ontrack = (ev) => {
      let rStream = remoteStreams.get(remoteId);
      if (!rStream) {
        rStream = new MediaStream();
        remoteStreams.set(remoteId, rStream);
      }
      if (ev.track) {
        rStream.getTracks()
          .filter((t) => t.kind === ev.track.kind && t.id !== ev.track.id)
          .forEach((old) => rStream.removeTrack(old));
        if (!rStream.getTracks().some((t) => t.id === ev.track.id)) {
          rStream.addTrack(ev.track);
        }
        if (ev.track.kind === 'audio') {
          syncRemoteAudioElement(remoteId, rStream);
        }
        ev.track.onunmute = () => {
          if (ev.track.kind === 'audio') syncRemoteAudioElement(remoteId, rStream);
          renderVideoGrid();
        };
        ev.track.onmute = () => {
          renderVideoGrid();
        };
        ev.track.onended = () => {
          rStream.removeTrack(ev.track);
          renderVideoGrid();
        };
      }
      renderVideoGrid();
    };

    peers.set(remoteId, pc);
    return pc;
  }

  ws.onmessage = async (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'welcome' && Array.isArray(msg.peers)) {
      for (const peer of msg.peers) {
        if (!peer.participantId || peer.participantId === ticketObj.participantId) continue;
        const pc = createPeerConnection(peer.participantId, true);
        await negotiateWithPeer(peer.participantId, pc);
      }
    } else if (msg.type === 'peer_online' && msg.participantId && msg.participantId !== ticketObj.participantId) {
      if (callingState) stopCallingState();
      const existing = peers.get(msg.participantId);
      if (existing && (existing.iceConnectionState === 'failed' || existing.iceConnectionState === 'closed' || existing.connectionState === 'failed')) {
        closePeerConnection(msg.participantId);
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      }
      await refreshRoomData();
      const hasWaiting = participants.some((p) => p.status === 'waiting');
      playZoomChime(hasWaiting && isPrivileged() ? 'doorbell' : 'join');
    } else if (msg.type === 'call_response' && msg.userId !== user?.id) {
      stopCallingState();
      const statusTxt = msg.status === 'accepted' ? 'answered and is joining the call…' : msg.status === 'declined' ? 'cut / declined the call.' : 'is busy right now.';
      showToast(`${msg.userName || 'Recipient'} ${statusTxt}`, msg.status === 'declined' ? 'error' : 'info');
      draw();
    } else if (msg.type === 'offer') {
      try {
        const remoteId = msg.fromParticipantId;
        if (!remoteId || remoteId === ticketObj.participantId) return;
        const isNewPc = !peers.has(remoteId);
        const pc = createPeerConnection(remoteId, false);
        const polite = String(ticketObj.participantId) < String(remoteId);
        const offerCollision = makingOffer.get(remoteId) || pc.signalingState !== 'stable';
        const shouldIgnore = !polite && offerCollision;
        ignoreOffer.set(remoteId, shouldIgnore);
        if (shouldIgnore) return;

        suppressNegotiation.set(remoteId, true);
        try {
          if (offerCollision) {
            try { await pc.setLocalDescription({ type: 'rollback' }); } catch { /* ignore */ }
          }
          await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
          await flushPendingIce(remoteId, pc);

          // Attach any active local tracks onto the matched transceivers cleanly (no duplicate m-lines)
          const localAudio = localStream?.getAudioTracks()?.[0] || null;
          const activeVideo = (screenSharing && screenStream?.getVideoTracks()?.[0]) || localStream?.getVideoTracks()?.[0] || null;
          const videoOwner = (screenSharing && screenStream) ? screenStream : localStream;
          if (isNewPc || localAudio || activeVideo) {
            if (localAudio) await attachLocalTrackToPeer(pc, localAudio, localStream);
            if (activeVideo) await attachLocalTrackToPeer(pc, activeVideo, videoOwner);
          }

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (ws.readyState === WebSocket.OPEN && pc.localDescription) {
            ws.send(JSON.stringify({ type: 'answer', targetParticipantId: remoteId, payload: pc.localDescription }));
          }
        } finally {
          suppressNegotiation.set(remoteId, false);
        }
      } catch { /* ignore signaling glare */ }
    } else if (msg.type === 'answer') {
      try {
        const remoteId = msg.fromParticipantId;
        const pc = peers.get(remoteId);
        if (pc && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(msg.payload));
          await flushPendingIce(remoteId, pc);
        }
      } catch { /* ignore duplicate answer */ }
    } else if (msg.type === 'ice_candidate') {
      try {
        const remoteId = msg.fromParticipantId;
        const pc = peers.get(remoteId);
        if (!pc || !msg.payload) return;
        if (pc.remoteDescription && pc.remoteDescription.type) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.payload));
        } else {
          const list = pendingIce.get(remoteId) || [];
          list.push(msg.payload);
          pendingIce.set(remoteId, list);
        }
      } catch { /* ignore out-of-order ICE */ }
    } else if (msg.type === 'peer_offline') {
      closePeerConnection(msg.participantId);
      raisedHands.delete(msg.participantId);
      playZoomChime('leave');
      renderVideoGrid();
    } else if (msg.type === 'meeting_started') {
      meeting.status = 'live';
      showToast('Host has started the meeting!');
      draw();
    } else if (msg.type === 'meeting_ended') {
      meeting.status = 'ended';
      meeting.is_recording = 0;
      showToast('The host has ended this meeting.', 'error');
      cleanupRoom();
      draw();
    } else if (msg.type === 'recording_state') {
      meeting.is_recording = msg.active ? 1 : 0;
      if (msg.active) {
        showToast('Recording started. Notice displayed to all participants.');
      } else {
        showToast('Recording stopped.');
      }
      draw();
    } else if (msg.type === 'host_participant_action') {
      const selfMuteNow = () => {
        audioEnabled = false;
        stopAudioMeter();
        localStream?.getAudioTracks().forEach((t) => { t.enabled = false; });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'media_state', audioEnabled: false, videoEnabled, screenSharing }));
        }
      };

      if (msg.action === 'admit_all' && ticketObj.status === 'waiting') {
        ticketObj.status = 'admitted';
        playZoomChime('join');
        showToast('You have been admitted from the waiting room!');
      } else if (msg.action === 'mute_all' && !isPrivileged()) {
        selfMuteNow();
        showToast(`${msg.byDisplayName || 'Host'} muted all participants.`);
      } else if (msg.action === 'lower_all_hands') {
        raisedHands.clear();
        showToast(`${msg.byDisplayName || 'Host'} lowered all raised hands.`);
      } else if (msg.action === 'ask_unmute' && (msg.participantId === ticketObj.participantId || (msg.participantId === '__all__' && !isPrivileged()))) {
        if (!audioEnabled) {
          askUnmuteModal = { byDisplayName: msg.byDisplayName || 'Host' };
          playZoomChime('chime');
        }
      } else if (msg.participantId === ticketObj.participantId) {
        if (msg.action === 'admit') {
          ticketObj.status = 'admitted';
          playZoomChime('join');
          showToast('You have been admitted from the waiting room!');
        } else if (msg.action === 'mute') {
          selfMuteNow();
          showToast('Host muted your microphone.');
        } else if (msg.action === 'make_cohost') {
          ticketObj.role = 'cohost';
          showToast('You were promoted to Co-Host! You can now share, record, and manage room permissions.');
        } else if (msg.action === 'revoke_cohost') {
          ticketObj.role = 'learner';
          showToast('Your Co-Host role was removed by the Host.');
        } else if (msg.action === 'remove') {
          showToast('You were removed from the meeting by the host.', 'error');
          cleanupRoom();
          navigate(user ? '/app/meetings' : '/');
          return;
        }
      }
      await refreshRoomData();
    } else if (msg.type === 'permission_request') {
      if (isPrivileged() && msg.fromParticipantId && msg.permission) {
        const exists = pendingPermRequests.some((r) => r.participantId === msg.fromParticipantId && r.permission === msg.permission);
        if (!exists) {
          pendingPermRequests.push({
            participantId: msg.fromParticipantId,
            displayName: msg.fromDisplayName || 'Participant',
            permission: msg.permission,
          });
          showToast(`${msg.fromDisplayName || 'A participant'} requested permission to ${msg.permission.replace('_', ' ')}.`);
          draw();
        }
      }
    } else if (msg.type === 'permission_response') {
      if (msg.targetParticipantId === ticketObj.participantId && msg.permission) {
        myGrantedPerms[msg.permission] = Boolean(msg.granted);
        showToast(
          msg.granted
            ? `${msg.byDisplayName || 'Host'} granted your ${msg.permission.replace('_', ' ')} permission!`
            : `${msg.byDisplayName || 'Host'} declined your ${msg.permission.replace('_', ' ')} request.`,
          msg.granted ? 'success' : 'error'
        );
        draw();
      }
    } else if (msg.type === 'room_permissions') {
      roomPerms.allowParticipantShare = Boolean(msg.allowParticipantShare);
      roomPerms.allowParticipantRecord = Boolean(msg.allowParticipantRecord);
      roomPerms.allowParticipantWhiteboard = Boolean(msg.allowParticipantWhiteboard);
      if (msg.isLocked !== undefined) {
        roomPerms.isLocked = Boolean(msg.isLocked);
        meeting.is_locked = roomPerms.isLocked ? 1 : 0;
      }
      if (msg.waitingRoomEnabled !== undefined) {
        roomPerms.waitingRoomEnabled = Boolean(msg.waitingRoomEnabled);
        meeting.waiting_room_enabled = roomPerms.waitingRoomEnabled ? 1 : 0;
      }
      showToast(`${msg.byDisplayName || 'Host'} updated room security.`);
      draw();
    } else if (msg.type === 'participant_joined') {
      await refreshRoomData();
    } else if (msg.type === 'media_state') {
      const targetP = participants.find((p) => p.id === msg.participantId);
      if (targetP) {
        const shareChanged = Boolean(targetP.screen_sharing) !== Boolean(msg.screenSharing);
        targetP.audio_enabled = msg.audioEnabled ? 1 : 0;
        targetP.video_enabled = msg.videoEnabled ? 1 : 0;
        targetP.screen_sharing = msg.screenSharing ? 1 : 0;
        const remoteAudioEl = document.getElementById(`cm-remote-audio-${targetP.id}`);
        if (remoteAudioEl) {
          remoteAudioEl.muted = false;
          remoteAudioEl.volume = 1;
          remoteAudioEl.play().catch(() => {});
        }
        if (shareChanged) {
          draw();
        } else {
          renderVideoGrid();
          const rowEl = document.getElementById(`participant-row-${targetP.id}`);
          if (rowEl) {
            rowEl.classList.toggle('is-speaking', Boolean(targetP.audio_enabled));
          }
        }
      } else {
        await refreshRoomData();
      }
    } else if (msg.type === 'meeting_reaction') {
      if (typeof msg.handRaised === 'boolean' && msg.participantId) {
        if (msg.handRaised) raisedHands.add(msg.participantId);
        else raisedHands.delete(msg.participantId);
        if (msg.handRaised && msg.participantId !== ticketObj.participantId) {
          showToast(`${msg.displayName || 'Participant'} raised their hand ✋`);
        }
      }
      if (msg.emoji && msg.participantId) {
        const prev = activeReactions.get(msg.participantId);
        if (prev?.timer) clearTimeout(prev.timer);
        const timer = setTimeout(() => {
          activeReactions.delete(msg.participantId);
          renderVideoGrid();
        }, 3500);
        activeReactions.set(msg.participantId, { emoji: msg.emoji, timer });
      }
      renderVideoGrid();
    } else if (msg.type === 'attendance_updated') {
      if (activeDrawer === 'attendance') {
        await refreshRoomAttendance();
        draw();
      }
    } else if (msg.type === 'meeting_chat') {
      chatMessages.push(msg);
      if (activeDrawer !== 'chat') unreadChat += 1;
      renderChatFeed();
      const chatBadge = document.getElementById('dock-chat-badge');
      if (chatBadge) {
        chatBadge.textContent = String(unreadChat);
        chatBadge.style.display = unreadChat > 0 ? 'inline-block' : 'none';
      }
    } else if (msg.type === 'whiteboard_sync' && Array.isArray(msg.elements)) {
      if (msg.fromParticipantId !== ticketObj.participantId) {
        wbElements = msg.elements;
        redrawMeetingWb();
      }
    } else if (msg.type === 'whiteboard_share') {
      if (msg.fromParticipantId !== ticketObj.participantId) {
        showWhiteboard = Boolean(msg.active);
        wbSharedBy = msg.active ? (msg.presenterName || 'Presenter') : null;
        if (msg.active) stageFocus = screenSharing ? 'split' : 'whiteboard';
        showToast(msg.active ? `${wbSharedBy} shared the Whiteboard on the meeting screen.` : 'Whiteboard sharing ended.');
        draw();
      }
    }
  };

  function getWbBounds(el) {
    if (el.type === 'rect' || el.type === 'ellipse' || el.type === 'sticky') {
      const x = Math.min(el.x, el.x + el.w);
      const y = Math.min(el.y, el.y + el.h);
      return { x, y, w: Math.max(12, Math.abs(el.w)), h: Math.max(12, Math.abs(el.h)) };
    }
    if (el.type === 'arrow' || el.type === 'line') {
      const x = Math.min(el.x1, el.x2);
      const y = Math.min(el.y1, el.y2);
      return { x: x - 6, y: y - 6, w: Math.max(16, Math.abs(el.x2 - el.x1) + 12), h: Math.max(16, Math.abs(el.y2 - el.y1) + 12) };
    }
    if ((el.type === 'pen' || el.type === 'highlighter') && Array.isArray(el.points) && el.points.length) {
      let minX = el.points[0].x, maxX = minX, minY = el.points[0].y, maxY = minY;
      for (const p of el.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: minX - 6, y: minY - 6, w: Math.max(14, maxX - minX + 12), h: Math.max(14, maxY - minY + 12) };
    }
    if (el.type === 'text') {
      const approxW = Math.max(40, (el.text || '').length * 8.5);
      return { x: el.x - 4, y: el.y - 18, w: approxW + 8, h: 24 };
    }
    return { x: 0, y: 0, w: 0, h: 0 };
  }

  function hitTestWbElement(pt) {
    for (let i = wbElements.length - 1; i >= 0; i--) {
      const b = getWbBounds(wbElements[i]);
      if (pt.x >= b.x - 6 && pt.x <= b.x + b.w + 6 && pt.y >= b.y - 6 && pt.y <= b.y + b.h + 6) {
        return wbElements[i];
      }
    }
    return null;
  }

  function moveWbElement(el, dx, dy) {
    if (el.type === 'rect' || el.type === 'ellipse' || el.type === 'sticky' || el.type === 'text') {
      el.x += dx;
      el.y += dy;
    } else if (el.type === 'arrow' || el.type === 'line') {
      el.x1 += dx; el.y1 += dy;
      el.x2 += dx; el.y2 += dy;
    } else if ((el.type === 'pen' || el.type === 'highlighter') && Array.isArray(el.points)) {
      for (const p of el.points) { p.x += dx; p.y += dy; }
    }
  }

  function redrawMeetingWb() {
    const canvas = document.getElementById('mtg-wb-canvas');
    if (!canvas) return;
    const c2d = canvas.getContext('2d');
    c2d.clearRect(0, 0, canvas.width, canvas.height);
    c2d.fillStyle = '#FFFFFF';
    c2d.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle Zoom Whiteboard dot grid
    c2d.fillStyle = '#E2E8F0';
    for (let gx = 20; gx < canvas.width; gx += 24) {
      for (let gy = 20; gy < canvas.height; gy += 24) {
        c2d.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    const list = wbDraftEl ? [...wbElements, wbDraftEl] : wbElements;
    for (const el of list) {
      c2d.save();
      c2d.strokeStyle = el.color || '#0B0B0F';
      c2d.fillStyle = el.color || '#0B0B0F';
      c2d.lineCap = 'round';
      c2d.lineJoin = 'round';
      c2d.lineWidth = el.width || 2.5;

      if (el.type === 'rect') {
        c2d.strokeRect(el.x, el.y, el.w, el.h);
        if (el.text) {
          c2d.font = '600 13px sans-serif';
          c2d.fillText(el.text, el.x + 12, el.y + Math.max(24, el.h / 2));
        }
      } else if (el.type === 'ellipse') {
        const cx = el.x + el.w / 2;
        const cy = el.y + el.h / 2;
        c2d.beginPath();
        c2d.ellipse(cx, cy, Math.max(2, Math.abs(el.w / 2)), Math.max(2, Math.abs(el.h / 2)), 0, 0, Math.PI * 2);
        c2d.stroke();
      } else if (el.type === 'line') {
        c2d.beginPath();
        c2d.moveTo(el.x1, el.y1);
        c2d.lineTo(el.x2, el.y2);
        c2d.stroke();
      } else if (el.type === 'arrow') {
        c2d.beginPath();
        c2d.moveTo(el.x1, el.y1);
        c2d.lineTo(el.x2, el.y2);
        c2d.stroke();
        const angle = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
        c2d.beginPath();
        c2d.moveTo(el.x2, el.y2);
        c2d.lineTo(el.x2 - 11 * Math.cos(angle - Math.PI / 6), el.y2 - 11 * Math.sin(angle - Math.PI / 6));
        c2d.lineTo(el.x2 - 11 * Math.cos(angle + Math.PI / 6), el.y2 - 11 * Math.sin(angle + Math.PI / 6));
        c2d.closePath();
        c2d.fill();
      } else if ((el.type === 'pen' || el.type === 'highlighter') && Array.isArray(el.points) && el.points.length > 1) {
        if (el.type === 'highlighter') {
          c2d.globalAlpha = 0.34;
          c2d.lineWidth = (el.width || 3) * 4.5;
        }
        c2d.beginPath();
        c2d.moveTo(el.points[0].x, el.points[0].y);
        for (let i = 1; i < el.points.length; i++) c2d.lineTo(el.points[i].x, el.points[i].y);
        c2d.stroke();
      } else if (el.type === 'sticky') {
        const w = el.w || 168;
        const h = el.h || 112;
        c2d.fillStyle = el.bg || '#EAF2FF';
        c2d.strokeStyle = '#155EEF';
        c2d.lineWidth = 1.5;
        c2d.shadowColor = 'rgba(15, 23, 42, 0.14)';
        c2d.shadowBlur = 10;
        c2d.shadowOffsetY = 4;
        c2d.beginPath();
        c2d.roundRect(el.x, el.y, w, h, 8);
        c2d.fill();
        c2d.shadowBlur = 0;
        c2d.stroke();
        c2d.fillStyle = '#78350F';
        c2d.font = '600 13px sans-serif';
        const words = String(el.text || '').split(/\s+/);
        let line = '';
        let ly = el.y + 24;
        for (const word of words) {
          const test = line ? `${line} ${word}` : word;
          if (c2d.measureText(test).width > w - 20 && line) {
            c2d.fillText(line, el.x + 10, ly);
            line = word;
            ly += 18;
            if (ly > el.y + h - 10) break;
          } else {
            line = test;
          }
        }
        if (line && ly <= el.y + h - 8) c2d.fillText(line, el.x + 10, ly);
      } else if (el.type === 'text') {
        c2d.font = '700 15px sans-serif';
        c2d.fillText(el.text || '', el.x, el.y);
      }

      if (wbSelectedId && el.id === wbSelectedId) {
        const b = getWbBounds(el);
        c2d.strokeStyle = '#155EEF';
        c2d.lineWidth = 1.5;
        c2d.setLineDash([5, 4]);
        c2d.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
      }
      c2d.restore();
    }
  }

  async function saveMeetingWb() {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'whiteboard_sync', elements: wbElements }));
    }
    try {
      await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/whiteboard`, {
        method: 'PUT',
        headers: { 'x-participant-ticket': ticketObj.ticket },
        json: { elements: wbElements },
      });
    } catch { /* ignore transient error */ }
  }

  async function refreshRoomData() {
    try {
      const latest = await apiFetch(`/api/meetings/${encodeURIComponent(meetingId)}`, {
        headers: { 'x-participant-ticket': ticketObj.ticket },
      });
      meeting = latest.meeting;
      participants = latest.participants;
      invites = latest.invites;
      draw();
    } catch { /* ignore */ }
  }

  function buildTileBadges(participantId, iceState) {
    const hand = raisedHands.has(participantId) ? `<span class="zoom-hand-pill">✋ Raised</span>` : '';
    const react = activeReactions.get(participantId)?.emoji ? `<span class="zoom-react-float">${esc(activeReactions.get(participantId).emoji)}</span>` : '';
    let conn = '';
    if (iceState && iceState !== 'new') {
      if (iceState === 'connected' || iceState === 'completed') {
        conn = `<span class="zoom-conn-pill ok">Connected</span>`;
      } else if (iceState === 'failed') {
        conn = `<span class="zoom-conn-pill warn">NAT Blocked</span>`;
      } else if (iceState === 'checking' || iceState === 'disconnected') {
        conn = `<span class="zoom-conn-pill">Connecting…</span>`;
      }
    }
    if (!hand && !react && !conn) return '';
    return `<div class="zoom-tile-badge-top">${hand}${react}${conn}</div>`;
  }

  function renderVideoGrid() {
    const grid = document.getElementById('room-video-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const initials = (name) => String(name || 'U').split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

    const makeLocalTile = () => {
      const localTile = document.createElement('div');
      localTile.id = 'local-zoom-tile';
      localTile.className = `zoom-tile zoom-bg-${zoomSettings.virtualBg || 'none'} ${audioEnabled && localSpeaking ? 'speaking' : ''}`;
      if (localStream && videoEnabled && localStream.getVideoTracks().some((t) => t.readyState === 'live')) {
        const vid = document.createElement('video');
        vid.autoplay = true;
        vid.muted = true;
        vid.playsInline = true;
        vid.srcObject = localStream;
        vid.style.transform = zoomSettings.mirrorVideo ? 'scaleX(-1)' : 'none';
        vid.style.filter = getVideoFilterCss();
        vid.onloadedmetadata = () => vid.play().catch(() => {});
        localTile.appendChild(vid);
        vid.play().catch(() => {});
      } else {
        const avUrl = ctx.user?.avatar_url;
        localTile.innerHTML = `
          <div style="text-align:center;position:relative;z-index:1;">
            <div class="zoom-tile-avatar" style="background:var(--cm-blue);overflow:hidden;">${avUrl ? `<img class="cm-av-img" src="${esc(avUrl)}" alt="${esc(ticketObj.displayName)}" />` : esc(initials(ticketObj.displayName))}</div>
            <div style="margin-top:8px;font-size:12px;color:#CBD5E1;">${screenSharing ? 'Presenting Screen' : 'Camera off'}</div>
          </div>
        `;
      }
      const topBadges = buildTileBadges(ticketObj.participantId, null);
      if (topBadges) localTile.insertAdjacentHTML('beforeend', topBadges);
      const lbl = document.createElement('div');
      lbl.className = 'zoom-tile-label';
      lbl.innerHTML = `${audioEnabled ? renderAnimatedMic() : ZOOM_ICONS.miniMicOff}<span class="name-txt">${esc(ticketObj.displayName)} (You)</span>`;
      localTile.appendChild(lbl);
      return localTile;
    };

    const makeRemoteTile = (p) => {
      const stream = remoteStreams.get(p.id);
      const iceState = peerIceStates.get(p.id) || (peers.has(p.id) ? peers.get(p.id).iceConnectionState : null);
      const tile = document.createElement('div');
      tile.className = `zoom-tile ${p.audio_enabled ? 'speaking' : ''}`;
      const liveVidTracks = stream ? stream.getVideoTracks().filter((t) => t.readyState === 'live' && t.enabled) : [];
      const hasActiveVideo = Boolean(liveVidTracks.length && (p.video_enabled || p.screen_sharing));
      if (hasActiveVideo) {
        const vid = document.createElement('video');
        vid.autoplay = true;
        vid.muted = true; // Audio plays uninterrupted from dedicated #cm-remote-audio-sink
        vid.playsInline = true;
        vid.srcObject = stream;
        vid.onloadedmetadata = () => vid.play().catch(() => {});
        tile.appendChild(vid);
        vid.play().catch(() => {});
      } else {
        const avBg = p.role === 'host' ? '#155EEF' : p.role === 'cohost' ? '#334155' : '#262936';
        const statusTxt = iceState === 'failed'
          ? 'Media blocked (no TURN)'
          : stream?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted)
            ? 'Audio Live'
            : (iceState === 'connected' || iceState === 'completed')
              ? 'Camera off · Connected'
              : (peers.has(p.id) ? 'Connecting media…' : 'Joined');
        tile.innerHTML = `
          <div style="text-align:center;">
            <div class="zoom-tile-avatar" style="background:${avBg};overflow:hidden;">${p.avatar_url ? `<img class="cm-av-img" src="${esc(p.avatar_url)}" alt="${esc(p.display_name)}" />` : esc(initials(p.display_name))}</div>
            <div style="margin-top:8px;font-size:12px;color:#CBD5E1;">${statusTxt}</div>
          </div>
        `;
      }
      const topBadges = buildTileBadges(p.id, iceState);
      if (topBadges) tile.insertAdjacentHTML('beforeend', topBadges);
      const pLbl = document.createElement('div');
      pLbl.className = 'zoom-tile-label';
      pLbl.innerHTML = `${p.audio_enabled ? renderAnimatedMic() : ZOOM_ICONS.miniMicOff}<span class="name-txt">${esc(p.display_name)} (${esc(p.role)})</span>`;
      tile.appendChild(pLbl);
      return tile;
    };

    const remoteVisible = participants.filter((p) => {
      if (p.id === ticketObj.participantId || p.status === 'waiting' || p.status === 'removed') return false;
      const stream = remoteStreams.get(p.id);
      if (zoomSettings.hideNonVideo && !stream && !p.video_enabled && !p.screen_sharing) return false;
      return true;
    });

    const isSpeakerMode = viewLayout === 'speaker' && !grid.classList.contains('filmstrip') && remoteVisible.length > 0;
    grid.classList.toggle('speaker-layout', isSpeakerMode);

    if (isSpeakerMode) {
      const featuredRemote =
        remoteVisible.find((p) => p.audio_enabled)
        || remoteVisible.find((p) => p.video_enabled)
        || remoteVisible.find((p) => p.role === 'host')
        || remoteVisible[0];
      const stripPeers = remoteVisible.filter((p) => p.id !== featuredRemote.id);

      const mainWrap = document.createElement('div');
      mainWrap.className = 'zoom-speaker-main';
      mainWrap.appendChild(makeRemoteTile(featuredRemote));

      const stripWrap = document.createElement('div');
      stripWrap.className = 'zoom-speaker-strip';
      stripWrap.appendChild(makeLocalTile());
      stripPeers.forEach((p) => stripWrap.appendChild(makeRemoteTile(p)));

      grid.appendChild(stripWrap);
      grid.appendChild(mainWrap);
    } else {
      grid.appendChild(makeLocalTile());
      remoteVisible.forEach((p) => grid.appendChild(makeRemoteTile(p)));
    }

    // Bind Settings modal preview video if open
    const previewVid = document.getElementById('settings-cam-preview');
    if (previewVid && localStream && videoEnabled && localStream.getVideoTracks().length) {
      previewVid.srcObject = localStream;
      previewVid.style.transform = zoomSettings.mirrorVideo ? 'scaleX(-1)' : 'none';
      previewVid.style.filter = getVideoFilterCss();
      previewVid.play().catch(() => {});
    }

    // Bind Shared Screen Stage video if present
    const sharedVid = document.getElementById('shared-screen-video');
    if (sharedVid) {
      const remoteSharer = participants.find((p) => p.id !== ticketObj.participantId && p.screen_sharing && remoteStreams.get(p.id));
      const activeScreenStream = screenStream || (remoteSharer ? remoteStreams.get(remoteSharer.id) : null);
      if (activeScreenStream) {
        if (sharedVid.srcObject !== activeScreenStream) sharedVid.srcObject = activeScreenStream;
        sharedVid.play().catch(() => {});
      }
    }
    applySpeakerSink();
  }

  function renderChatFeed() {
    const feed = document.getElementById('room-chat-feed');
    if (!feed) return;
    feed.innerHTML = chatMessages.length === 0
      ? `<div style="text-align:center;padding:24px 12px;font-size:13px;color:#9CA4B5;">No chat messages yet. Send a message to everyone in the room.</div>`
      : chatMessages.map((m) => `
        <div class="zoom-chat-bubble">
          <div style="font-size:11.5px;font-weight:700;color:#93C5FD;margin-bottom:2px;">${esc(m.displayName)}</div>
          <div style="color:#E5E9F0;">${esc(m.body)}</div>
        </div>
      `).join('');
    feed.scrollTop = feed.scrollHeight;
  }

  function buildAudioConstraint(forCapture = true) {
    if (!forCapture) return false;
    const base = {
      echoCancellation: true,
      noiseSuppression: zoomSettings.noiseSuppression !== 'low',
      autoGainControl: Boolean(zoomSettings.autoMicGain),
      channelCount: 1,
      sampleRate: 48000,
    };
    if (zoomSettings.micDeviceId) base.deviceId = { exact: zoomSettings.micDeviceId };
    return base;
  }

  function buildVideoConstraint(forCapture = false) {
    if (!forCapture) return false;
    const base = zoomSettings.hdVideo
      ? { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 }, facingMode: 'user' }
      : { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 }, facingMode: 'user' };
    if (zoomSettings.camDeviceId) base.deviceId = { exact: zoomSettings.camDeviceId };
    return base;
  }

  function optimizeSenderEncoding(sender, kind, isScreen = false) {
    if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') return;
    try {
      const params = sender.getParameters();
      if (!Array.isArray(params.encodings) || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      if (kind === 'video') {
        params.degradationPreference = isScreen ? 'maintain-resolution' : 'maintain-framerate';
        params.encodings[0].maxBitrate = isScreen ? 2_500_000 : (zoomSettings.hdVideo ? 1_500_000 : 750_000);
        params.encodings[0].maxFramerate = 30;
      } else if (kind === 'audio') {
        params.encodings[0].maxBitrate = 64_000;
      }
      sender.setParameters(params).catch(() => {});
    } catch { /* ignore browsers that disallow bitrate tuning */ }
  }

  async function syncAudioConstraintsOnTrack() {
    const track = localStream?.getAudioTracks()?.[0];
    if (!track?.applyConstraints) return;
    try {
      await track.applyConstraints({
        echoCancellation: true,
        noiseSuppression: zoomSettings.noiseSuppression !== 'low',
        autoGainControl: Boolean(zoomSettings.autoMicGain),
      });
    } catch { /* ignore unsupported constraint */ }
  }

  async function switchActiveDevice(kind, deviceId) {
    if (!navigator.mediaDevices?.getUserMedia || !localStream) return;
    try {
      const constraints = kind === 'audioinput'
        ? { audio: deviceId ? { deviceId: { exact: deviceId }, ...buildAudioConstraint(true) } : buildAudioConstraint(true), video: false }
        : { audio: false, video: deviceId ? { deviceId: { exact: deviceId }, ...(zoomSettings.hdVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 640 }, height: { ideal: 360 } }) } : buildVideoConstraint(true) };
      const fresh = await navigator.mediaDevices.getUserMedia(constraints);
      const trackKind = kind === 'audioinput' ? 'audio' : 'video';
      const newTrack = trackKind === 'audio' ? fresh.getAudioTracks()[0] : fresh.getVideoTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = trackKind === 'audio' ? audioEnabled : videoEnabled;

      localStream.getTracks().filter((t) => t.kind === trackKind).forEach((oldTrack) => {
        localStream.removeTrack(oldTrack);
        oldTrack.stop();
      });
      localStream.addTrack(newTrack);
      for (const pc of peers.values()) {
        await attachLocalTrackToPeer(pc, newTrack, localStream);
      }
      if (trackKind === 'audio' && audioEnabled) startAudioMeter();
      draw();
    } catch (err) {
      showToast(`Unable to switch device: ${err.message}`, 'error');
    }
  }

  async function attachLocalTrackToPeer(pc, track, stream) {
    if (!track) return false;
    const matchingTr = pc.getTransceivers().find(
      (tr) => tr.sender?.track?.kind === track.kind || tr.receiver?.track?.kind === track.kind
    );
    const sender = matchingTr?.sender || pc.getSenders().find((s) => s.track?.kind === track.kind);
    if (sender) {
      const hadNullSender = !sender.track;
      await sender.replaceTrack(track);
      if (stream && typeof sender.setStreams === 'function') {
        try { sender.setStreams(stream); } catch { /* ignore */ }
      }
      if (matchingTr && (matchingTr.direction === 'recvonly' || matchingTr.direction === 'inactive')) {
        matchingTr.direction = 'sendrecv';
      }
      optimizeSenderEncoding(sender, track.kind, Boolean(track.kind === 'video' && screenSharing));
      return hadNullSender || Boolean(matchingTr && matchingTr.currentDirection !== 'sendrecv' && matchingTr.currentDirection !== 'sendonly');
    }
    const added = pc.addTrack(track, stream);
    optimizeSenderEncoding(added, track.kind, Boolean(track.kind === 'video' && screenSharing));
    return true;
  }

  async function syncAllPeersMediaTracks() {
    if (!localStream) return;
    for (const [remoteId, pc] of peers.entries()) {
      let needsOffer = false;
      for (const track of localStream.getTracks()) {
        if (track.kind === 'video' && screenSharing && screenStream?.getVideoTracks().length) continue;
        const changed = await attachLocalTrackToPeer(pc, track, localStream);
        if (changed) needsOffer = true;
      }
      if (needsOffer && pc.signalingState === 'stable') {
        await negotiateWithPeer(remoteId, pc);
      }
    }
  }

  async function tryAcquireSingleKind(kind) {
    const primary = kind === 'audio'
      ? { audio: buildAudioConstraint(true), video: false }
      : { audio: false, video: buildVideoConstraint(true) };
    try {
      const s = await navigator.mediaDevices.getUserMedia(primary);
      return kind === 'audio' ? s.getAudioTracks()[0] : s.getVideoTracks()[0];
    } catch {
      // Clear stale deviceId and fall back to browser default device
      if (kind === 'audio' && zoomSettings.micDeviceId) saveZoomSettings({ micDeviceId: '' });
      if (kind === 'video' && zoomSettings.camDeviceId) saveZoomSettings({ camDeviceId: '' });
      try {
        const s2 = await navigator.mediaDevices.getUserMedia(kind === 'audio' ? { audio: true } : { video: true });
        return kind === 'audio' ? s2.getAudioTracks()[0] : s2.getVideoTracks()[0];
      } catch {
        return null;
      }
    }
  }

  async function requestMedia(wantAudio, wantVideo) {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Browser mediaDevices API is unavailable in this context.');
      }
      if (!localStream) localStream = new MediaStream();

      const needAudio = Boolean(wantAudio) && !localStream.getAudioTracks().some((t) => t.readyState === 'live');
      const needVideo = Boolean(wantVideo) && !localStream.getVideoTracks().some((t) => t.readyState === 'live');

      let failedKinds = [];
      if (needAudio && needVideo) {
        try {
          const combined = await navigator.mediaDevices.getUserMedia({
            audio: buildAudioConstraint(true),
            video: buildVideoConstraint(true),
          });
          combined.getAudioTracks().forEach((t) => localStream.addTrack(t));
          combined.getVideoTracks().forEach((t) => localStream.addTrack(t));
        } catch {
          const aTrack = await tryAcquireSingleKind('audio');
          if (aTrack) localStream.addTrack(aTrack);
          else failedKinds.push('microphone');
          const vTrack = await tryAcquireSingleKind('video');
          if (vTrack) localStream.addTrack(vTrack);
          else failedKinds.push('camera');
        }
      } else {
        if (needAudio) {
          const aTrack = await tryAcquireSingleKind('audio');
          if (aTrack) localStream.addTrack(aTrack);
          else failedKinds.push('microphone');
        }
        if (needVideo) {
          const vTrack = await tryAcquireSingleKind('video');
          if (vTrack) localStream.addTrack(vTrack);
          else failedKinds.push('camera');
        }
      }

      await refreshMediaDevices();
      const hasLiveAudio = localStream.getAudioTracks().some((t) => t.readyState === 'live');
      const hasLiveVideo = localStream.getVideoTracks().some((t) => t.readyState === 'live');
      audioEnabled = Boolean(wantAudio && hasLiveAudio);
      videoEnabled = Boolean(wantVideo && hasLiveVideo);
      localStream.getAudioTracks().forEach((t) => { t.enabled = audioEnabled; });
      localStream.getVideoTracks().forEach((t) => { t.enabled = videoEnabled; });

      for (const [remoteId, pc] of peers.entries()) {
        let needsOffer = false;
        for (const track of localStream.getTracks()) {
          if (track.kind === 'video' && screenSharing && screenStream?.getVideoTracks().length) continue;
          const changed = await attachLocalTrackToPeer(pc, track, localStream);
          if (changed) needsOffer = true;
        }
        if (needsOffer && pc.signalingState === 'stable') {
          await negotiateWithPeer(remoteId, pc);
        }
      }

      unlockRemoteAudioPlayback();
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      if (audioEnabled) startAudioMeter();
      else stopAudioMeter();
      avPromptDismissed = true;

      if (failedKinds.length && !hasLiveAudio && !hasLiveVideo) {
        showToast('Microphone & camera blocked or unavailable. Joined in listen-only mode.', 'error');
      } else if (failedKinds.length) {
        showToast(`Could not access ${failedKinds.join(' & ')} — continuing with available media.`, 'error');
      }
      draw();
    } catch (err) {
      showToast(`Media access unavailable: ${err.message}. Joined in listen-only mode.`, 'error');
      avPromptDismissed = true;
      draw();
    }
  }

  async function uploadRecordingBlob(blob, title) {
    const chunkSize = 512 * 1024;
    const totalChunks = Math.max(1, Math.ceil(blob.size / chunkSize));
    const durationSeconds = Math.max(1, Math.round((Date.now() - recordingStartTime) / 1000));
    const statusBox = document.getElementById('rec-upload-status');
    const progBar = document.getElementById('rec-upload-bar');
    if (statusBox) statusBox.style.display = 'block';

    const init = await apiFetch('/api/recordings/init', {
      method: 'POST',
      json: {
        meetingId: meeting.id,
        title,
        mimeType: blob.type || 'video/webm',
        totalChunks,
        captureMode: iceConfig.mediaStatus.serverRecordingConfigured ? 'server_sfu' : 'browser_fallback',
      },
    });

    const uploadFrom = async (startIdx) => {
      for (let i = startIdx; i < totalChunks; i++) {
        const slice = blob.slice(i * chunkSize, (i + 1) * chunkSize);
        const buf = await slice.arrayBuffer();
        try {
          await apiFetch(`/api/recordings/${encodeURIComponent(init.recordingId)}/chunk?index=${i}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: buf,
          });
          if (progBar) progBar.value = Math.round(((i + 1) / totalChunks) * 100);
        } catch (err) {
          uploadRetryQueue = () => uploadFrom(i);
          showToast(`Upload interrupted at chunk ${i + 1}/${totalChunks}. Click Retry Upload to resume.`, 'error');
          draw();
          return;
        }
      }
      await apiFetch(`/api/recordings/${encodeURIComponent(init.recordingId)}/complete`, {
        method: 'POST',
        json: { totalChunks, durationSeconds },
      });
      uploadRetryQueue = null;
      showToast('Recording saved securely to private storage!');
      await refreshRoomData();
    };

    await uploadFrom(0);
  }

  function formatRecDuration() {
    if (!recordingStartTime) return '00:00';
    const pausedMs = recordingPausedTotalMs + (recordingPausedAt ? (Date.now() - recordingPausedAt) : 0);
    const sec = Math.max(0, Math.floor((Date.now() - recordingStartTime - pausedMs) / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function createRoomRecordingStream() {
    if (screenStream) return screenStream;
    if (localStream && videoEnabled && localStream.getVideoTracks().length) return localStream;

    // High-clarity 720p composited room canvas when camera/screen isn't shared
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const c2d = canvas.getContext('2d');
    const renderFrame = () => {
      c2d.fillStyle = '#090C14';
      c2d.fillRect(0, 0, 1280, 720);
      c2d.fillStyle = '#111622';
      c2d.fillRect(36, 36, 1208, 648);
      c2d.strokeStyle = '#273248';
      c2d.lineWidth = 3;
      c2d.strokeRect(36, 36, 1208, 648);

      // Header bar
      c2d.fillStyle = '#EF4444';
      c2d.beginPath();
      c2d.arc(82, 88, 10, 0, Math.PI * 2);
      c2d.fill();
      c2d.fillStyle = '#F8FAFC';
      c2d.font = 'bold 28px sans-serif';
      c2d.fillText(`${meeting.title} · ${meeting.room_code}`, 108, 97);
      c2d.fillStyle = '#CBD5E1';
      c2d.font = '20px sans-serif';
      c2d.fillText(`${formatRecDuration()} · ${participants.filter((p) => p.status !== 'removed').length} participants`, 108, 134);

      // High-clarity avatar tiles snapshot
      const activeList = participants.filter((p) => p.status !== 'removed').slice(0, 4);
      activeList.forEach((p, idx) => {
        const x = 84 + idx * 284;
        const y = 216;
        c2d.fillStyle = '#161D2C';
        c2d.fillRect(x, y, 256, 300);
        c2d.strokeStyle = '#273248';
        c2d.lineWidth = 2;
        c2d.strokeRect(x, y, 256, 300);
        c2d.fillStyle = p.id === ticketObj.participantId ? '#2563EB' : '#1E293B';
        c2d.beginPath();
        c2d.arc(x + 128, y + 116, 48, 0, Math.PI * 2);
        c2d.fill();
        c2d.fillStyle = '#FFFFFF';
        c2d.font = 'bold 30px sans-serif';
        const init = String(p.display_name || 'U').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
        c2d.textAlign = 'center';
        c2d.fillText(init, x + 128, y + 127);
        c2d.font = '22px sans-serif';
        c2d.fillStyle = '#F1F5F9';
        c2d.fillText(String(p.display_name || '').slice(0, 16), x + 128, y + 236);
        c2d.textAlign = 'left';
      });
    };
    renderFrame();
    if (recordingCompositeTimer) clearInterval(recordingCompositeTimer);
    recordingCompositeTimer = setInterval(renderFrame, 100);

    const stream = canvas.captureStream(15);
    if (localStream) {
      localStream.getAudioTracks().forEach((t) => {
        try { stream.addTrack(t); } catch { /* ignore */ }
      });
    }
    syntheticRecordingStream = stream;
    return stream;
  }

  async function startBrowserRecording(mode = isHost ? 'cloud' : 'local', consentConfirmed = false) {
    recMenuOpen = false;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') return;
    const useCloud = mode === 'cloud' && isHost;
    recCaptureTarget = useCloud ? 'cloud' : 'local';

    if (useCloud && meeting.recording_consent_required && !consentConfirmed) {
      document.getElementById('rec-consent-modal')?.remove();
      const modal = document.createElement('div');
      modal.id = 'rec-consent-modal';
      modal.className = 'zoom-settings-backdrop';
      modal.innerHTML = `
        <div class="modal-card" style="max-width:440px;background:#141620;color:#fff;border:1px solid #262A3A;border-radius:18px;" role="dialog" aria-modal="true">
          <span class="badge badge-red">RECORDING NOTICE</span>
          <h2 style="margin:10px 0 8px;font-size:19px;color:#fff;">Start Cloud Recording?</h2>
          <p style="margin:0 0 18px;font-size:13.5px;color:#AEB6C4;">All participants will see a visible red REC banner and consent prompt while recording is active.</p>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="rec-consent-cancel">Cancel</button>
            <button type="button" class="btn btn-danger btn-sm" id="rec-consent-confirm">Start Recording</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      modal.querySelector('#rec-consent-cancel')?.addEventListener('click', () => { modal.remove(); draw(); });
      modal.querySelector('#rec-consent-confirm')?.addEventListener('click', () => { modal.remove(); startBrowserRecording(mode, true); });
      return;
    }
    try {
      const captureStream = createRoomRecordingStream();
      recordedChunks = [];
      const preferredTypes = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
      const chosenMime = preferredTypes.find((t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t));
      try {
        mediaRecorder = new MediaRecorder(captureStream, {
          ...(chosenMime ? { mimeType: chosenMime } : {}),
          videoBitsPerSecond: 2_500_000,
          audioBitsPerSecond: 128_000,
        });
      } catch {
        mediaRecorder = new MediaRecorder(captureStream);
      }
      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
      };
      const targetMode = recCaptureTarget;
      mediaRecorder.onstop = async () => {
        if (recordingCompositeTimer) {
          clearInterval(recordingCompositeTimer);
          recordingCompositeTimer = null;
        }
        syntheticRecordingStream?.getTracks().forEach((t) => {
          if (!localStream?.getTracks().includes(t) && !screenStream?.getTracks().includes(t)) t.stop();
        });
        syntheticRecordingStream = null;

        const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'video/webm' });
        if (targetMode === 'cloud' && isHost) {
          await uploadRecordingBlob(blob, `${meeting.title} (${new Date().toLocaleTimeString()})`);
        } else {
          if (latestLocalRecUrl) {
            try { URL.revokeObjectURL(latestLocalRecUrl); } catch { /* ignore */ }
          }
          latestLocalRecUrl = URL.createObjectURL(blob);
          latestLocalRecName = `${meeting.room_code || 'meeting'}-recording-${Date.now()}.webm`;
          const a = document.createElement('a');
          a.href = latestLocalRecUrl;
          a.download = latestLocalRecName;
          a.click();
          showToast('Local recording saved! Download link is ready in the room bar.');
          draw();
        }
      };

      recordingStartTime = Date.now();
      recordingPausedAt = 0;
      recordingPausedTotalMs = 0;
      mediaRecorder.start(1000);

      if (recordingTimerInterval) clearInterval(recordingTimerInterval);
      recordingTimerInterval = setInterval(() => {
        const el = document.getElementById('zoom-rec-elapsed');
        if (el) el.textContent = formatRecDuration();
      }, 500);

      if (useCloud) {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/recording-state`, {
          method: 'POST',
          json: { active: true },
        });
        meeting.is_recording = 1;
      }
      if (zoomSettings.recChime) playTestChime(587.33, 783.99);
      draw();
    } catch (err) {
      showToast(`Unable to start recording: ${err.message}`, 'error');
      draw();
    }
  }

  function togglePauseRecording() {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    try {
      if (mediaRecorder.state === 'recording' && typeof mediaRecorder.pause === 'function') {
        mediaRecorder.pause();
        recordingPausedAt = Date.now();
        showToast('Recording paused.');
      } else if (mediaRecorder.state === 'paused' && typeof mediaRecorder.resume === 'function') {
        if (recordingPausedAt) recordingPausedTotalMs += (Date.now() - recordingPausedAt);
        recordingPausedAt = 0;
        mediaRecorder.resume();
        showToast('Recording resumed.');
      }
      draw();
    } catch (err) {
      showToast(`Pause/Resume unavailable: ${err.message}`, 'error');
    }
  }

  async function stopBrowserRecording() {
    if (recordingTimerInterval) {
      clearInterval(recordingTimerInterval);
      recordingTimerInterval = null;
    }
    const wasCloud = recCaptureTarget === 'cloud' && isHost;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    recordingStartTime = 0;
    recordingPausedAt = 0;
    recordingPausedTotalMs = 0;
    if (wasCloud) {
      try {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/recording-state`, {
          method: 'POST',
          json: { active: false },
        });
      } catch { /* ignore */ }
      meeting.is_recording = 0;
    }
    if (zoomSettings.recChime) playTestChime(659.25, 440);
    draw();
  }

  function renderSettingsModal() {
    const tabs = [
      { id: 'general', label: 'General', icon: ZOOM_ICONS.settings },
      { id: 'video', label: 'Video', icon: ZOOM_ICONS.camOn },
      { id: 'audio', label: 'Audio', icon: ZOOM_ICONS.micOn },
      { id: 'background', label: 'Background', icon: ZOOM_ICONS.wb },
      { id: 'recording', label: 'Recording', icon: ZOOM_ICONS.record },
      { id: 'shortcuts', label: 'Shortcuts', icon: ZOOM_ICONS.shield },
    ];
    const initials = String(ticketObj.displayName || 'U').split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
    const camOpts = mediaDevicesState.videoinput.length
      ? mediaDevicesState.videoinput.map((d, idx) => `<option value="${esc(d.deviceId)}" ${zoomSettings.camDeviceId === d.deviceId ? 'selected' : ''}>${esc(d.label || `Camera ${idx + 1}`)}</option>`).join('')
      : `<option value="">System Default Camera</option>`;
    const micOpts = mediaDevicesState.audioinput.length
      ? mediaDevicesState.audioinput.map((d, idx) => `<option value="${esc(d.deviceId)}" ${zoomSettings.micDeviceId === d.deviceId ? 'selected' : ''}>${esc(d.label || `Microphone ${idx + 1}`)}</option>`).join('')
      : `<option value="">System Default Microphone</option>`;
    const spkOpts = mediaDevicesState.audiooutput.length
      ? mediaDevicesState.audiooutput.map((d, idx) => `<option value="${esc(d.deviceId)}" ${zoomSettings.speakerDeviceId === d.deviceId ? 'selected' : ''}>${esc(d.label || `Speaker ${idx + 1}`)}</option>`).join('')
      : `<option value="">System Default Speaker</option>`;

    const toggleRow = (key, title, sub = '') => `
      <label class="zoom-setting-row">
        <div>
          <span class="zoom-setting-label">${title}</span>
          ${sub ? `<span class="zoom-setting-sub">${sub}</span>` : ''}
        </div>
        <span class="zoom-switch">
          <input type="checkbox" data-setting-toggle="${key}" ${zoomSettings[key] ? 'checked' : ''} />
          <span class="zoom-switch-slider"></span>
        </span>
      </label>
    `;

    const bgPresets = [
      { id: 'none', name: 'None', swatch: '#171923' },
      { id: 'blur', name: 'Soft Blur', swatch: 'linear-gradient(135deg,#1e293b,#334155)' },
      { id: 'studio', name: 'Celestial Blue', swatch: 'linear-gradient(135deg,#0B1224,#155EEF)' },
      { id: 'cosmos', name: 'Crimson Aurora', swatch: 'linear-gradient(135deg,#110D18,#D62828)' },
      { id: 'campus', name: 'Red & Blue Split', swatch: 'linear-gradient(135deg,#155EEF,#D62828)' },
    ];

    let panelBody = '';
    if (settingsTab === 'general') {
      panelBody = `
        <h3 class="zoom-settings-h">General</h3>
        <div class="zoom-settings-group">
          ${toggleRow('mirrorVideo', 'Mirror my video', 'Flip your self-view horizontally like a mirror')}
          ${toggleRow('showTileNames', 'Always display participant names on tiles', 'Show name badges at the bottom-left corner')}
          ${toggleRow('hideNonVideo', 'Hide non-video participants', 'Keep Gallery View focused on active cameras')}
          ${toggleRow('showTimer', 'Show my connected time', 'Display live session duration in the meeting bar')}
          ${toggleRow('muteOnJoin', 'Mute microphone when joining a meeting', 'Keep mic muted until you click Unmute')}
          ${toggleRow('reduceMotion', 'Reduce animations', 'Soften speaking halo pulses and drawer slide transitions')}
        </div>
      `;
    } else if (settingsTab === 'video') {
      panelBody = `
        <h3 class="zoom-settings-h">Video</h3>
        <div class="zoom-settings-preview-box zoom-bg-${esc(zoomSettings.virtualBg)}">
          ${localStream && videoEnabled && localStream.getVideoTracks().length
            ? `<video id="settings-cam-preview" autoplay muted playsinline></video>`
            : `<div class="zoom-settings-preview-empty"><div class="zoom-tile-avatar" style="background:var(--cm-blue);">${esc(initials)}</div><span>${videoEnabled ? 'Camera ready' : 'Camera is currently off'}</span></div>`}
          <span class="zoom-preview-badge">${zoomSettings.hdVideo ? '720p HD' : '360p SD'}${zoomSettings.mirrorVideo ? ' · Mirrored' : ''}</span>
        </div>
        <div class="zoom-settings-field">
          <label for="settings-cam-select">Camera</label>
          <select id="settings-cam-select" class="zoom-settings-select">${camOpts}</select>
        </div>
        <div class="zoom-settings-group">
          ${toggleRow('hdVideo', 'HD video (720p)', 'Request crisp 1280×720 capture resolution')}
          ${toggleRow('mirrorVideo', 'Mirror my video', 'Mirror self-view without affecting remote participants')}
          ${toggleRow('lowLightBoost', 'Adjust for low light', 'Apply gentle brightness lift to camera video')}
          <div class="zoom-setting-row">
            <div>
              <span class="zoom-setting-label">Touch up my appearance</span>
              <span class="zoom-setting-sub">Soften contrast and warm skin tones (${Number(zoomSettings.touchUpLevel || 0)}%)</span>
            </div>
            <input type="range" id="settings-touchup-range" min="0" max="100" step="5" value="${Number(zoomSettings.touchUpLevel || 0)}" class="zoom-settings-range" />
          </div>
        </div>
      `;
    } else if (settingsTab === 'audio') {
      panelBody = `
        <h3 class="zoom-settings-h">Audio</h3>
        <div class="zoom-settings-field">
          <label for="settings-spk-select">Speaker</label>
          <div class="zoom-settings-inline-row">
            <select id="settings-spk-select" class="zoom-settings-select">${spkOpts}</select>
            <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;white-space:nowrap;" id="settings-test-spk">${speakerTestActive ? 'Playing…' : 'Test Speaker'}</button>
          </div>
          <div class="zoom-meter-track"><div class="zoom-meter-fill ${speakerTestActive ? 'testing' : ''}"></div></div>
        </div>
        <div class="zoom-settings-field">
          <label for="settings-mic-select">Microphone</label>
          <div class="zoom-settings-inline-row">
            <select id="settings-mic-select" class="zoom-settings-select">${micOpts}</select>
            <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;white-space:nowrap;" id="settings-refresh-devices">Refresh</button>
          </div>
          <div class="zoom-meter-row">
            <span>Input Level</span>
            <div class="zoom-meter-track" style="flex:1;"><div id="settings-mic-meter-fill" class="zoom-meter-fill" style="width:${audioEnabled ? Math.round(smoothedMicLevel * 100) : 0}%;"></div></div>
          </div>
        </div>
        <div class="zoom-settings-group">
          ${toggleRow('autoMicGain', 'Automatically adjust microphone volume', 'Normalize voice input level via WebRTC AGC')}
          ${toggleRow('spacebarUnmute', 'Press and hold Spacebar to temporarily unmute', 'Quick push-to-talk while muted')}
          <div class="zoom-setting-row">
            <div>
              <span class="zoom-setting-label">Suppress background noise</span>
              <span class="zoom-setting-sub">Filter keyboard clicks and fan noise</span>
            </div>
            <div class="zoom-seg-group" role="radiogroup" aria-label="Noise suppression level">
              ${['auto', 'low', 'medium', 'high'].map((lvl) => `
                <button type="button" class="zoom-seg-btn ${zoomSettings.noiseSuppression === lvl ? 'active' : ''}" data-noise-lvl="${lvl}">${lvl[0].toUpperCase() + lvl.slice(1)}</button>
              `).join('')}
            </div>
          </div>
        </div>
      `;
    } else if (settingsTab === 'background') {
      panelBody = `
        <h3 class="zoom-settings-h">Background &amp; Effects</h3>
        <div class="zoom-settings-preview-box zoom-bg-${esc(zoomSettings.virtualBg)}">
          ${localStream && videoEnabled && localStream.getVideoTracks().length
            ? `<video id="settings-cam-preview" autoplay muted playsinline></video>`
            : `<div class="zoom-settings-preview-empty"><div class="zoom-tile-avatar" style="background:var(--cm-blue);">${esc(initials)}</div><span>Preview: ${esc(bgPresets.find((b) => b.id === zoomSettings.virtualBg)?.name || 'None')}</span></div>`}
        </div>
        <div class="zoom-bg-grid">
          ${bgPresets.map((bg) => `
            <button type="button" class="zoom-bg-card ${zoomSettings.virtualBg === bg.id ? 'active' : ''}" data-bg-preset="${bg.id}">
              <span class="zoom-bg-swatch" style="background:${bg.swatch};"></span>
              <span>${bg.name}</span>
            </button>
          `).join('')}
        </div>
      `;
    } else if (settingsTab === 'recording') {
      panelBody = `
        <h3 class="zoom-settings-h">Recording</h3>
        <div class="zoom-settings-group">
          ${toggleRow('recChime', 'Play chime when recording starts or stops', 'Audible local alert tone for host capture')}
          <div class="zoom-setting-row">
            <div>
              <span class="zoom-setting-label">Storage Destination</span>
              <span class="zoom-setting-sub">Encrypted chunks uploaded directly to Celestial Private Storage</span>
            </div>
            <span class="badge badge-blue">${iceConfig.mediaStatus.serverRecordingConfigured ? 'Server SFU' : 'Browser Fallback'}</span>
          </div>
          <div class="zoom-setting-row">
            <div>
              <span class="zoom-setting-label">Participant Consent Prompt</span>
              <span class="zoom-setting-sub">${meeting.recording_consent_required ? 'Required by room host policy' : 'Informational banner only'}</span>
            </div>
            <span class="badge ${meeting.recording_consent_required ? 'badge-blue' : 'badge-neutral'}">${meeting.recording_consent_required ? 'Required' : 'Optional'}</span>
          </div>
        </div>
      `;
    } else {
      panelBody = `
        <h3 class="zoom-settings-h">Keyboard Shortcuts</h3>
        <div class="zoom-shortcuts-list">
          ${[
            ['Space (hold)', 'Temporarily unmute mic (Push-to-Talk)'],
            ['Alt + A', 'Mute / Unmute audio'],
            ['Alt + V', 'Start / Stop video'],
            ['Alt + U', 'Open / Close Participants panel'],
            ['Alt + H', 'Open / Close In-Meeting Chat'],
            ['Alt + R', 'Start / Stop Recording'],
            ['Esc', 'Close active Settings dialog'],
          ].map(([keys, desc]) => `
            <div class="zoom-shortcut-row">
              <span>${desc}</span>
              <kbd class="zoom-kbd">${keys}</kbd>
            </div>
          `).join('')}
        </div>
      `;
    }

    return `
      <div class="zoom-settings-backdrop" id="zoom-settings-backdrop" role="dialog" aria-modal="true" aria-labelledby="zoom-settings-title">
        <div class="zoom-settings-modal">
          <header class="zoom-settings-header">
            <div style="display:flex;align-items:center;gap:8px;">
              ${ZOOM_ICONS.settings}
              <h2 id="zoom-settings-title" style="margin:0;font-size:15px;font-weight:700;color:#fff;">Settings</h2>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" style="color:#9CA4B5;" id="zoom-settings-close" aria-label="Close settings">✕</button>
          </header>
          <div class="zoom-settings-body">
            <nav class="zoom-settings-nav" aria-label="Settings categories">
              ${tabs.map((t) => `
                <button type="button" class="zoom-settings-nav-btn ${settingsTab === t.id ? 'active' : ''}" data-settings-tab="${t.id}">
                  ${t.icon}
                  <span>${t.label}</span>
                </button>
              `).join('')}
            </nav>
            <div class="zoom-settings-pane">
              ${panelBody}
            </div>
          </div>
          <footer class="zoom-settings-footer">
            <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="zoom-settings-reset">Reset to Defaults</button>
            <button type="button" class="btn btn-primary btn-sm" id="zoom-settings-done">Done</button>
          </footer>
        </div>
      </div>
    `;
  }

  function draw() {
    const waitingState = !isPrivileged() && ((meeting.status === 'waiting' && !meeting.allow_join_before_host) || ticketObj.status === 'waiting');
    const remoteSharer = participants.find((p) => p.id !== ticketObj.participantId && p.screen_sharing);
    const hasScreenShare = Boolean(screenSharing && screenStream) || Boolean(remoteSharer);
    const hasShareContent = showWhiteboard || hasScreenShare;

    let effectiveStage = stageFocus;
    if (effectiveStage === 'auto') {
      if (hasScreenShare && showWhiteboard) effectiveStage = 'split';
      else if (hasScreenShare) effectiveStage = 'screen';
      else if (showWhiteboard) effectiveStage = 'whiteboard';
      else effectiveStage = 'cameras';
    }
    if (effectiveStage === 'screen' && !hasScreenShare) effectiveStage = showWhiteboard ? 'whiteboard' : 'cameras';
    if (effectiveStage === 'whiteboard' && !showWhiteboard) effectiveStage = hasScreenShare ? 'screen' : 'cameras';
    if (effectiveStage === 'split' && !(hasScreenShare && showWhiteboard)) {
      effectiveStage = hasScreenShare ? 'screen' : showWhiteboard ? 'whiteboard' : 'cameras';
    }
    const stageShowsShare = effectiveStage !== 'cameras' && hasShareContent;
    const renderScreenPanel = effectiveStage === 'screen' || effectiveStage === 'split';
    const renderWbPanel = effectiveStage === 'whiteboard' || effectiveStage === 'split';

    const activeParticipantsCount = participants.filter((p) => p.status !== 'removed').length;
    const isRecorderActive = Boolean(mediaRecorder && (mediaRecorder.state === 'recording' || mediaRecorder.state === 'paused'));
    const isRecorderPaused = Boolean(mediaRecorder && mediaRecorder.state === 'paused');

    container.innerHTML = `
      <div class="zoom-shell ${zoomSettings.showTileNames ? '' : 'hide-tile-names'} ${zoomSettings.reduceMotion ? 'zoom-reduced-motion' : ''}">
        <header class="zoom-topbar">
          <div class="zoom-topbar-left" style="position:relative;">
            <button type="button" class="btn btn-ghost btn-sm" id="zoom-shield-btn" title="Meeting Info &amp; Security" style="padding:3px 6px;display:inline-flex;align-items:center;" aria-label="Meeting Info">${ZOOM_ICONS.shield}</button>
            <span class="badge ${meeting.status === 'live' ? 'badge-red' : 'badge-blue'}">
              ${meeting.status === 'live' ? '<span class="pulse-dot"></span> LIVE' : esc(meeting.status.toUpperCase())}
            </span>
            <h1 class="zoom-room-title" title="${esc(meeting.title)}">${esc(meeting.title)}</h1>
            <button type="button" class="zoom-code-chip" id="zoom-copy-code" title="Copy room code">${esc(meeting.room_code)}</button>
            <span class="zoom-timer-pill" id="zoom-elapsed-timer" style="display:${zoomSettings.showTimer ? 'inline-block' : 'none'};">${esc(formatElapsed())}</span>
            ${roomPerms.isLocked ? `<span class="badge badge-red" title="Meeting is locked by Host">🔒 LOCKED</span>` : ''}
            ${(meeting.is_recording || isRecorderActive) ? `
              <span class="badge badge-red">
                <span class="pulse-dot"></span> ${isRecorderPaused ? 'PAUSED' : 'REC'}
              </span>
            ` : ''}
            ${shieldInfoOpen ? `
              <div id="zoom-info-popover" style="position:absolute;top:40px;left:0;z-index:80;width:320px;background:#141620;border:1px solid #2A2E3F;border-radius:14px;padding:14px;box-shadow:0 18px 40px rgba(0,0,0,0.45);color:#fff;font-size:12.5px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                  <strong style="font-size:14px;">${esc(meeting.title)}</strong>
                  <button type="button" class="btn btn-ghost btn-sm" style="color:#9CA4B5;padding:2px 6px;" id="close-shield-info">✕</button>
                </div>
                <div style="display:grid;gap:6px;color:#CFD5E2;margin-bottom:10px;">
                  <div><strong>Meeting ID:</strong> <code>${esc(meeting.room_code)}</code></div>
                  <div><strong>Host:</strong> ${esc(meeting.host_name)}</div>
                  ${meeting.passcode ? `<div><strong>Passcode:</strong> <code>${esc(meeting.passcode)}</code></div>` : ''}
                  <div><strong>Audio:</strong> ${esc(String(meeting.audio_mode || 'both').toUpperCase())} · <strong>Auto-Attendance:</strong> <span style="color:#93C5FD;">Active</span></div>
                </div>
                <button type="button" class="btn btn-primary btn-sm" style="width:100%;" id="shield-copy-link">Copy Join Link</button>
              </div>
            ` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            ${hasShareContent ? `
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                ${hasScreenShare ? `<button type="button" class="call-btn ${effectiveStage === 'screen' ? 'active-blue' : ''}" data-stage-view="screen">Shared Screen</button>` : ''}
                ${showWhiteboard ? `<button type="button" class="call-btn ${effectiveStage === 'whiteboard' ? 'active-blue' : ''}" data-stage-view="whiteboard">Whiteboard</button>` : ''}
                ${hasScreenShare && showWhiteboard ? `<button type="button" class="call-btn ${effectiveStage === 'split' ? 'active-blue' : ''}" data-stage-view="split">Split</button>` : ''}
                <button type="button" class="call-btn ${effectiveStage === 'cameras' ? 'active-blue' : ''}" data-stage-view="cameras">Gallery View</button>
              </div>
            ` : `
              <div class="zoom-view-seg" role="group" aria-label="Video layout view">
                <button type="button" class="${viewLayout === 'speaker' ? 'active' : ''}" data-zoom-layout="speaker">Speaker</button>
                <button type="button" class="${viewLayout === 'gallery' ? 'active' : ''}" data-zoom-layout="gallery">Gallery</button>
              </div>
            `}
            ${isHost && meeting.status === 'waiting' ? `<button type="button" class="btn btn-primary btn-sm" id="host-start-btn">Start Meeting</button>` : ''}
            ${!hasShareContent ? `
              <span class="zoom-host-meta" title="Media Transport">
                ${iceConfig.mediaStatus.sfuConfigured ? `SFU (${esc(iceConfig.mediaStatus.sfuProvider)})` : 'Host: ' + esc(meeting.host_name)}
              </span>
            ` : ''}
          </div>
        </header>

        <div class="zoom-body">
          <section class="zoom-stage-col" id="room-meeting-screen">
            ${isRecorderActive ? `
              <div class="zoom-rec-hud ${isRecorderPaused ? 'is-paused' : ''}" id="zoom-rec-hud" role="status" aria-label="Active recording controls">
                <span class="zoom-rec-dot"></span>
                <span class="zoom-rec-status-txt">${isRecorderPaused ? 'Paused' : 'Recording…'}</span>
                <span class="zoom-rec-dest-chip">${recCaptureTarget === 'cloud' ? 'Cloud' : 'Local'}</span>
                <span class="zoom-rec-elapsed" id="zoom-rec-elapsed">${formatRecDuration()}</span>
                <div class="zoom-rec-hud-actions">
                  <button type="button" class="zoom-rec-hud-btn" id="hud-rec-pause-btn" title="${isRecorderPaused ? 'Resume recording' : 'Pause recording'}" aria-label="${isRecorderPaused ? 'Resume recording' : 'Pause recording'}">
                    ${isRecorderPaused ? ZOOM_ICONS.recResume : ZOOM_ICONS.recPause}
                  </button>
                  <button type="button" class="zoom-rec-hud-btn stop" id="hud-rec-stop-btn" title="Stop recording" aria-label="Stop recording">
                    ${ZOOM_ICONS.recStop}
                  </button>
                </div>
              </div>
            ` : ''}

            ${isPrivileged() && pendingPermRequests.length > 0 ? `
              <div class="zoom-perm-banner" role="alert">
                <div style="font-size:13px;">
                  <strong>Permission Request:</strong>
                  <span style="margin-left:6px;">
                    ${esc(pendingPermRequests[0].displayName)} wants to
                    <strong>${pendingPermRequests[0].permission === 'screen_share' ? 'Share Screen' : pendingPermRequests[0].permission === 'recording' ? 'Record Session' : 'Draw on Whiteboard'}</strong>
                  </span>
                </div>
                <div style="display:flex;gap:8px;">
                  <button type="button" class="btn btn-primary btn-sm" id="perm-allow-btn">Allow</button>
                  <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="perm-deny-btn">Decline</button>
                </div>
              </div>
            ` : ''}

            ${meeting.is_recording && !isRecorderActive ? `
              <div class="zoom-notice-bar recording" role="status">
                <div>
                  <strong style="color:#FCA5A5;">● Recording in Progress</strong>
                  <span style="margin-left:8px;">
                    ${iceConfig.mediaStatus.serverRecordingConfigured ? 'Server SFU recording active.' : 'Host recording is active.'}
                  </span>
                </div>
                ${!isHost ? `<button type="button" class="btn btn-secondary btn-sm" id="ack-consent-btn">Acknowledge Consent</button>` : ''}
              </div>
            ` : ''}

            ${latestLocalRecUrl && !isRecorderActive ? `
              <div class="zoom-notice-bar" id="local-rec-saved-bar">
                <div>
                  <strong>Recording Saved Locally:</strong>
                  <span style="margin-left:6px;color:#CFD5E2;">Ready as WebM video clip.</span>
                </div>
                <div style="display:flex;gap:8px;align-items:center;">
                  <a class="btn btn-primary btn-sm" href="${latestLocalRecUrl}" download="${esc(latestLocalRecName)}">Download Recording</a>
                  <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="dismiss-local-rec">Dismiss</button>
                </div>
              </div>
            ` : ''}

            ${audioPlayBlocked ? `
              <div class="zoom-notice-bar" style="border-color:var(--cm-blue);">
                <div>
                  <strong>Participant Audio Ready:</strong>
                  <span style="margin-left:6px;color:#CFD5E2;">Your browser paused incoming audio autoplay.</span>
                </div>
                <button type="button" class="btn btn-primary btn-sm cm-pill-btn" id="unblock-audio-btn">Enable Room Audio</button>
              </div>
            ` : ''}

            ${natRelayWarning ? `
              <div class="zoom-notice-bar" style="border-color:var(--cm-red);">
                <div>
                  <strong style="color:#FCA5A5;">Cross-Network Media Blocked:</strong>
                  <span style="margin-left:6px;color:#CFD5E2;">Strict Wi-Fi/mobile NAT blocked direct WebRTC P2P. Configure a TURN relay (<code>TURN_URL</code>) for external networks.</span>
                </div>
                ${user?.role === 'admin' ? `<button type="button" class="btn btn-primary btn-sm" id="nat-admin-diag">Admin Diagnostics</button>` : ''}
              </div>
            ` : ''}

            ${callingState ? `
              <div class="zoom-notice-bar" id="caller-ring-banner" style="border-color:rgba(21,94,239,0.65);background:#151B2E;">
                <div style="display:flex;align-items:center;gap:10px;">
                  <span class="pulse-dot" style="background:var(--cm-blue);"></span>
                  <span>
                    <strong>Calling ${esc(callingState.targetName || 'Participant')}…</strong>
                    <span style="margin-left:6px;color:#CFD5E2;">Ringing (${esc(callingState.callMode === 'audio' ? 'Audio' : 'Video')} Call)</span>
                  </span>
                </div>
                <button type="button" class="btn btn-danger btn-sm cm-pill-btn" id="caller-cancel-ring-btn">Cut Call</button>
              </div>
            ` : ''}

            ${!avPromptDismissed && !waitingState && meeting.status !== 'ended' ? `
              <div class="zoom-notice-bar" style="border-color:rgba(21,94,239,0.5);">
                <div>
                  <strong>Join Computer Audio &amp; Video:</strong>
                  <span style="margin-left:6px;color:#CFD5E2;">Connect your microphone and camera so others in the room can hear and see you.</span>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-primary btn-sm" id="enable-av-btn">Join Audio &amp; Video</button>
                  <button type="button" class="btn btn-secondary btn-sm" id="enable-audio-only-btn">Join Audio Only</button>
                  <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="listen-only-btn">Listen Only</button>
                </div>
              </div>
            ` : ''}

            <div id="rec-upload-status" class="zoom-notice-bar" style="display:${uploadRetryQueue ? 'flex' : 'none'};">
              <strong>Recording Upload Progress</strong>
              <progress id="rec-upload-bar" max="100" value="0" style="width:180px;"></progress>
              ${uploadRetryQueue ? `<button type="button" class="btn btn-danger btn-sm" id="retry-upload-btn">Retry Upload</button>` : ''}
            </div>

            ${waitingState ? `
              <div style="flex:1;display:flex;align-items:center;justify-content:center;">
                <div style="max-width:460px;background:#171923;border:1px solid #262A3A;border-radius:14px;padding:36px 28px;text-align:center;">
                  <span class="badge badge-blue">Waiting Room</span>
                  <h2 style="margin:12px 0 8px;color:#fff;">${meeting.status === 'waiting' ? 'Waiting for host to start the meeting' : 'Waiting for host admission'}</h2>
                  <p style="color:#AEB6C4;margin:0;font-size:13.5px;">Connected to signaling lobby as <strong>${esc(ticketObj.displayName)}</strong>. You will enter automatically once admitted.</p>
                </div>
              </div>
            ` : `
              <div class="zoom-video-stage">
                ${stageShowsShare ? `
                  <div class="meeting-share-stage ${effectiveStage === 'split' ? 'split' : effectiveStage === 'whiteboard' ? 'wb-only' : ''}">
                    ${renderScreenPanel ? `
                      <div class="share-panel" aria-label="Shared Screen on Meeting Screen">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                          <strong style="font-size:13.5px;">Shared Screen · ${screenSharing ? `${esc(ticketObj.displayName)} (You)` : esc(remoteSharer?.display_name || 'Presenter')}</strong>
                          ${screenSharing ? `<button type="button" class="btn btn-danger btn-sm" id="stage-stop-share">Stop Sharing</button>` : ''}
                        </div>
                        <div class="share-screen-video-box">
                          <video id="shared-screen-video" autoplay playsinline muted></video>
                        </div>
                      </div>
                    ` : ''}

                    ${renderWbPanel ? `
                      <div class="zoom-wb-workspace ${wbFullscreen ? 'wb-fullscreen' : ''}" id="zoom-wb-workspace" aria-label="Whiteboard Workspace">
                        <div class="zoom-wb-header">
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <span class="badge badge-blue">Live Whiteboard</span>
                            <strong style="font-size:13.5px;color:#fff;">${esc(meeting.room_code)}</strong>
                            ${!canEditWhiteboard() ? `<span class="badge badge-neutral" style="background:#232634;color:#CFD5E2;">View Only</span>` : `<span style="font-size:11.5px;color:#9CA4B5;">Live sync &amp; auto-saved</span>`}
                          </div>
                          <div class="zoom-wb-actions">
                            ${canEditWhiteboard() ? `
                              <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="mtg-wb-undo" ${wbElements.length === 0 ? 'disabled' : ''} title="Undo">${ZOOM_ICONS.wbUndo}</button>
                              <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="mtg-wb-redo" ${wbRedoStack.length === 0 ? 'disabled' : ''} title="Redo">${ZOOM_ICONS.wbRedo}</button>
                            ` : `
                              <button type="button" class="btn btn-primary btn-sm" id="wb-request-edit-btn">Request Annotate</button>
                            `}
                            <div class="zoom-wb-zoom-group" aria-label="Canvas Zoom">
                              <button type="button" class="zoom-wb-zoom-btn" id="mtg-wb-zoom-out" title="Zoom Out">−</button>
                              <button type="button" class="zoom-wb-zoom-btn" id="mtg-wb-zoom-reset" title="Reset Zoom">${Math.round(wbZoom * 100)}%</button>
                              <button type="button" class="zoom-wb-zoom-btn" id="mtg-wb-zoom-in" title="Zoom In">+</button>
                            </div>
                            <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="mtg-wb-fullscreen-btn">${wbFullscreen ? 'Exit Full Screen' : 'Full Screen'}</button>
                            ${canEditWhiteboard() ? `
                              <button type="button" class="btn btn-secondary btn-sm" id="mtg-wb-share-room">Share to Room</button>
                              <button type="button" class="btn btn-danger btn-sm" id="mtg-wb-clear">Clear</button>
                            ` : ''}
                            <button type="button" class="btn btn-primary btn-sm" id="mtg-wb-export">Export PNG</button>
                            <button type="button" class="btn btn-danger btn-sm" id="mtg-wb-close-btn">Close</button>
                          </div>
                        </div>

                        <div class="zoom-wb-stage" id="zoom-wb-stage" style="${!canEditWhiteboard() ? 'padding-left:14px;' : ''}">
                          ${canEditWhiteboard() ? `
                            <aside class="zoom-wb-rail" aria-label="Whiteboard drawing tools">
                              ${[
                                { id: 'select', label: 'Select & Move', icon: ZOOM_ICONS.wbSelect },
                                { id: 'pen', label: 'Pen', icon: ZOOM_ICONS.wbPen },
                                { id: 'highlighter', label: 'Highlighter', icon: ZOOM_ICONS.wbHighlight },
                                { id: 'eraser', label: 'Eraser', icon: ZOOM_ICONS.wbEraser },
                              ].map((t) => `<button type="button" class="zoom-wb-tool-btn ${wbTool === t.id ? 'active' : ''}" data-mtg-wb-tool="${t.id}" title="${t.label}" aria-label="${t.label}">${t.icon}</button>`).join('')}
                              <div class="zoom-wb-divider"></div>
                              ${[
                                { id: 'rect', label: 'Rectangle', icon: ZOOM_ICONS.wbRect },
                                { id: 'ellipse', label: 'Circle / Ellipse', icon: ZOOM_ICONS.wbEllipse },
                                { id: 'arrow', label: 'Arrow', icon: ZOOM_ICONS.wbArrow },
                                { id: 'line', label: 'Line', icon: ZOOM_ICONS.wbLine },
                              ].map((t) => `<button type="button" class="zoom-wb-tool-btn ${wbTool === t.id ? 'active' : ''}" data-mtg-wb-tool="${t.id}" title="${t.label}" aria-label="${t.label}">${t.icon}</button>`).join('')}
                              <div class="zoom-wb-divider"></div>
                              ${[
                                { id: 'text', label: 'Text Box', icon: ZOOM_ICONS.wbText },
                                { id: 'sticky', label: 'Sticky Note', icon: ZOOM_ICONS.wbSticky },
                              ].map((t) => `<button type="button" class="zoom-wb-tool-btn ${wbTool === t.id ? 'active' : ''}" data-mtg-wb-tool="${t.id}" title="${t.label}" aria-label="${t.label}">${t.icon}</button>`).join('')}
                            </aside>
                          ` : ''}

                          <div class="zoom-wb-canvas-wrap" id="zoom-wb-canvas-wrap" style="transform:scale(${wbZoom});">
                            <canvas id="mtg-wb-canvas" class="wb-canvas" width="960" height="440" style="cursor:${!canEditWhiteboard() ? 'default' : wbTool === 'select' ? 'move' : wbTool === 'text' ? 'text' : wbTool === 'eraser' ? 'cell' : 'crosshair'};"></canvas>
                          </div>

                          ${canEditWhiteboard() ? `
                            <div class="zoom-wb-bottom-bar" aria-label="Color and stroke width">
                              ${[
                                { hex: '#0B0B0F', name: 'Black' },
                                { hex: '#155EEF', name: 'Cobalt Blue' },
                                { hex: '#D62828', name: 'Red' },
                                { hex: '#3B82F6', name: 'Sky Blue' },
                                { hex: '#F87171', name: 'Rose Red' },
                              ].map((c) => `<button type="button" class="zoom-wb-color-dot ${wbColor === c.hex ? 'active' : ''}" style="background:${c.hex};" data-mtg-wb-color="${c.hex}" title="${c.name}" aria-label="${c.name}"></button>`).join('')}
                              <div style="width:1px;height:16px;background:#E2E8F0;margin:0 2px;"></div>
                              ${[
                                { w: 2.5, dot: 4, label: 'Thin' },
                                { w: 5, dot: 7, label: 'Medium' },
                                { w: 8, dot: 10, label: 'Thick' },
                              ].map((s) => `<button type="button" class="zoom-wb-size-btn ${wbStrokeWidth === s.w ? 'active' : ''}" data-mtg-wb-size="${s.w}" title="${s.label} stroke" aria-label="${s.label} stroke"><span style="width:${s.dot}px;height:${s.dot}px;border-radius:50%;background:#0B0B0F;display:inline-block;"></span></button>`).join('')}
                            </div>
                          ` : ''}
                        </div>
                      </div>
                    ` : ''}
                  </div>
                ` : ''}

                <div id="room-video-grid" class="zoom-video-grid ${stageShowsShare ? 'filmstrip' : ''}"></div>
              </div>
            `}
          </section>

          ${activeDrawer ? `
            <aside class="zoom-drawer" aria-label="Meeting side panel">
              <div class="zoom-drawer-head">
                <div class="zoom-drawer-tabs" role="tablist">
                  <button type="button" class="zoom-drawer-tab ${activeDrawer === 'participants' ? 'active' : ''}" data-drawer-tab="participants">
                    Participants (${activeParticipantsCount})
                  </button>
                  <button type="button" class="zoom-drawer-tab ${activeDrawer === 'chat' ? 'active' : ''}" data-drawer-tab="chat">
                    Chat
                  </button>
                  ${user ? `
                    <button type="button" class="zoom-drawer-tab ${activeDrawer === 'attendance' ? 'active' : ''}" data-drawer-tab="attendance">
                      Attendance
                    </button>
                  ` : ''}
                  ${isHost ? `
                    <button type="button" class="zoom-drawer-tab ${activeDrawer === 'invites' ? 'active' : ''}" data-drawer-tab="invites">
                      Invites
                    </button>
                  ` : ''}
                </div>
                <button type="button" class="btn btn-ghost btn-sm" style="color:#9CA4B5;" id="zoom-close-drawer" aria-label="Close side panel">✕</button>
              </div>

              ${activeDrawer === 'participants' ? `
                <div class="zoom-drawer-body">
                  ${isPrivileged() ? `
                    <div style="background:#171923;border:1px solid #262A3A;border-radius:10px;padding:10px 12px;margin-bottom:8px;">
                      <strong style="display:block;font-size:11.5px;text-transform:uppercase;letter-spacing:0.05em;color:#93C5FD;margin-bottom:8px;">Host Controls</strong>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                        <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;font-size:11px;padding:4px 8px;" data-p-bulk="mute_all">Mute All</button>
                        <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;font-size:11px;padding:4px 8px;" data-p-bulk="ask_unmute">Ask All Unmute</button>
                        ${participants.some((p) => p.status === 'waiting') ? `<button type="button" class="btn btn-primary btn-sm" style="font-size:11px;padding:4px 8px;" data-p-bulk="admit_all">Admit All (${participants.filter((p) => p.status === 'waiting').length})</button>` : ''}
                        ${raisedHands.size > 0 ? `<button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;font-size:11px;padding:4px 8px;" data-p-bulk="lower_all_hands">Lower All Hands</button>` : ''}
                      </div>
                      <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;color:#E2E8F0;">
                        <label class="checkbox-row"><input type="checkbox" id="perm-lock-toggle" ${roomPerms.isLocked ? 'checked' : ''} /> Lock Meeting</label>
                        <label class="checkbox-row"><input type="checkbox" id="perm-waiting-toggle" ${roomPerms.waitingRoomEnabled ? 'checked' : ''} /> Enable Waiting Room</label>
                        <label class="checkbox-row"><input type="checkbox" id="perm-share-toggle" ${roomPerms.allowParticipantShare ? 'checked' : ''} /> Allow Participants to Share Screen</label>
                        <label class="checkbox-row"><input type="checkbox" id="perm-record-toggle" ${roomPerms.allowParticipantRecord ? 'checked' : ''} /> Allow Participants to Record</label>
                        <label class="checkbox-row"><input type="checkbox" id="perm-wb-toggle" ${roomPerms.allowParticipantWhiteboard ? 'checked' : ''} /> Allow Whiteboard Annotate</label>
                      </div>
                    </div>
                  ` : ''}
                  ${participants.map((p) => `
                    <div class="zoom-participant-row ${p.id === ticketObj.participantId && audioEnabled && localSpeaking ? 'is-speaking' : ''}" id="participant-row-${esc(p.id)}">
                      <div style="min-width:0;">
                        <strong style="font-size:13px;color:#fff;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                          ${esc(p.display_name)}${p.id === ticketObj.participantId ? ' (You)' : ''}
                        </strong>
                        <span style="font-size:11px;color:${p.role === 'host' || p.role === 'cohost' ? '#93C5FD' : '#9CA4B5'};">${esc(p.role.toUpperCase())} · ${esc(p.status)}</span>
                      </div>
                      <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end;">
                        <span style="display:inline-flex;align-items:center;gap:3px;">${(p.id === ticketObj.participantId ? audioEnabled : p.audio_enabled) ? renderAnimatedMic() : ZOOM_ICONS.miniMicOff}</span>
                        ${isPrivileged() && p.id !== ticketObj.participantId ? `
                          ${p.status === 'waiting' ? `<button type="button" class="btn btn-primary btn-sm" style="padding:3px 8px;font-size:11px;" data-p-act="admit" data-p-id="${esc(p.id)}">Admit</button>` : ''}
                          ${isHost && p.role !== 'host' ? `
                            <button type="button" class="btn btn-dark btn-sm" style="padding:3px 8px;font-size:11px;border-color:#303445;" data-p-act="${p.role === 'cohost' ? 'revoke_cohost' : 'make_cohost'}" data-p-id="${esc(p.id)}">${p.role === 'cohost' ? 'Revoke Co-Host' : 'Make Co-Host'}</button>
                          ` : ''}
                          ${!p.audio_enabled && p.status !== 'waiting'
                            ? `<button type="button" class="btn btn-dark btn-sm" style="padding:3px 8px;font-size:11px;border-color:#303445;" data-p-act="ask_unmute" data-p-id="${esc(p.id)}">Ask Unmute</button>`
                            : `<button type="button" class="btn btn-dark btn-sm" style="padding:3px 8px;font-size:11px;border-color:#303445;" data-p-act="mute" data-p-id="${esc(p.id)}">Mute</button>`}
                          <button type="button" class="btn btn-ghost btn-sm" style="padding:3px 6px;font-size:11px;color:#F87171;" data-p-act="remove" data-p-id="${esc(p.id)}">Remove</button>
                        ` : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : activeDrawer === 'chat' ? `
                <div class="zoom-drawer-body">
                  <div id="room-chat-feed" class="zoom-chat-feed"></div>
                  <form id="room-chat-form" style="display:flex;gap:6px;padding-top:8px;border-top:1px solid #252938;">
                    <input id="room-chat-input" class="lib-dark-input" style="flex:1;min-width:0;padding:8px 10px;font-size:13px;" type="text" placeholder="Type message to everyone…" required />
                    <button type="submit" class="btn btn-primary btn-sm">Send</button>
                  </form>
                </div>
              ` : activeDrawer === 'attendance' && user ? `
                <div class="zoom-drawer-body">
                  ${!roomAttendance ? `<div style="font-size:12.5px;color:#9CA4B5;">Loading live attendance roster…</div>` : isHost ? `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="badge badge-blue">${roomAttendance.summary?.attendanceRate ?? 0}% Present (${roomAttendance.summary?.attended ?? 0}/${roomAttendance.summary?.total ?? 0})</span>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;padding:3px 8px;font-size:11px;" id="room-att-sync">Sync Roster</button>
                        <a class="btn btn-primary btn-sm" style="padding:3px 8px;font-size:11px;" href="/api/attendance/export?meetingId=${encodeURIComponent(meeting.id)}">CSV</a>
                      </div>
                    </div>
                    <div class="list-stack" style="gap:6px;">
                      ${(roomAttendance.records || []).map((r) => `
                        <div class="zoom-participant-row" style="flex-direction:column;align-items:stretch;gap:6px;">
                          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                            <strong style="font-size:12.5px;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.attendee_name)}</strong>
                            <span class="badge ${r.status === 'present' ? 'badge-blue' : r.status === 'late' ? 'badge-neutral' : r.status === 'absent' ? 'badge-red' : 'badge-neutral'}" style="font-size:10px;">${esc(String(r.status).toUpperCase())}</span>
                          </div>
                          <div style="display:flex;gap:4px;flex-wrap:wrap;">
                            ${['present', 'late', 'absent', 'excused'].map((st) => `
                              <button type="button" class="btn ${r.status === st ? 'btn-primary' : 'btn-dark'} btn-sm" style="border-color:#303445;padding:2px 6px;font-size:10.5px;flex:1;" data-room-att-mark="${st}" data-att-name="${esc(r.attendee_name)}" data-att-email="${esc(r.attendee_email || '')}" data-att-uid="${esc(r.user_id || '')}">${st[0].toUpperCase() + st.slice(1)}</button>
                            `).join('')}
                          </div>
                        </div>
                      `).join('')}
                    </div>
                  ` : `
                    <div class="zoom-participant-row" style="flex-direction:column;align-items:stretch;gap:8px;">
                      <div style="display:flex;justify-content:space-between;align-items:center;">
                        <strong style="color:#fff;font-size:13px;">Your Session Check-In</strong>
                        <span class="badge badge-blue">${esc(String((roomAttendance.records || []).find((r) => r.meeting_id === meeting.id)?.status || 'present').toUpperCase())}</span>
                      </div>
                      <button type="button" class="btn btn-primary btn-sm" id="room-att-checkin">Confirm Check-In</button>
                    </div>
                  `}
                </div>
              ` : `
                <div class="zoom-drawer-body">
                  <div style="background:#171923;border:1px solid #262A3A;border-radius:8px;padding:10px;">
                    <div style="font-size:11.5px;color:#93C5FD;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:6px;">Room Credentials &amp; Ring</div>
                    <div style="font-size:12px;color:#E2E8F0;display:grid;gap:4px;margin-bottom:8px;">
                      <div>ID: <code>${esc(meeting.room_code)}</code></div>
                      ${meeting.passcode ? `<div>Passcode: <code>${esc(meeting.passcode)}</code></div>` : ''}
                    </div>
                    <div style="display:grid;gap:6px;">
                      <select id="room-ring-user" class="lib-dark-input" style="padding:6px 8px;font-size:12px;">
                        <option value="">Select colleague to ring…</option>
                      </select>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-dark btn-sm" style="flex:1;border-color:#303445;" id="room-ring-audio-btn">Ring Audio</button>
                        <button type="button" class="btn btn-primary btn-sm" style="flex:1;" id="room-ring-video-btn">Ring Video</button>
                      </div>
                    </div>
                  </div>
                  <div style="font-size:12px;color:#9CA4B5;">Shareable Invite Links (SHA-256 Token Hashing)</div>
                  ${latestInviteUrl ? `
                    <div style="background:rgba(21,94,239,0.16);border:1px solid rgba(59,130,246,0.4);border-radius:8px;padding:10px;">
                      <strong style="font-size:12px;color:#93C5FD;">Copy New Invite URL (shown once):</strong>
                      <div style="display:flex;gap:6px;margin-top:6px;">
                        <input class="lib-dark-input" style="flex:1;min-width:0;padding:6px 8px;font-size:12px;" id="new-invite-url-box" readonly value="${esc(latestInviteUrl)}" />
                        <button type="button" class="btn btn-primary btn-sm" id="copy-invite-btn">Copy</button>
                      </div>
                    </div>
                  ` : ''}
                  <form id="create-invite-form" class="form-grid" style="gap:10px;background:#1B1E2B;padding:10px;border-radius:8px;border:1px solid #262A3A;">
                    <div class="field">
                      <label for="inv-label" style="color:#CFD5E2;">Label</label>
                      <input id="inv-label" class="lib-dark-input" style="padding:7px 10px;width:100%;min-width:0;" value="Class Guest Link" />
                    </div>
                    <div style="display:flex;gap:12px;align-items:end;flex-wrap:wrap;">
                      <div class="field" style="width:110px;flex-shrink:0;">
                        <label for="inv-hours" style="color:#CFD5E2;">Expires (hrs)</label>
                        <input id="inv-hours" class="lib-dark-input" style="padding:7px 10px;width:100%;min-width:0;" type="number" min="1" max="720" value="24" />
                      </div>
                      <label class="checkbox-row" style="color:#E5E9F0;font-size:12.5px;padding-bottom:7px;white-space:nowrap;"><input type="checkbox" id="inv-guests" checked /> Guests OK</label>
                    </div>
                    <button type="submit" class="btn btn-primary btn-sm">Generate Invite Link</button>
                  </form>
                  <div class="list-stack" style="gap:6px;">
                    ${invites.map((inv) => `
                      <div class="zoom-participant-row">
                        <div style="font-size:12px;min-width:0;">
                          <strong style="color:#fff;display:block;">${esc(inv.label)}</strong>
                          <span style="color:#9CA4B5;">Uses: ${inv.use_count}/${inv.max_uses ?? '∞'} · ${inv.revoked_at ? 'Revoked' : 'Active'}</span>
                        </div>
                        ${!inv.revoked_at ? `<button type="button" class="btn btn-ghost btn-sm" style="color:#F87171;padding:3px 6px;" data-revoke-inv="${esc(inv.id)}">Revoke</button>` : ''}
                      </div>
                    `).join('')}
                  </div>
                </div>
              `}
            </aside>
          ` : ''}
        </div>

        <footer class="zoom-dock" role="toolbar" aria-label="Meeting controls">
          <div class="zoom-dock-group">
            <button type="button" class="zoom-dock-btn ${audioEnabled ? `is-unmuted${localSpeaking ? ' is-speaking' : ''}` : 'is-muted'}" id="toggle-mic-btn">
              <span class="zoom-mic-dock-wrap">
                ${audioEnabled ? ZOOM_ICONS.micOn : ZOOM_ICONS.micOff}
                ${audioEnabled ? '<span class="zoom-mic-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}
              </span>
              <span>${!localStream?.getAudioTracks().some((t) => t.readyState === 'live') ? 'Join Audio' : audioEnabled ? 'Mute' : 'Unmute'}</span>
            </button>
            <button type="button" class="zoom-dock-btn ${videoEnabled ? 'active-blue' : 'is-muted'}" id="toggle-cam-btn">
              ${videoEnabled ? ZOOM_ICONS.camOn : ZOOM_ICONS.camOff}
              <span>${videoEnabled ? 'Stop Video' : 'Start Video'}</span>
            </button>
          </div>

          <div class="zoom-dock-center">
            ${isPrivileged() ? `
              <button type="button" class="zoom-dock-btn ${dockMenu === 'security' ? 'active-blue' : ''}" id="toggle-security-btn" title="Security Controls">
                ${ZOOM_ICONS.security}
                <span>Security</span>
              </button>
            ` : ''}
            <button type="button" class="zoom-dock-btn ${activeDrawer === 'participants' ? 'active-blue' : ''}" data-open-drawer="participants">
              ${ZOOM_ICONS.users}
              <span>Participants</span>
              <span class="zoom-dock-badge">${activeParticipantsCount}</span>
            </button>
            <button type="button" class="zoom-dock-btn ${activeDrawer === 'chat' ? 'active-blue' : ''}" data-open-drawer="chat">
              ${ZOOM_ICONS.chat}
              <span>Chat</span>
              <span id="dock-chat-badge" class="zoom-dock-badge" style="display:${unreadChat > 0 ? 'inline-block' : 'none'};background:var(--cm-red);">${unreadChat}</span>
            </button>
            <button type="button" class="zoom-dock-btn ${screenSharing ? 'active-red' : 'active-blue'}" id="toggle-screen-btn">
              ${ZOOM_ICONS.share}
              <span>${screenSharing ? 'Stop Share' : canShareScreen() ? 'Share Screen' : 'Share 🔒'}</span>
            </button>
            <button type="button" class="zoom-dock-btn ${showWhiteboard ? 'active-blue' : ''}" id="toggle-wb-btn">
              ${ZOOM_ICONS.wb}
              <span>Whiteboard</span>
            </button>
            <button type="button" class="zoom-dock-btn ${dockMenu === 'reactions' || raisedHands.has(ticketObj.participantId) ? 'active-blue' : ''}" id="toggle-reactions-btn" title="Reactions &amp; Raise Hand">
              ${ZOOM_ICONS.reactions}
              <span>${raisedHands.has(ticketObj.participantId) ? 'Hand Up' : 'Reactions'}</span>
            </button>
            ${isRecorderActive ? `
              <button type="button" class="zoom-dock-btn ${isRecorderPaused ? 'active-blue' : ''}" id="dock-rec-pause-btn" title="${isRecorderPaused ? 'Resume recording' : 'Pause recording'}">
                ${isRecorderPaused ? ZOOM_ICONS.recResume : ZOOM_ICONS.recPause}
                <span>${isRecorderPaused ? 'Resume' : 'Pause'}</span>
              </button>
              <button type="button" class="zoom-dock-btn active-red" id="dock-rec-stop-btn" title="Stop recording">
                ${ZOOM_ICONS.recStop}
                <span>Stop Rec</span>
              </button>
            ` : `
              <button type="button" class="zoom-dock-btn ${recMenuOpen ? 'active-red' : ''}" id="toggle-rec-btn" title="${isPrivileged() ? 'Record to Cloud or Computer' : 'Host/Co-Host Recording'}">
                ${ZOOM_ICONS.record}
                <span>${canRecord() ? 'Record' : 'Record 🔒'}</span>
              </button>
            `}
            <button type="button" class="zoom-dock-btn ${settingsOpen ? 'active-blue' : ''}" id="open-settings-btn" title="Audio, Video &amp; Meeting Settings">
              ${ZOOM_ICONS.settings}
              <span>Settings</span>
            </button>
            ${isHost ? `
              <button type="button" class="zoom-dock-btn ${activeDrawer === 'invites' ? 'active-blue' : ''}" data-open-drawer="invites">
                ${ZOOM_ICONS.invite}
                <span>Invite</span>
              </button>
            ` : ''}
          </div>

          <div class="zoom-dock-group">
            ${isHost && meeting.status !== 'ended'
              ? `<button type="button" class="zoom-leave-btn" id="zoom-end-menu-btn">End</button>`
              : `<button type="button" class="zoom-leave-btn" id="leave-room-btn">Leave</button>`}
          </div>
        </footer>
        ${dockMenu === 'security' && isPrivileged() ? `
          <div class="zoom-dock-menu" style="left:50%;transform:translateX(-50%);width:290px;" id="zoom-security-popover" role="menu" aria-label="Meeting security settings">
            <strong style="display:block;font-size:12px;text-transform:uppercase;letter-spacing:0.05em;color:#93C5FD;margin-bottom:10px;">Security Controls</strong>
            <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;color:#E5E9F0;margin-bottom:10px;">
              <label class="checkbox-row"><input type="checkbox" id="dock-sec-lock" ${roomPerms.isLocked ? 'checked' : ''} /> Lock Meeting</label>
              <label class="checkbox-row"><input type="checkbox" id="dock-sec-waiting" ${roomPerms.waitingRoomEnabled ? 'checked' : ''} /> Enable Waiting Room</label>
              <label class="checkbox-row"><input type="checkbox" id="dock-sec-share" ${roomPerms.allowParticipantShare ? 'checked' : ''} /> Share Screen</label>
              <label class="checkbox-row"><input type="checkbox" id="dock-sec-record" ${roomPerms.allowParticipantRecord ? 'checked' : ''} /> Record Session</label>
              <label class="checkbox-row"><input type="checkbox" id="dock-sec-wb" ${roomPerms.allowParticipantWhiteboard ? 'checked' : ''} /> Annotate Whiteboard</label>
            </div>
            <div style="display:flex;gap:6px;padding-top:8px;border-top:1px solid #262A3A;">
              <button type="button" class="btn btn-dark btn-sm" style="flex:1;border-color:#303445;font-size:11.5px;" data-p-bulk="mute_all">Mute All</button>
              <button type="button" class="btn btn-dark btn-sm" style="flex:1;border-color:#303445;font-size:11.5px;" data-p-bulk="lower_all_hands">Lower Hands</button>
            </div>
          </div>
        ` : ''}
        ${dockMenu === 'reactions' ? `
          <div class="zoom-dock-menu" style="left:50%;transform:translateX(-50%);" id="zoom-reactions-popover" role="menu" aria-label="Meeting reactions">
            <div class="zoom-react-row" style="margin-bottom:8px;">
              ${['👏', '👍', '❤️', '😂', '🎉'].map((em) => `
                <button type="button" class="zoom-react-emoji-btn" data-send-react="${em}">${em}</button>
              `).join('')}
            </div>
            <button type="button" class="btn ${raisedHands.has(ticketObj.participantId) ? 'btn-primary' : 'btn-dark'} btn-sm" style="width:100%;border-color:#303445;" id="toggle-raise-hand-btn">
              ✋ ${raisedHands.has(ticketObj.participantId) ? 'Lower Hand' : 'Raise Hand'}
            </button>
          </div>
        ` : ''}
        ${dockMenu === 'end' && isHost && meeting.status !== 'ended' ? `
          <div class="zoom-dock-menu" style="right:14px;width:220px;display:flex;flex-direction:column;gap:8px;" id="zoom-end-popover" role="menu" aria-label="End or leave meeting">
            <button type="button" class="btn btn-danger btn-sm" style="width:100%;" id="host-end-btn">End Meeting for All</button>
            <button type="button" class="btn btn-dark btn-sm" style="width:100%;border-color:#303445;" id="leave-room-btn">Leave Meeting</button>
          </div>
        ` : ''}
        ${recMenuOpen && isPrivileged() && !isRecorderActive ? `
          <div class="zoom-rec-menu" id="zoom-rec-menu" role="menu" aria-label="Recording options">
            <button type="button" class="zoom-rec-menu-item" id="rec-mode-local" role="menuitem">
              <strong>Record on this Computer</strong>
              <span>Capture WebM locally and download immediately</span>
            </button>
            <button type="button" class="zoom-rec-menu-item" id="rec-mode-cloud" role="menuitem">
              <strong>Record to Celestial Cloud</strong>
              <span>Save to Private Object Storage &amp; notify participants</span>
            </button>
          </div>
        ` : ''}
        ${permModalType ? `
          <div class="zoom-settings-backdrop" id="zoom-perm-req-modal" role="dialog" aria-modal="true" aria-labelledby="perm-req-title">
            <div class="modal-card" style="max-width:440px;background:#141620;color:#fff;border:1px solid #262A3A;border-radius:18px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                <span class="badge badge-blue">HOST PERMISSION REQUIRED</span>
                <button type="button" class="btn btn-ghost btn-sm" style="color:#9CA4B5;" id="close-perm-req-modal" aria-label="Close">✕</button>
              </div>
              <h2 id="perm-req-title" style="margin:0 0 8px;font-size:19px;color:#fff;">
                ${permModalType === 'screen_share' ? 'Screen Sharing Restricted' : permModalType === 'recording' ? 'Recording Restricted' : 'Whiteboard Editing Restricted'}
              </h2>
              <p style="margin:0 0 18px;font-size:13.5px;color:#AEB6C4;">
                Only the meeting Host and Co-Hosts can ${permModalType === 'screen_share' ? 'share their screen' : permModalType === 'recording' ? 'record this session' : 'draw or annotate on the whiteboard'} right now. Ask the Host to enable permission for you?
              </p>
              <div style="display:flex;justify-content:flex-end;gap:10px;">
                <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="cancel-perm-req-modal">Cancel</button>
                <button type="button" class="btn btn-primary btn-sm" id="send-perm-req-btn">Request Permission</button>
              </div>
            </div>
          </div>
        ` : ''}
        ${askUnmuteModal ? `
          <div class="zoom-settings-backdrop" id="zoom-ask-unmute-modal" role="dialog" aria-modal="true" aria-labelledby="ask-unmute-title">
            <div class="modal-card" style="max-width:420px;background:#141620;color:#fff;border:1px solid #262A3A;border-radius:18px;">
              <span class="badge badge-blue">HOST AUDIO REQUEST</span>
              <h2 id="ask-unmute-title" style="margin:10px 0 8px;font-size:19px;color:#fff;">The host would like you to unmute</h2>
              <p style="margin:0 0 18px;font-size:13.5px;color:#AEB6C4;"><strong>${esc(askUnmuteModal.byDisplayName)}</strong> asked you to unmute your microphone for everyone in the room.</p>
              <div style="display:flex;justify-content:flex-end;gap:10px;">
                <button type="button" class="btn btn-dark btn-sm" style="border-color:#303445;" id="ask-unmute-stay">Stay Muted</button>
                <button type="button" class="btn btn-primary btn-sm" id="ask-unmute-accept">Unmute Now</button>
              </div>
            </div>
          </div>
        ` : ''}
        ${settingsOpen ? renderSettingsModal() : ''}
      </div>
    `;

    renderVideoGrid();
    renderChatFeed();

    document.getElementById('zoom-shield-btn')?.addEventListener('click', () => { shieldInfoOpen = !shieldInfoOpen; draw(); });
    document.getElementById('close-shield-info')?.addEventListener('click', () => { shieldInfoOpen = false; draw(); });
    document.getElementById('shield-copy-link')?.addEventListener('click', () => {
      const link = latestInviteUrl || `${window.location.origin}/app/room/${encodeURIComponent(meeting.id)}`;
      navigator.clipboard?.writeText(link);
      showToast('Meeting join link copied!');
      shieldInfoOpen = false;
      draw();
    });
    document.getElementById('zoom-copy-code')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(meeting.room_code);
      showToast(`Room code ${meeting.room_code} copied.`);
    });

    document.getElementById('open-settings-btn')?.addEventListener('click', async () => {
      settingsOpen = !settingsOpen;
      if (settingsOpen) await refreshMediaDevices();
      draw();
    });

    if (settingsOpen) {
      document.getElementById('zoom-settings-backdrop')?.addEventListener('click', (ev) => {
        if (ev.target === ev.currentTarget) {
          settingsOpen = false;
          draw();
        }
      });
      document.getElementById('zoom-settings-close')?.addEventListener('click', () => {
        settingsOpen = false;
        draw();
      });
      document.getElementById('zoom-settings-done')?.addEventListener('click', () => {
        settingsOpen = false;
        draw();
      });
      document.getElementById('zoom-settings-reset')?.addEventListener('click', () => {
        saveZoomSettings({ ...DEFAULT_ZOOM_SETTINGS });
        showToast('Settings restored to defaults.');
        draw();
      });
      container.querySelectorAll('[data-settings-tab]').forEach((b) => {
        b.addEventListener('click', async () => {
          settingsTab = b.getAttribute('data-settings-tab');
          if (settingsTab === 'audio' || settingsTab === 'video') await refreshMediaDevices();
          draw();
        });
      });
      container.querySelectorAll('[data-setting-toggle]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const key = chk.getAttribute('data-setting-toggle');
          saveZoomSettings({ [key]: chk.checked });
          if ((key === 'autoMicGain' || key === 'noiseSuppression') && localStream) {
            await syncAudioConstraintsOnTrack();
          }
          if (key === 'hdVideo' && localStream && videoEnabled) {
            await switchActiveDevice('videoinput', zoomSettings.camDeviceId);
            return;
          }
          draw();
        });
      });
      document.getElementById('settings-touchup-range')?.addEventListener('input', (ev) => {
        saveZoomSettings({ touchUpLevel: Number(ev.target.value) });
        renderVideoGrid();
        const sub = ev.target.closest('.zoom-setting-row')?.querySelector('.zoom-setting-sub');
        if (sub) sub.textContent = `Soften contrast and warm skin tones (${Number(ev.target.value)}%)`;
      });
      document.getElementById('settings-cam-select')?.addEventListener('change', async (ev) => {
        saveZoomSettings({ camDeviceId: ev.target.value });
        if (localStream && videoEnabled) await switchActiveDevice('videoinput', ev.target.value);
      });
      document.getElementById('settings-mic-select')?.addEventListener('change', async (ev) => {
        saveZoomSettings({ micDeviceId: ev.target.value });
        if (localStream) await switchActiveDevice('audioinput', ev.target.value);
      });
      document.getElementById('settings-spk-select')?.addEventListener('change', (ev) => {
        saveZoomSettings({ speakerDeviceId: ev.target.value });
        applySpeakerSink();
      });
      document.getElementById('settings-refresh-devices')?.addEventListener('click', async () => {
        await refreshMediaDevices();
        showToast('Audio/video device list refreshed.');
        draw();
      });
      document.getElementById('settings-test-spk')?.addEventListener('click', () => {
        playTestChime();
        speakerTestActive = true;
        if (speakerTestTimer) clearTimeout(speakerTestTimer);
        draw();
        speakerTestTimer = setTimeout(() => {
          speakerTestActive = false;
          if (settingsOpen && settingsTab === 'audio') draw();
        }, 700);
      });
      container.querySelectorAll('[data-noise-lvl]').forEach((b) => {
        b.addEventListener('click', async () => {
          saveZoomSettings({ noiseSuppression: b.getAttribute('data-noise-lvl') });
          await syncAudioConstraintsOnTrack();
          draw();
        });
      });
      container.querySelectorAll('[data-bg-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          saveZoomSettings({ virtualBg: b.getAttribute('data-bg-preset') });
          draw();
        });
      });
    }

    container.querySelectorAll('[data-open-drawer]').forEach((b) => {
      b.addEventListener('click', () => {
        const target = b.getAttribute('data-open-drawer');
        activeDrawer = activeDrawer === target ? null : target;
        if (activeDrawer === 'chat') unreadChat = 0;
        draw();
      });
    });

    container.querySelectorAll('[data-drawer-tab]').forEach((b) => {
      b.addEventListener('click', async () => {
        activeDrawer = b.getAttribute('data-drawer-tab');
        if (activeDrawer === 'chat') unreadChat = 0;
        if (activeDrawer === 'attendance') await refreshRoomAttendance();
        draw();
      });
    });

    document.getElementById('room-att-checkin')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/attendance/checkin', { method: 'POST', json: { meetingId: meeting.id } });
        showToast('Attendance checked in!');
        await refreshRoomAttendance();
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('room-att-sync')?.addEventListener('click', async () => {
      try {
        await apiFetch('/api/attendance/sync-roster', { method: 'POST', json: { meetingId: meeting.id } });
        await refreshRoomAttendance();
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    container.querySelectorAll('[data-room-att-mark]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await apiFetch('/api/attendance/mark', {
            method: 'POST',
            json: {
              meetingId: meeting.id,
              userId: b.getAttribute('data-att-uid') || undefined,
              attendeeName: b.getAttribute('data-att-name'),
              attendeeEmail: b.getAttribute('data-att-email') || '',
              status: b.getAttribute('data-room-att-mark'),
            },
          });
          await refreshRoomAttendance();
          draw();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    document.getElementById('zoom-close-drawer')?.addEventListener('click', () => {
      activeDrawer = null;
      draw();
    });

    document.getElementById('perm-allow-btn')?.addEventListener('click', () => {
      const req = pendingPermRequests.shift();
      if (req && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'permission_response', targetParticipantId: req.participantId, permission: req.permission, granted: true }));
      }
      draw();
    });
    document.getElementById('perm-deny-btn')?.addEventListener('click', () => {
      const req = pendingPermRequests.shift();
      if (req && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'permission_response', targetParticipantId: req.participantId, permission: req.permission, granted: false }));
      }
      draw();
    });
    document.getElementById('close-perm-req-modal')?.addEventListener('click', () => { permModalType = null; draw(); });
    document.getElementById('cancel-perm-req-modal')?.addEventListener('click', () => { permModalType = null; draw(); });
    document.getElementById('send-perm-req-btn')?.addEventListener('click', () => {
      if (permModalType && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'permission_request', permission: permModalType }));
        showToast('Permission request sent to the Host & Co-Hosts.');
      }
      permModalType = null;
      draw();
    });

    const broadcastRoomPerms = async () => {
      if (ws.readyState === WebSocket.OPEN && isPrivileged()) {
        ws.send(JSON.stringify({ type: 'room_permissions', ...roomPerms }));
      }
      if (isPrivileged()) {
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/settings`, {
            method: 'PATCH',
            json: roomPerms,
          });
        } catch { /* fallback to WS state */ }
      }
    };
    document.getElementById('perm-lock-toggle')?.addEventListener('change', (e) => {
      roomPerms.isLocked = e.target.checked;
      meeting.is_locked = roomPerms.isLocked ? 1 : 0;
      broadcastRoomPerms();
      draw();
    });
    document.getElementById('perm-waiting-toggle')?.addEventListener('change', (e) => {
      roomPerms.waitingRoomEnabled = e.target.checked;
      meeting.waiting_room_enabled = roomPerms.waitingRoomEnabled ? 1 : 0;
      broadcastRoomPerms();
    });
    document.getElementById('perm-share-toggle')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantShare = e.target.checked;
      broadcastRoomPerms();
    });
    document.getElementById('perm-record-toggle')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantRecord = e.target.checked;
      broadcastRoomPerms();
    });
    document.getElementById('perm-wb-toggle')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantWhiteboard = e.target.checked;
      broadcastRoomPerms();
    });

    document.getElementById('toggle-wb-btn')?.addEventListener('click', () => {
      if (!showWhiteboard && !canEditWhiteboard()) {
        permModalType = 'whiteboard';
        draw();
        return;
      }
      showWhiteboard = !showWhiteboard;
      if (!showWhiteboard) wbFullscreen = false;
      if (showWhiteboard) {
        wbFullscreen = true; // Launch in Zoom-style full-screen whiteboard view
        stageFocus = hasScreenShare ? 'split' : 'whiteboard';
      } else {
        stageFocus = hasScreenShare ? 'screen' : 'auto';
      }
      if (ws.readyState === WebSocket.OPEN && canEditWhiteboard()) {
        ws.send(JSON.stringify({ type: 'whiteboard_share', active: showWhiteboard }));
      }
      draw();
    });

    document.getElementById('mtg-wb-fullscreen-btn')?.addEventListener('click', () => {
      wbFullscreen = !wbFullscreen;
      draw();
    });
    document.getElementById('mtg-wb-close-btn')?.addEventListener('click', () => {
      showWhiteboard = false;
      wbFullscreen = false;
      stageFocus = hasScreenShare ? 'screen' : 'auto';
      if (ws.readyState === WebSocket.OPEN && canEditWhiteboard()) {
        ws.send(JSON.stringify({ type: 'whiteboard_share', active: false }));
      }
      draw();
    });
    document.getElementById('wb-request-edit-btn')?.addEventListener('click', () => {
      permModalType = 'whiteboard';
      draw();
    });

    container.querySelectorAll('[data-stage-view]').forEach((b) => {
      b.addEventListener('click', () => {
        stageFocus = b.getAttribute('data-stage-view');
        draw();
      });
    });

    document.getElementById('mtg-wb-share-room')?.addEventListener('click', () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'whiteboard_share', active: true }));
        ws.send(JSON.stringify({ type: 'whiteboard_sync', elements: wbElements }));
      }
      showToast('Whiteboard shared to all participants in this room.');
    });

    document.getElementById('stage-stop-share')?.addEventListener('click', () => {
      document.getElementById('toggle-screen-btn')?.click();
    });

    if (renderWbPanel && stageShowsShare) {
      const canvas = document.getElementById('mtg-wb-canvas');
      const wrap = document.getElementById('zoom-wb-canvas-wrap');
      if (canvas && wrap) {
        const getPt = (ev) => {
          const r = canvas.getBoundingClientRect();
          return { x: ((ev.clientX - r.left) / r.width) * canvas.width, y: ((ev.clientY - r.top) / r.height) * canvas.height };
        };

        const openInlineCanvasInput = (pt, isSticky) => {
          wrap.querySelector('.zoom-wb-inline-input')?.remove();
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = `zoom-wb-inline-input ${isSticky ? 'sticky' : ''}`;
          inp.placeholder = isSticky ? 'Type sticky note & press Enter…' : 'Type label & press Enter…';
          inp.style.left = `${Math.max(4, Math.min(72, (pt.x / canvas.width) * 100))}%`;
          inp.style.top = `${Math.max(4, Math.min(82, (pt.y / canvas.height) * 100))}%`;
          wrap.appendChild(inp);

          const openedAt = Date.now();
          requestAnimationFrame(() => inp.focus());

          let committed = false;
          const commit = () => {
            if (committed) return;
            committed = true;
            const val = inp.value.trim();
            inp.remove();
            if (!val) return;
            wbRedoStack = [];
            if (isSticky) {
              wbElements.push({ id: String(Date.now()), type: 'sticky', x: Math.min(pt.x, canvas.width - 180), y: Math.min(pt.y, canvas.height - 120), w: 168, h: 112, text: val, bg: '#EAF2FF' });
            } else {
              wbElements.push({ id: String(Date.now()), type: 'text', x: pt.x, y: Math.max(20, pt.y), color: wbColor, text: val });
            }
            redrawMeetingWb();
            saveMeetingWb();
            const undoBtn = document.getElementById('mtg-wb-undo');
            if (undoBtn) undoBtn.disabled = wbElements.length === 0;
          };

          inp.addEventListener('pointerdown', (e) => e.stopPropagation());
          inp.addEventListener('keydown', (ke) => {
            if (ke.key === 'Enter') { ke.preventDefault(); commit(); }
            if (ke.key === 'Escape') { committed = true; inp.remove(); }
          });
          inp.addEventListener('blur', () => {
            if (Date.now() - openedAt < 220) {
              requestAnimationFrame(() => inp.focus());
              return;
            }
            commit();
          });
        };

        canvas.addEventListener('pointerdown', (ev) => {
          if (!canEditWhiteboard()) return;
          const pt = getPt(ev);
          if (wbTool === 'text' || wbTool === 'sticky') {
            ev.preventDefault();
            ev.stopPropagation();
            openInlineCanvasInput(pt, wbTool === 'sticky');
            return;
          }
          if (wbTool === 'select') {
            const hit = hitTestWbElement(pt);
            wbSelectedId = hit ? hit.id : null;
            wbDragOffset = hit ? { lastX: pt.x, lastY: pt.y, moved: false } : null;
            redrawMeetingWb();
            return;
          }
          if (wbTool === 'eraser') {
            wbDrawing = true;
            const hit = hitTestWbElement(pt);
            if (hit) {
              wbRedoStack.push(hit);
              wbElements = wbElements.filter((el) => el.id !== hit.id);
              redrawMeetingWb();
            }
            return;
          }
          wbDrawing = true;
          wbSelectedId = null;
          if (wbTool === 'pen' || wbTool === 'highlighter') {
            wbDraftEl = { id: String(Date.now()), type: wbTool, color: wbColor, width: wbStrokeWidth, points: [pt] };
          } else if (wbTool === 'rect' || wbTool === 'ellipse') {
            wbDraftEl = { id: String(Date.now()), type: wbTool, x: pt.x, y: pt.y, w: 0, h: 0, color: wbColor, width: wbStrokeWidth };
          } else if (wbTool === 'arrow' || wbTool === 'line') {
            wbDraftEl = { id: String(Date.now()), type: wbTool, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, color: wbColor, width: wbStrokeWidth };
          }
        });

        canvas.addEventListener('pointermove', (ev) => {
          const pt = getPt(ev);
          if (wbTool === 'select' && wbSelectedId && wbDragOffset) {
            const el = wbElements.find((x) => x.id === wbSelectedId);
            if (el) {
              moveWbElement(el, pt.x - wbDragOffset.lastX, pt.y - wbDragOffset.lastY);
              wbDragOffset.lastX = pt.x;
              wbDragOffset.lastY = pt.y;
              wbDragOffset.moved = true;
              redrawMeetingWb();
            }
            return;
          }
          if (wbTool === 'eraser' && wbDrawing) {
            const hit = hitTestWbElement(pt);
            if (hit) {
              wbRedoStack.push(hit);
              wbElements = wbElements.filter((el) => el.id !== hit.id);
              redrawMeetingWb();
            }
            return;
          }
          if (!wbDrawing || !wbDraftEl) return;
          if (wbDraftEl.type === 'pen' || wbDraftEl.type === 'highlighter') wbDraftEl.points.push(pt);
          else if (wbDraftEl.type === 'rect' || wbDraftEl.type === 'ellipse') { wbDraftEl.w = pt.x - wbDraftEl.x; wbDraftEl.h = pt.y - wbDraftEl.y; }
          else if (wbDraftEl.type === 'arrow' || wbDraftEl.type === 'line') { wbDraftEl.x2 = pt.x; wbDraftEl.y2 = pt.y; }
          redrawMeetingWb();
        });

        canvas.addEventListener('pointerup', () => {
          if (wbTool === 'select' && wbDragOffset) {
            const moved = wbDragOffset.moved;
            wbDragOffset = null;
            if (moved) saveMeetingWb();
            return;
          }
          if (wbTool === 'eraser' && wbDrawing) {
            wbDrawing = false;
            saveMeetingWb();
            const undoBtn = document.getElementById('mtg-wb-undo');
            const redoBtn = document.getElementById('mtg-wb-redo');
            if (undoBtn) undoBtn.disabled = wbElements.length === 0;
            if (redoBtn) redoBtn.disabled = wbRedoStack.length === 0;
            return;
          }
          if (!wbDrawing || !wbDraftEl) return;
          wbDrawing = false;
          wbRedoStack = [];
          wbElements.push(wbDraftEl);
          wbDraftEl = null;
          redrawMeetingWb();
          saveMeetingWb();
          const undoBtn = document.getElementById('mtg-wb-undo');
          const redoBtn = document.getElementById('mtg-wb-redo');
          if (undoBtn) undoBtn.disabled = wbElements.length === 0;
          if (redoBtn) redoBtn.disabled = wbRedoStack.length === 0;
        });
        redrawMeetingWb();
      }
      container.querySelectorAll('[data-mtg-wb-tool]').forEach((b) => b.addEventListener('click', () => { wbTool = b.getAttribute('data-mtg-wb-tool'); draw(); }));
      container.querySelectorAll('[data-mtg-wb-color]').forEach((b) => b.addEventListener('click', () => { wbColor = b.getAttribute('data-mtg-wb-color'); draw(); }));
      container.querySelectorAll('[data-mtg-wb-size]').forEach((b) => b.addEventListener('click', () => { wbStrokeWidth = Number(b.getAttribute('data-mtg-wb-size')); draw(); }));
      document.getElementById('mtg-wb-undo')?.addEventListener('click', () => {
        if (wbElements.length === 0) return;
        const popped = wbElements.pop();
        if (popped) wbRedoStack.push(popped);
        wbSelectedId = null;
        saveMeetingWb();
        draw();
      });
      document.getElementById('mtg-wb-redo')?.addEventListener('click', () => {
        if (wbRedoStack.length === 0) return;
        const restored = wbRedoStack.pop();
        if (restored) wbElements.push(restored);
        saveMeetingWb();
        draw();
      });
      document.getElementById('mtg-wb-zoom-in')?.addEventListener('click', () => { wbZoom = Math.min(1.75, Number((wbZoom + 0.25).toFixed(2))); draw(); });
      document.getElementById('mtg-wb-zoom-out')?.addEventListener('click', () => { wbZoom = Math.max(0.75, Number((wbZoom - 0.25).toFixed(2))); draw(); });
      document.getElementById('mtg-wb-zoom-reset')?.addEventListener('click', () => { wbZoom = 1; draw(); });
      document.getElementById('mtg-wb-clear')?.addEventListener('click', () => { wbRedoStack = [...wbElements]; wbElements = []; wbSelectedId = null; saveMeetingWb(); draw(); });
      document.getElementById('mtg-wb-export')?.addEventListener('click', () => {
        const c = document.getElementById('mtg-wb-canvas');
        if (!c) return;
        const a = document.createElement('a');
        a.download = `${meeting.room_code}-whiteboard.png`;
        a.href = c.toDataURL('image/png');
        a.click();
      });
    }

    document.getElementById('enable-av-btn')?.addEventListener('click', () => {
      const wantAudio = isPrivileged() ? !zoomSettings.muteOnJoin : (meeting.mute_upon_entry ? false : !zoomSettings.muteOnJoin);
      const wantVideo = isPrivileged() ? Boolean(meeting.host_video_on ?? 1) : Boolean(meeting.participant_video_on ?? 1);
      requestMedia(wantAudio, wantVideo);
    });
    document.getElementById('enable-audio-only-btn')?.addEventListener('click', () => requestMedia(true, false));
    document.getElementById('listen-only-btn')?.addEventListener('click', () => { avPromptDismissed = true; unlockRemoteAudioPlayback(); });
    document.getElementById('unblock-audio-btn')?.addEventListener('click', unlockRemoteAudioPlayback);
    document.getElementById('nat-admin-diag')?.addEventListener('click', () => { cleanupRoom(); navigate('/app/admin'); });

    container.querySelector('.zoom-shell')?.addEventListener('pointerdown', () => {
      if (audioPlayBlocked) unlockRemoteAudioPlayback();
    });

    container.querySelectorAll('[data-zoom-layout]').forEach((b) => {
      b.addEventListener('click', () => {
        viewLayout = b.getAttribute('data-zoom-layout');
        draw();
      });
    });
    document.getElementById('toggle-security-btn')?.addEventListener('click', () => {
      dockMenu = dockMenu === 'security' ? null : 'security';
      recMenuOpen = false;
      draw();
    });
    document.getElementById('toggle-reactions-btn')?.addEventListener('click', () => {
      dockMenu = dockMenu === 'reactions' ? null : 'reactions';
      recMenuOpen = false;
      draw();
    });
    document.getElementById('zoom-end-menu-btn')?.addEventListener('click', () => {
      dockMenu = dockMenu === 'end' ? null : 'end';
      recMenuOpen = false;
      draw();
    });
    document.getElementById('dock-sec-lock')?.addEventListener('change', (e) => {
      roomPerms.isLocked = e.target.checked;
      meeting.is_locked = roomPerms.isLocked ? 1 : 0;
      broadcastRoomPerms();
      draw();
    });
    document.getElementById('dock-sec-waiting')?.addEventListener('change', (e) => {
      roomPerms.waitingRoomEnabled = e.target.checked;
      meeting.waiting_room_enabled = roomPerms.waitingRoomEnabled ? 1 : 0;
      broadcastRoomPerms();
    });
    document.getElementById('dock-sec-share')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantShare = e.target.checked;
      broadcastRoomPerms();
    });
    document.getElementById('dock-sec-record')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantRecord = e.target.checked;
      broadcastRoomPerms();
    });
    document.getElementById('dock-sec-wb')?.addEventListener('change', (e) => {
      roomPerms.allowParticipantWhiteboard = e.target.checked;
      broadcastRoomPerms();
    });
    container.querySelectorAll('[data-send-react]').forEach((b) => {
      b.addEventListener('click', () => {
        const emoji = b.getAttribute('data-send-react');
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'meeting_reaction', emoji }));
        }
        dockMenu = null;
        draw();
      });
    });
    document.getElementById('toggle-raise-hand-btn')?.addEventListener('click', () => {
      const nextRaised = !raisedHands.has(ticketObj.participantId);
      if (nextRaised) raisedHands.add(ticketObj.participantId);
      else raisedHands.delete(ticketObj.participantId);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'meeting_reaction', handRaised: nextRaised }));
      }
      dockMenu = null;
      draw();
    });

    document.getElementById('toggle-mic-btn')?.addEventListener('click', async () => {
      if (!localStream || !localStream.getAudioTracks().some((t) => t.readyState === 'live')) return requestMedia(true, videoEnabled);
      audioEnabled = !audioEnabled;
      localStream.getAudioTracks().forEach((t) => { t.enabled = audioEnabled; });
      if (audioEnabled) {
        await syncAllPeersMediaTracks();
        unlockRemoteAudioPlayback();
        startAudioMeter();
      } else {
        stopAudioMeter();
      }
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      draw();
    });

    document.getElementById('toggle-cam-btn')?.addEventListener('click', async () => {
      if (!localStream || !localStream.getVideoTracks().some((t) => t.readyState === 'live')) return requestMedia(audioEnabled, true);
      videoEnabled = !videoEnabled;
      localStream.getVideoTracks().forEach((t) => { t.enabled = videoEnabled; });
      if (videoEnabled && !screenSharing) {
        await syncAllPeersMediaTracks();
      }
      unlockRemoteAudioPlayback();
      ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
      draw();
    });

    document.getElementById('toggle-screen-btn')?.addEventListener('click', async () => {
      const stopScreenShare = async () => {
        screenStream?.getTracks().forEach((t) => t.stop());
        screenStream = null;
        screenSharing = false;
        const camTrack = (videoEnabled && localStream?.getVideoTracks()?.[0]) || null;
        for (const pc of peers.values()) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
            || pc.getTransceivers().find((tr) => tr.receiver?.track?.kind === 'video')?.sender;
          if (sender) {
            try {
              await sender.replaceTrack(camTrack);
              optimizeSenderEncoding(sender, 'video', false);
            } catch { /* ignore */ }
          }
        }
        stageFocus = showWhiteboard ? 'whiteboard' : 'auto';
        ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
        draw();
      };

      if (screenSharing) {
        await stopScreenShare();
        return;
      }
      if (!canShareScreen()) {
        permModalType = 'screen_share';
        draw();
        return;
      }
      try {
        if (!navigator.mediaDevices?.getDisplayMedia) {
          throw new Error('Screen sharing requires a supported desktop browser.');
        }
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } },
          audio: false,
        });
        screenSharing = true;
        const screenTrack = screenStream.getVideoTracks()[0];
        if (screenTrack && 'contentHint' in screenTrack) {
          try { screenTrack.contentHint = 'detail'; } catch { /* ignore */ }
        }
        for (const [remoteId, pc] of peers.entries()) {
          const changed = await attachLocalTrackToPeer(pc, screenTrack, screenStream);
          if (changed && pc.signalingState === 'stable') {
            await negotiateWithPeer(remoteId, pc);
          }
        }
        screenTrack.onended = stopScreenShare;
        stageFocus = showWhiteboard ? 'split' : 'screen';
        ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'media_state', audioEnabled, videoEnabled, screenSharing }));
        draw();
      } catch (err) {
        showToast(`Screen sharing cancelled or unavailable: ${err.message}`, 'error');
      }
    });

    document.getElementById('toggle-rec-btn')?.addEventListener('click', () => {
      if (!canRecord()) {
        permModalType = 'recording';
        draw();
        return;
      }
      if (isPrivileged()) {
        recMenuOpen = !recMenuOpen;
        draw();
      } else {
        startBrowserRecording('local');
      }
    });
    document.getElementById('rec-mode-local')?.addEventListener('click', () => startBrowserRecording('local'));
    document.getElementById('rec-mode-cloud')?.addEventListener('click', () => startBrowserRecording('cloud'));
    document.getElementById('hud-rec-pause-btn')?.addEventListener('click', togglePauseRecording);
    document.getElementById('dock-rec-pause-btn')?.addEventListener('click', togglePauseRecording);
    document.getElementById('hud-rec-stop-btn')?.addEventListener('click', stopBrowserRecording);
    document.getElementById('dock-rec-stop-btn')?.addEventListener('click', stopBrowserRecording);
    document.getElementById('dismiss-local-rec')?.addEventListener('click', () => {
      if (latestLocalRecUrl) {
        try { URL.revokeObjectURL(latestLocalRecUrl); } catch { /* ignore */ }
        latestLocalRecUrl = '';
        latestLocalRecName = '';
      }
      draw();
    });

    document.getElementById('retry-upload-btn')?.addEventListener('click', () => { uploadRetryQueue?.(); });
    document.getElementById('host-start-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/start`, { method: 'POST', json: {} });
        meeting.status = 'live';
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('host-end-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/end`, { method: 'POST', json: {} });
        cleanupRoom();
        navigate(user ? '/app/meetings' : '/');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    document.getElementById('leave-room-btn')?.addEventListener('click', () => {
      cleanupRoom();
      navigate(user ? '/app/meetings' : '/');
    });

    document.getElementById('ack-consent-btn')?.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/consent`, {
          method: 'POST',
          headers: { 'x-participant-ticket': ticketObj.ticket },
          json: { participantId: ticketObj.participantId, consent: true },
        });
        showToast('Recording consent acknowledged.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('create-invite-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/invites`, {
          method: 'POST',
          json: {
            label: document.getElementById('inv-label').value,
            expiresInHours: Number(document.getElementById('inv-hours').value),
            allowGuests: document.getElementById('inv-guests').checked,
          },
        });
        latestInviteUrl = `${window.location.origin}/join/${res.token}`;
        showToast('New hashed invite token created.');
        await refreshRoomData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('copy-invite-btn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(latestInviteUrl);
      showToast('Invite link copied to clipboard.');
    });

    container.querySelectorAll('[data-revoke-inv]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiFetch(`/api/invites/${encodeURIComponent(btn.getAttribute('data-revoke-inv'))}/revoke`, { method: 'POST', json: {} });
          showToast('Invite token revoked.');
          await refreshRoomData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-p-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.getAttribute('data-p-act');
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/participants/${encodeURIComponent(btn.getAttribute('data-p-id'))}/action`, {
            method: 'POST',
            json: { action: act },
          });
          if (act === 'ask_unmute') showToast('Sent unmute prompt to participant.');
          await refreshRoomData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-p-bulk]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.getAttribute('data-p-bulk');
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/participants/__all__/action`, {
            method: 'POST',
            json: { action: act },
          });
          dockMenu = null;
          if (act === 'mute_all') showToast('Muted all participants.');
          else if (act === 'ask_unmute') showToast('Asked all muted participants to unmute.');
          else if (act === 'admit_all') showToast('Admitted all waiting participants.');
          else if (act === 'lower_all_hands') { raisedHands.clear(); showToast('Lowered all raised hands.'); }
          await refreshRoomData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    document.getElementById('ask-unmute-stay')?.addEventListener('click', () => {
      askUnmuteModal = null;
      draw();
    });
    document.getElementById('ask-unmute-accept')?.addEventListener('click', async () => {
      askUnmuteModal = null;
      await requestMedia(true, videoEnabled);
      draw();
    });

    if (activeDrawer === 'invites') {
      const populateRingSel = (usersList) => {
        const sel = document.getElementById('room-ring-user');
        if (!sel) return;
        const others = (usersList || []).filter((u) => u.id !== user?.id);
        sel.innerHTML = others.length
          ? others.map((u) => `<option value="${esc(u.id)}">${esc(u.name)} (${esc(u.role)})</option>`).join('')
          : '<option value="">No other active users</option>';
      };
      if (directoryUsersCache) populateRingSel(directoryUsersCache);
      else if (user) {
        apiFetch('/api/auth/users-directory').then((uRes) => {
          directoryUsersCache = uRes?.users || [];
          populateRingSel(directoryUsersCache);
        }).catch(() => {});
      }
      const sendRoomRing = async (callMode) => {
        const sel = document.getElementById('room-ring-user');
        const targetId = sel?.value;
        const targetName = sel?.selectedOptions?.[0]?.textContent?.replace(/\s*\([^)]*\)$/, '') || 'Participant';
        if (!targetId) { showToast('Select someone to call.', 'error'); return; }
        try {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/ring`, {
            method: 'POST',
            json: { targetUserId: targetId, callMode },
          });
          callingState = { targetUserIds: [targetId], targetName, callMode, isInstantCall: false, startedAt: Date.now() };
          if (!callingRingTimer) {
            callingRingTimer = setInterval(() => {
              if (!callingState) { stopCallingState(); return; }
              playZoomChime('chime');
            }, 4000);
          }
          showToast(`Ringing ${targetName} (${callMode} call)…`);
          draw();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
      document.getElementById('room-ring-audio-btn')?.addEventListener('click', () => sendRoomRing('audio'));
      document.getElementById('room-ring-video-btn')?.addEventListener('click', () => sendRoomRing('video'));
    }

    document.getElementById('caller-cancel-ring-btn')?.addEventListener('click', async () => {
      const prev = callingState;
      stopCallingState();
      try {
        await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/cancel-ring`, {
          method: 'POST',
          json: { targetUserIds: prev?.targetUserIds || [] },
        });
        if (prev?.isInstantCall && isHost) {
          await apiFetch(`/api/meetings/${encodeURIComponent(meeting.id)}/end`, { method: 'POST', json: {} }).catch(() => {});
          cleanupRoom();
          navigate(user ? '/app/meetings' : '/');
          return;
        }
      } catch { /* ignore */ }
      draw();
    });

    document.getElementById('room-chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('room-chat-input');
      const text = input.value.trim();
      if (!text || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'meeting_chat', body: text }));
      input.value = '';
    });
  }

  draw();

  if (callingState && !callingRingTimer) {
    callingRingTimer = setInterval(() => {
      if (!callingState) { stopCallingState(); return; }
      playZoomChime('chime');
    }, 4000);
  }
  if (ticketObj.status !== 'waiting' && meeting.status !== 'ended' && !joinChimePlayed) {
    joinChimePlayed = true;
    playZoomChime('join');
  }
  if (autoAvPref && ticketObj.status !== 'waiting' && meeting.status !== 'ended') {
    avPromptDismissed = true;
    requestMedia(Boolean(autoAvPref.audio), Boolean(autoAvPref.video));
  }
}
