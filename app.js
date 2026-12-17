(() => {
  const LS_KEY = 'pd_saved_pass_v1';
  const LS_STATE = 'pd_progress_v1';
  const LS_THEME = 'pd_theme_v1';
  const LS_SYNC = 'pd_sync_cfg_v1';
  const LS_UI = 'pd_ui_state_v1';
  const LS_FONT = 'pd_font_scale_v1';
  const SYNC_FILENAME = 'cadence_sync_v1.json';
  const FIREBASE_PROJECT_ID = 'cadence-deck';
  const FIREBASE_COLLECTION = 'cadence';
  const IDLE_LIMIT_MS = 60000;

  let pendingPairCode = null;
  if (window.location.hash && window.location.hash.includes('pair=')) {
    try {
      const params = new URLSearchParams(window.location.hash.slice(1));
      pendingPairCode = params.get('pair');
      history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
  }

  let DATA = null;
  let SESSION_PASS = null;
  let syncCfg = null;
  let syncPushTimer = null;
  let syncInFlight = false;
  let lastSyncPullAt = 0;
  let syncDirty = false;

  let progress = loadProgress();
  let lastActiveAt = Date.now();
  let windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  let unsavedSecTicks = 0;

  function loadFontScale() {
    try {
      const v = Number(localStorage.getItem(LS_FONT));
      if (v === 0 || v === 1 || v === 2) return v;
    } catch (_) {}
    return 1; // Default to A+ comfort size
  }

  function applyFontScale(s) {
    document.body.classList.remove('fs-0', 'fs-1', 'fs-2');
    document.body.classList.add('fs-' + s);
  }

  function fontBtnLabel() {
    if (ui.fontScale === 0) return 'A';
    if (ui.fontScale === 2) return 'A++';
    return 'A+';
  }

  function escHtml(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtText(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  }

  let ui = {
    tab: 'cards',
    deckIdx: 0,
    cardIdx: 0,
    flipped: false,
    duelSub: 'duel',
    duelFilter: 'ROUND10',
    duelRoundIds: [],
    duelIdx: 0,
    duelSessionPicks: {},
    duelRoundDone: false,
    duelRefreshPass: false,
    duelCombo: 0,
    trigFilter: 'ALL',
    trigSearch: '',
    quizFilter: 'ALL',
    qIdx: 0,
    pIdx: 0,
    pView: 'step',
    pStep: 0,
    pThreshold: 0.50,
    fontScale: loadFontScale(),
    timerOn: true,
    secLeft: 120,
    timerHandle: null,
    didInitialResume: false,
    showTimeDrawer: false,
    drawerTab: 'log',
    showSyncDrawer: false,
    showUtilMenu: false,
    showPasteBox: false,
    syncStatus: 'idle',
    syncMsg: '',
    lastSyncedAt: 0,
    picker: null,
    showArchivedDecks: false,
    showArchivedPrinciples: false,
    showQueueDrawer: false,
    queueTab: 'card',
    selectedText: '',
    queueStatus: '',
    queueStatusKind: '',
    queueCustomInput: '',
    labState: {}
  };

  applyFontScale(ui.fontScale);

  function saveUiState() {
    if (!DATA) return;
    try {
      const decks = getAllDecks();
      const curDeckId = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx])
        ? decks[ui.deckIdx].id
        : null;
      const curPId = (DATA.principles && DATA.principles[ui.pIdx])
        ? DATA.principles[ui.pIdx].id
        : null;
      localStorage.setItem(LS_UI, JSON.stringify({
        tab: ui.tab,
        deckIdx: ui.deckIdx,
        deckId: curDeckId,
        cardIdx: ui.cardIdx,
        duelSub: ui.duelSub,
        duelFilter: ui.duelFilter,
        duelRoundIds: ui.duelRoundIds,
        duelIdx: ui.duelIdx,
        trigFilter: ui.trigFilter,
        quizFilter: ui.quizFilter,
        qIdx: ui.qIdx,
        pIdx: ui.pIdx,
        pId: curPId,
        pView: ui.pView,
        pStep: ui.pStep,
        timerOn: ui.timerOn
      }));
    } catch (_) {}
  }

  function loadSavedUiState() {
    try {
      const raw = localStorage.getItem(LS_UI);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function syncThemeColorMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', document.body.classList.contains('light') ? '#f8f9fc' : '#0a0c10');
  }

  if (localStorage.getItem(LS_THEME) === 'light') {
    document.body.classList.add('light');
  }
  syncThemeColorMeta();

  const UI_ICONS = {
    cards: (active) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="${active ? 'currentColor' : 'none'}" fill-opacity="${active ? '0.2' : '0'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="15" height="13" rx="2.5"/><path d="M7 6V4.5A1.5 1.5 0 0 1 8.5 3h11A1.5 1.5 0 0 1 21 4.5v10A1.5 1.5 0 0 1 19.5 16H18" fill="none"/></svg>`,
    duel: (active) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 10-12h-7l0-8z" ${active ? 'fill="currentColor" fill-opacity="0.22"' : ''}/></svg>`,
    practice: (active) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5" ${active ? 'fill="currentColor" fill-opacity="0.22"' : ''}/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>`,
    principles: (active) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.7.5 1 1.3 1 2.3h6c0-1 .3-1.8 1-2.3A7 7 0 0 0 12 2z" ${active ? 'fill="currentColor" fill-opacity="0.22"' : ''}/></svg>`,
    flame: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2.2c.5 3.1-1.3 5.2-2.7 6.8-1.1 1.2-1.8 2.4-1.8 3.9 0 1.6 1.2 2.9 2.9 2.9 1.9 0 3.2-1.5 3.2-3.5 0-1-.3-2.1-.9-3.1 2.5 1.3 4.3 3.9 4.3 6.9 0 3.9-3.1 6.9-7 6.9s-7-3-7-6.9c0-3.2 1.8-5.9 4.2-8.2 1.8-1.7 3.8-3.4 4.8-5.7z"/></svg>`,
    gear: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>`,
    rules: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h12M4 18h8"/></svg>`,
    bolt: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 10-12h-7l0-8z"/></svg>`
  };

  let swReg = null;
  let swReloading = false;
  if ('serviceWorker' in navigator) {
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (swReloading) return;
      swReloading = true;
      try {
        if (DATA) {
          saveUiState();
          saveProgress(false);
        }
      } catch (_) {}
      window.location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
        .then(reg => {
          swReg = reg;
          reg.update().catch(() => {});
        })
        .catch(() => {});
    });
  }

  function localDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatCalmMinutes(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    if (s === 0) return '0m';
    if (s < 60) return '< 1m';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }

  function formatDateHeading(dk, todayKey, yestKey) {
    const parts = dk.split('-').map(Number);
    const dt = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
    const label = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    if (dk === todayKey) return `Today • ${label}`;
    if (dk === yestKey) return `Yesterday • ${label}`;
    return label;
  }

  function normalizeProgress(parsed = {}) {
    return {
      flaggedCards: parsed.flaggedCards || {},
      doneCards: parsed.doneCards || {},
      doneRules: parsed.doneRules || {},
      donePrinciples: parsed.donePrinciples || {},
      doneDuels: parsed.doneDuels || {},
      trickyDuels: parsed.trickyDuels || {},
      answers: parsed.answers || {},
      missedQs: parsed.missedQs || {},
      doneDays: parsed.doneDays || {},
      dailyActivity: parsed.dailyActivity || {},
      dailySeconds: parsed.dailySeconds || {},
      cardMeta: parsed.cardMeta || {},
      ruleMeta: parsed.ruleMeta || {},
      principleMeta: parsed.principleMeta || {},
      duelMeta: parsed.duelMeta || {},
      qMeta: parsed.qMeta || {},
      dayMeta: parsed.dayMeta || {},
      itemStats: parsed.itemStats || {},
      termQueue: Array.isArray(parsed.termQueue) ? parsed.termQueue : [],
      termQueueUpdatedAt: parsed.termQueueUpdatedAt || 0,
      customDecks: Array.isArray(parsed.customDecks) ? parsed.customDecks : [],
      deletedCustomDecks: parsed.deletedCustomDecks || {},
      aiConfig: {
        key: (parsed.aiConfig && typeof parsed.aiConfig.key === 'string') ? parsed.aiConfig.key : '',
        model: (parsed.aiConfig && typeof parsed.aiConfig.model === 'string') ? parsed.aiConfig.model : '',
        updatedAt: (parsed.aiConfig && parsed.aiConfig.updatedAt) || 0
      },
      lastDeckIdx: parsed.lastDeckIdx || 0,
      lastCardIdx: parsed.lastCardIdx || 0
    };
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(LS_STATE);
      if (raw) return normalizeProgress(JSON.parse(raw));
    } catch (_) {}
    return normalizeProgress({});
  }

  function mergeProgress(localRaw, remoteRaw) {
    const a = normalizeProgress(localRaw);
    const b = normalizeProgress(remoteRaw);
    const out = normalizeProgress({});

    // Union of mastered cards
    Object.keys({ ...a.doneCards, ...b.doneCards }).forEach(k => {
      if (a.doneCards[k] || b.doneCards[k]) out.doneCards[k] = true;
    });

    // Timestamp-aware merge for saved/flagged cards
    Object.keys({ ...a.flaggedCards, ...b.flaggedCards, ...a.cardMeta, ...b.cardMeta }).forEach(k => {
      const ta = a.cardMeta[k] || 0;
      const tb = b.cardMeta[k] || 0;
      if (ta > tb) {
        if (a.flaggedCards[k]) out.flaggedCards[k] = true;
        out.cardMeta[k] = ta;
      } else if (tb > ta) {
        if (b.flaggedCards[k]) out.flaggedCards[k] = true;
        out.cardMeta[k] = tb;
      } else {
        if (a.flaggedCards[k] || b.flaggedCards[k]) out.flaggedCards[k] = true;
        if (ta) out.cardMeta[k] = ta;
      }
    });

    // Timestamp-aware merge for completed rules
    Object.keys({ ...a.doneRules, ...b.doneRules, ...a.ruleMeta, ...b.ruleMeta }).forEach(k => {
      const ta = a.ruleMeta[k] || 0;
      const tb = b.ruleMeta[k] || 0;
      if (ta > tb) {
        if (a.doneRules[k]) out.doneRules[k] = true;
        out.ruleMeta[k] = ta;
      } else if (tb > ta) {
        if (b.doneRules[k]) out.doneRules[k] = true;
        out.ruleMeta[k] = tb;
      } else {
        if (a.doneRules[k] || b.doneRules[k]) out.doneRules[k] = true;
        if (ta) out.ruleMeta[k] = ta;
      }
    });

    // Timestamp-aware merge for understood principles
    Object.keys({ ...a.donePrinciples, ...b.donePrinciples, ...a.principleMeta, ...b.principleMeta }).forEach(k => {
      const ta = a.principleMeta[k] || 0;
      const tb = b.principleMeta[k] || 0;
      if (ta > tb) {
        if (a.donePrinciples[k]) out.donePrinciples[k] = true;
        out.principleMeta[k] = ta;
      } else if (tb > ta) {
        if (b.donePrinciples[k]) out.donePrinciples[k] = true;
        out.principleMeta[k] = tb;
      } else {
        if (a.donePrinciples[k] || b.donePrinciples[k]) out.donePrinciples[k] = true;
        if (ta) out.principleMeta[k] = ta;
      }
    });

    // Timestamp-aware merge for binary duels
    Object.keys({ ...a.doneDuels, ...b.doneDuels, ...a.trickyDuels, ...b.trickyDuels, ...a.duelMeta, ...b.duelMeta }).forEach(k => {
      const ta = a.duelMeta[k] || 0;
      const tb = b.duelMeta[k] || 0;
      if (ta > tb) {
        if (a.doneDuels[k]) out.doneDuels[k] = true;
        if (a.trickyDuels[k]) out.trickyDuels[k] = true;
        out.duelMeta[k] = ta;
      } else if (tb > ta) {
        if (b.doneDuels[k]) out.doneDuels[k] = true;
        if (b.trickyDuels[k]) out.trickyDuels[k] = true;
        out.duelMeta[k] = tb;
      } else {
        if (a.doneDuels[k] || b.doneDuels[k]) out.doneDuels[k] = true;
        if ((a.trickyDuels[k] || b.trickyDuels[k]) && !out.doneDuels[k]) out.trickyDuels[k] = true;
        if (ta) out.duelMeta[k] = ta;
      }
    });

    // Timestamp-aware merge for practice answers & missed items
    Object.keys({ ...a.answers, ...b.answers, ...a.qMeta, ...b.qMeta }).forEach(k => {
      const ta = a.qMeta[k] || 0;
      const tb = b.qMeta[k] || 0;
      if (ta > tb) {
        if (a.answers[k] !== undefined) out.answers[k] = a.answers[k];
        if (a.missedQs[k]) out.missedQs[k] = true;
        out.qMeta[k] = ta;
      } else if (tb > ta) {
        if (b.answers[k] !== undefined) out.answers[k] = b.answers[k];
        if (b.missedQs[k]) out.missedQs[k] = true;
        out.qMeta[k] = tb;
      } else {
        const pick = a.answers[k] !== undefined ? a.answers[k] : b.answers[k];
        if (pick !== undefined) out.answers[k] = pick;
        if (a.missedQs[k] || b.missedQs[k]) out.missedQs[k] = true;
        if (ta) out.qMeta[k] = ta;
      }
    });

    // Timestamp-aware merge for plan checklist days
    Object.keys({ ...a.doneDays, ...b.doneDays, ...a.dayMeta, ...b.dayMeta }).forEach(k => {
      const ta = a.dayMeta[k] || 0;
      const tb = b.dayMeta[k] || 0;
      if (ta > tb) {
        if (a.doneDays[k]) out.doneDays[k] = true;
        out.dayMeta[k] = ta;
      } else if (tb > ta) {
        if (b.doneDays[k]) out.doneDays[k] = true;
        out.dayMeta[k] = tb;
      } else {
        if (a.doneDays[k] || b.doneDays[k]) out.doneDays[k] = true;
        if (ta) out.dayMeta[k] = ta;
      }
    });

    // Per-day max for study activity & background minutes
    Object.keys({ ...a.dailyActivity, ...b.dailyActivity }).forEach(dk => {
      const v = Math.max(a.dailyActivity[dk] || 0, b.dailyActivity[dk] || 0);
      if (v > 0) out.dailyActivity[dk] = v;
    });
    Object.keys({ ...a.dailySeconds, ...b.dailySeconds }).forEach(dk => {
      const v = Math.max(a.dailySeconds[dk] || 0, b.dailySeconds[dk] || 0);
      if (v > 0) out.dailySeconds[dk] = v;
    });

    // Persistent attempt & miss history per quiz/duel item
    Object.keys({ ...a.itemStats, ...b.itemStats }).forEach(k => {
      const sa = a.itemStats[k];
      const sb = b.itemStats[k];
      if (!sa && !sb) return;
      if (sa && !sb) { out.itemStats[k] = { ...sa }; return; }
      if (!sa && sb) { out.itemStats[k] = { ...sb }; return; }
      const la = sa.lastAt || 0;
      const lb = sb.lastAt || 0;
      const newer = lb > la ? sb : sa;
      out.itemStats[k] = {
        tries: Math.max(sa.tries || 0, sb.tries || 0),
        misses: Math.max(sa.misses || 0, sb.misses || 0),
        streak: la === lb ? Math.max(sa.streak || 0, sb.streak || 0) : (newer.streak || 0),
        lastAt: Math.max(la, lb),
        lastMissAt: Math.max(sa.lastMissAt || 0, sb.lastMissAt || 0)
      };
    });

    // Timestamp-aware merge for Deep-Dive Term Queue
    const qaAt = a.termQueueUpdatedAt || 0;
    const qbAt = b.termQueueUpdatedAt || 0;
    if (qaAt > qbAt) {
      out.termQueue = a.termQueue.map(x => ({ ...x }));
      out.termQueueUpdatedAt = qaAt;
    } else if (qbAt > qaAt) {
      out.termQueue = b.termQueue.map(x => ({ ...x }));
      out.termQueueUpdatedAt = qbAt;
    } else {
      const seenT = new Set();
      const mergedQ = [];
      [...a.termQueue, ...b.termQueue].forEach(item => {
        if (!item || !item.term) return;
        const norm = item.term.trim().toLowerCase();
        if (!norm || seenT.has(norm)) return;
        seenT.add(norm);
        mergedQ.push({ ...item });
      });
      out.termQueue = mergedQ;
      out.termQueueUpdatedAt = qaAt;
    }

    // Tombstone-aware union merge for custom generated decks
    Object.keys({ ...a.deletedCustomDecks, ...b.deletedCustomDecks }).forEach(id => {
      const ts = Math.max(a.deletedCustomDecks[id] || 0, b.deletedCustomDecks[id] || 0);
      if (ts > 0) out.deletedCustomDecks[id] = ts;
    });
    const deckMap = {};
    [...a.customDecks, ...b.customDecks].forEach(dk => {
      if (!dk || !dk.id || !Array.isArray(dk.cards)) return;
      const delTs = out.deletedCustomDecks[dk.id] || 0;
      if (delTs && delTs >= (dk.createdAt || 0)) return;
      if (!deckMap[dk.id] || (dk.createdAt || 0) >= (deckMap[dk.id].createdAt || 0)) {
        deckMap[dk.id] = { ...dk, cards: dk.cards.map(c => ({ ...c })) };
      }
    });
    out.customDecks = Object.values(deckMap).sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));

    // Timestamp-aware merge for encrypted AI generator settings
    const aiA = a.aiConfig || { key: '', model: '', updatedAt: 0 };
    const aiB = b.aiConfig || { key: '', model: '', updatedAt: 0 };
    if ((aiA.updatedAt || 0) > (aiB.updatedAt || 0)) {
      out.aiConfig = { ...aiA };
    } else if ((aiB.updatedAt || 0) > (aiA.updatedAt || 0)) {
      out.aiConfig = { ...aiB };
    } else {
      out.aiConfig = {
        key: aiA.key || aiB.key || '',
        model: aiA.model || aiB.model || '',
        updatedAt: aiA.updatedAt || aiB.updatedAt || 0
      };
    }

    return out;
  }

  function getItemStat(prefix, id) {
    const key = `${prefix}:${id}`;
    const raw = (progress.itemStats && progress.itemStats[key]) || null;
    if (raw) {
      return {
        tries: raw.tries || 0,
        misses: raw.misses || 0,
        streak: raw.streak || 0,
        lastAt: raw.lastAt || 0,
        lastMissAt: raw.lastMissAt || 0
      };
    }
    // Seed transparently from legacy missedQs / trickyDuels / answers if no stat entry exists yet
    if (prefix === 'q') {
      const missed = !!progress.missedQs[id];
      const answered = progress.answers[id] !== undefined;
      if (missed) return { tries: 1, misses: 1, streak: 0, lastAt: progress.qMeta[id] || 0, lastMissAt: progress.qMeta[id] || 0 };
      if (answered) return { tries: 1, misses: 0, streak: 1, lastAt: progress.qMeta[id] || 0, lastMissAt: 0 };
    } else if (prefix === 'd') {
      if (progress.trickyDuels[id]) return { tries: 1, misses: 1, streak: 0, lastAt: progress.duelMeta[id] || 0, lastMissAt: progress.duelMeta[id] || 0 };
      if (progress.doneDuels[id]) return { tries: 1, misses: 0, streak: 1, lastAt: progress.duelMeta[id] || 0, lastMissAt: 0 };
    }
    return { tries: 0, misses: 0, streak: 0, lastAt: 0, lastMissAt: 0 };
  }

  function recordItemAttempt(prefix, id, isCorrect) {
    if (!progress.itemStats) progress.itemStats = {};
    const key = `${prefix}:${id}`;
    const prev = getItemStat(prefix, id);
    const now = Date.now();
    const next = {
      tries: prev.tries + 1,
      misses: prev.misses + (isCorrect ? 0 : 1),
      streak: isCorrect ? prev.streak + 1 : 0,
      lastAt: now,
      lastMissAt: isCorrect ? prev.lastMissAt : now
    };
    progress.itemStats[key] = next;
    return { ...next, hadPriorMiss: prev.misses > 0 };
  }

  function saveProgress(triggerCloud = false) {
    try {
      localStorage.setItem(LS_STATE, JSON.stringify(progress));
      unsavedSecTicks = 0;
    } catch (_) {}
    if (triggerCloud && syncCfg) {
      syncDirty = true;
      scheduleCloudPush();
    }
  }

  function recordStudyAction(amount = 1) {
    const k = localDateKey();
    progress.dailyActivity[k] = (progress.dailyActivity[k] || 0) + amount;
    lastActiveAt = Date.now();
    saveProgress(true);
  }

  function isDayActive(dk) {
    const reps = (progress.dailyActivity && progress.dailyActivity[dk]) || 0;
    const secs = (progress.dailySeconds && progress.dailySeconds[dk]) || 0;
    return reps > 0 || secs >= 60;
  }

  function computeStreakStats() {
    const act = progress.dailyActivity || {};
    const secs = progress.dailySeconds || {};
    const today = new Date();
    const todayKey = localDateKey(today);
    const todayReps = act[todayKey] || 0;
    const todaySecs = secs[todayKey] || 0;
    const totalSecs = Object.values(secs).reduce((sum, v) => sum + (v || 0), 0);
    const studiedToday = isDayActive(todayKey);

    let streak = 0;
    let cursor = new Date(today);
    if (studiedToday) {
      while (isDayActive(localDateKey(cursor))) {
        streak++;
        cursor.setDate(cursor.getDate() - 1);
      }
    } else {
      cursor.setDate(cursor.getDate() - 1);
      while (isDayActive(localDateKey(cursor))) {
        streak++;
        cursor.setDate(cursor.getDate() - 1);
      }
    }

    const dayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    const week = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dk = localDateKey(d);
      week.push({
        dk,
        label: dayLetters[d.getDay()],
        lit: isDayActive(dk),
        isToday: i === 0
      });
    }

    const displayStreak = studiedToday ? streak : (streak > 0 ? streak + 1 : 0);

    return { streak, displayStreak, todayReps, todaySecs, totalSecs, studiedToday, week };
  }

  function markUserInteraction() {
    lastActiveAt = Date.now();
    windowFocused = true;
  }

  ['pointerdown', 'touchstart', 'keydown', 'scroll'].forEach(evt => {
    window.addEventListener(evt, markUserInteraction, { passive: true, capture: true });
  });

  window.addEventListener('focus', () => {
    windowFocused = true;
    lastActiveAt = Date.now();
    if (DATA && syncCfg && (Date.now() - lastSyncPullAt > 20000)) {
      syncWithCloud({ silent: true });
    }
  });

  window.addEventListener('blur', () => {
    windowFocused = false;
    if (DATA) saveUiState();
    if (unsavedSecTicks > 0) saveProgress(false);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
      lastActiveAt = Date.now();
      if (swReg) swReg.update().catch(() => {});
      if (DATA && syncCfg && (Date.now() - lastSyncPullAt > 15000)) {
        syncWithCloud({ silent: true });
      }
    } else {
      windowFocused = false;
      if (DATA) saveUiState();
      if (unsavedSecTicks > 0) saveProgress(false);
      if (syncDirty && syncCfg) flushCloudPushKeepalive();
    }
  });

  window.addEventListener('pagehide', () => {
    if (DATA) saveUiState();
    if (unsavedSecTicks > 0) saveProgress(false);
    if (syncDirty && syncCfg) flushCloudPushKeepalive();
  });

  // Silent background study-time tracker (pauses immediately on tab switch, unfocused window, or 60s idle)
  setInterval(() => {
    if (!DATA) return;
    if (document.visibilityState !== 'visible') return;
    if (!windowFocused || (typeof document.hasFocus === 'function' && !document.hasFocus())) return;
    if ((Date.now() - lastActiveAt) >= IDLE_LIMIT_MS) return;

    const tk = localDateKey();
    const wasLit = isDayActive(tk);
    progress.dailySeconds[tk] = (progress.dailySeconds[tk] || 0) + 1;
    unsavedSecTicks++;
    if (unsavedSecTicks >= 5) saveProgress(false);

    const nowLit = isDayActive(tk);
    const todaySecs = progress.dailySeconds[tk];

    if (todaySecs % 60 === 0 && syncCfg) {
      syncDirty = true;
      scheduleCloudPush();
    }

    if (!wasLit && nowLit) {
      const stats = computeStreakStats();
      const chipEl = document.getElementById('streak-open-btn');
      const countEl = document.getElementById('streak-count-label');
      if (chipEl) chipEl.classList.remove('cold');
      if (countEl) countEl.innerHTML = `<span class="streak-fire">🔥</span> ${stats.displayStreak}d`;
      const dFire = document.getElementById('drawer-streak-fire');
      const dStreakVal = document.getElementById('drawer-streak-val');
      if (dFire) dFire.classList.remove('cold');
      if (dStreakVal) dStreakVal.style.color = 'var(--warn)';
      saveProgress(true);
    }

    if (ui.showTimeDrawer && todaySecs % 60 === 0) {
      const totalSecs = Object.values(progress.dailySeconds).reduce((s, v) => s + (v || 0), 0);
      const dToday = document.getElementById('drawer-today-time');
      const dTotal = document.getElementById('drawer-total-time');
      const rTime = document.getElementById('today-row-time');
      const rBar = document.getElementById('today-row-bar');
      if (dToday) dToday.textContent = formatCalmMinutes(todaySecs);
      if (dTotal) dTotal.textContent = formatCalmMinutes(totalSecs);
      if (rTime) rTime.textContent = formatCalmMinutes(todaySecs);
      if (rBar) rBar.style.width = `${Math.min(100, Math.round((todaySecs / 3600) * 100))}%`;
    }
  }, 1000);

  function isDeckComplete(deck) {
    return deck.cards.length > 0 && deck.cards.every(c => !!progress.doneCards[c.id]);
  }

  function deckDoneCount(deck) {
    return deck.cards.filter(c => !!progress.doneCards[c.id]).length;
  }

  function getAllDecks() {
    if (!DATA || !Array.isArray(DATA.decks)) return [];
    const baseActive = DATA.decks.filter(d => !d.archived).map(d => ({ ...d }));
    const baseArchived = DATA.decks.filter(d => !!d.archived);
    const tombstones = (progress && progress.deletedCustomDecks) || {};
    const customs = ((progress && Array.isArray(progress.customDecks)) ? progress.customDecks : [])
      .filter(dk => dk && dk.id && Array.isArray(dk.cards) && dk.cards.length > 0 && !(tombstones[dk.id] && tombstones[dk.id] >= (dk.createdAt || 0)))
      .slice()
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    const mergedActive = baseActive.slice();
    const insertedCountAfter = {};
    customs.forEach(cd => {
      const copy = { ...cd, custom: true, archived: false };
      if (cd.afterDeckId) {
        const anchorIdx = mergedActive.findIndex(d => d.id === cd.afterDeckId);
        if (anchorIdx !== -1) {
          const offset = insertedCountAfter[cd.afterDeckId] || 0;
          mergedActive.splice(anchorIdx + 1 + offset, 0, copy);
          insertedCountAfter[cd.afterDeckId] = offset + 1;
          return;
        }
      }
      mergedActive.push(copy);
    });

    const useFpNum = baseActive.length > 0 && /^FP\s+\d+/.test(baseActive[0].days || '');
    const numberedActive = mergedActive.map((d, idx) => (
      useFpNum ? { ...d, days: `FP ${idx + 1}` } : d
    ));

    return [...numberedActive, ...baseArchived];
  }

  function isTermQueued(term) {
    const norm = String(term || '').trim().toLowerCase();
    if (!norm || !progress || !Array.isArray(progress.termQueue)) return false;
    return progress.termQueue.some(item => (item.term || '').trim().toLowerCase() === norm);
  }

  function addQueuedTerm(rawTerm, card, deck) {
    const clean = String(rawTerm || '').replace(/\s+/g, ' ').replace(/^[\s"'`•\-–—:;,.!?()]+|[\s"'`•\-–—:;,.!?()]+$/g, '').trim();
    if (clean.length < 2) return false;
    const term = clean.slice(0, 64);
    if (isTermQueued(term)) return false;
    if (!Array.isArray(progress.termQueue)) progress.termQueue = [];
    const snippet = card ? `${card.q || ''} ${(card.tip || '')}`.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
    progress.termQueue.push({
      id: `tq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      term,
      sourceDeckId: deck ? deck.id : '',
      sourceDeckLabel: deck ? deck.days : '',
      sourceCardId: card ? card.id : '',
      sourceContext: snippet,
      addedAt: Date.now()
    });
    progress.termQueueUpdatedAt = Date.now();
    saveProgress(true);
    return true;
  }

  function toggleQueuedTerm(rawTerm, card, deck) {
    const norm = String(rawTerm || '').trim().toLowerCase();
    if (!norm) return;
    if (!Array.isArray(progress.termQueue)) progress.termQueue = [];
    const idx = progress.termQueue.findIndex(item => (item.term || '').trim().toLowerCase() === norm);
    if (idx !== -1) {
      progress.termQueue.splice(idx, 1);
      progress.termQueueUpdatedAt = Date.now();
      saveProgress(true);
    } else {
      addQueuedTerm(rawTerm, card, deck);
    }
  }

  function removeQueuedTerm(id) {
    if (!Array.isArray(progress.termQueue)) return;
    progress.termQueue = progress.termQueue.filter(item => item.id !== id);
    progress.termQueueUpdatedAt = Date.now();
    saveProgress(true);
  }

  function clearTermQueue() {
    progress.termQueue = [];
    progress.termQueueUpdatedAt = Date.now();
    saveProgress(true);
  }

  function pruneFulfilledQueueTerms(triggerSync = false) {
    if (!DATA || !Array.isArray(DATA.fulfilledTerms) || !DATA.fulfilledTerms.length) return false;
    if (!progress || !Array.isArray(progress.termQueue) || !progress.termQueue.length) return false;
    const normKey = s => String(s || '').trim().toLowerCase().replace(/[’']/g, "'");
    const fulfilledMap = {};
    DATA.fulfilledTerms.forEach(entry => {
      if (!entry || !entry.term) return;
      const k = normKey(entry.term);
      const at = Number(entry.at) || 0;
      if (!fulfilledMap[k] || at > fulfilledMap[k]) fulfilledMap[k] = at;
    });
    const before = progress.termQueue.length;
    progress.termQueue = progress.termQueue.filter(item => {
      const k = normKey(item && item.term);
      const doneAt = fulfilledMap[k];
      if (!doneAt) return true;
      const addedAt = Number(item && item.addedAt) || 0;
      return addedAt > doneAt;
    });
    if (progress.termQueue.length !== before) {
      progress.termQueueUpdatedAt = Date.now();
      saveProgress(triggerSync);
      return true;
    }
    return false;
  }

  function extractCardTerms(card) {
    if (!card) return [];
    const seen = new Set();
    const out = [];
    const stopPhrases = new Set([
      'what it is', 'how it works', 'why it matters', 'the catch', 'the problem',
      'the core problem', 'the analogy', 'the fix', 'the real fix', 'the magic',
      'the trade-off', 'the tradeoff', 'the result', 'the handoff', 'the diagnosis',
      'key reality', 'its superpower', 'its ceiling', 'why mixed', 'the right way',
      'bonus', 'without prefetching', 'with prefetching', 'serving', 'training',
      'fix', 'result', 'step 1', 'step 2', 'step 3', 'way 1', 'way 2', 'way 3',
      'pattern 1', 'pattern 2', 'pattern 3'
    ]);
    const stopAcronyms = new Set([
      'IS', 'IN', 'ON', 'AT', 'BY', 'AS', 'AN', 'OR', 'IT', 'IF', 'SO', 'DO',
      'UP', 'NO', 'TO', 'OF', 'VS', 'OK', 'MB', 'GB', 'TB', 'KB', 'MS', 'HR',
      'THE', 'AND', 'FOR', 'NOT', 'YOU', 'ALL', 'ANY', 'ONE', 'TWO', 'NEW',
      'NOW', 'OUT', 'USE', 'CAN', 'ARE', 'BUT', 'HOW', 'WHY', 'WHO', 'WHEN',
      'WITH', 'ONLY', 'NEVER', 'ALWAYS', 'FIRST', 'LAST', 'SAME', 'MOST',
      'JUST', 'MORE', 'LESS', 'EACH', 'BOTH', 'INTO', 'OVER', 'FROM', 'THAT',
      'THIS', 'YOUR', 'THEM', 'THEY', 'HERE', 'ALSO', 'EVEN', 'LIKE', 'VERY',
      'MUST', 'WILL', 'NEED', 'FAST', 'ZERO', 'HUGE', 'TINY', 'REAL', 'LIVE',
      'FREE', 'AUTO', 'BEST', 'FULL', 'HALF', 'HIGH', 'LOW', 'BIG', 'OLD',
      'WORSE', 'WINS', 'TRAP', 'COST', 'TIME', 'DATA', 'CODE', 'STEP', 'CARD',
      'BRAIN', 'DATASET', 'AFTER', 'BEFORE', 'WHILE', 'WHERE', 'WHICH', 'RIGHT',
      'WRONG', 'ALREADY', 'EXACT', 'EXACTLY', 'EVERY', 'SINGLE', 'SIMPLE',
      'SUPER', 'CHEAP', 'QUICK', 'SMALL', 'LARGE', 'HEAVY', 'LIGHT', 'CLEAN',
      'SAFE', 'OPEN', 'NEXT', 'BACK', 'DOWN', 'STOP', 'WAIT', 'SAVE', 'LOAD',
      'READ', 'MAKE', 'KEEP', 'SKIP', 'HOLD', 'SPLIT', 'PACK', 'FEED', 'PULL',
      'PUSH', 'ERROR', 'NONE', 'TRUE', 'FALSE'
    ]);

    const pushCandidate = raw => {
      let s = String(raw || '')
        .replace(/^(\d+\.\s*|step\s+\d+\s*[—\-:]\s*|way\s+\d+\s*[—\-:]\s*)/i, '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .replace(/[:;,.!?—\-]+$/g, '')
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (s.includes(' — ')) s = s.split(' — ')[0].trim();
      if (s.includes(' vs. ') || s.includes(' vs ')) return;
      if (s.length < 2 || s.length > 34) return;
      const lower = s.toLowerCase();
      if (stopPhrases.has(lower)) return;
      if (/analogy$/i.test(s)) return;
      if (/^(what|why|how|when|where|step|way|pattern|problem)\b/i.test(s)) return;
      if (/^\d/.test(s)) return;
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push(s);
    };

    const fullText = `${card.q || ''}\n${card.a || ''}\n${card.tip || ''}`;
    const boldRe = /\*\*([^*\n]+)\*\*/g;
    let m;
    while ((m = boldRe.exec(card.a || '')) !== null) {
      pushCandidate(m[1]);
    }

    const tokenRe = /\b([A-Z]{2,}[0-9A-Z\-]*|[A-Z]{1,2}[a-z]+[A-Z][A-Za-z0-9]*)\b/g;
    while ((m = tokenRe.exec(fullText)) !== null) {
      const tok = m[1];
      if (tok.length >= 2 && tok.length <= 16 && !stopAcronyms.has(tok.toUpperCase())) {
        pushCandidate(tok);
      }
    }

    return out.slice(0, 10);
  }

  function resolveQueueAnchorDeck() {
    const decks = getAllDecks();
    const curDeck = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx] && !decks[ui.deckIdx].archived)
      ? decks[ui.deckIdx]
      : null;
    if (curDeck) return curDeck;
    const lastQueued = progress.termQueue && progress.termQueue[progress.termQueue.length - 1];
    if (lastQueued && lastQueued.sourceDeckId) {
      const found = decks.find(d => d.id === lastQueued.sourceDeckId && !d.archived);
      if (found) return found;
    }
    const active = decks.filter(d => !d.archived);
    return active[0] || decks[0] || null;
  }

  function buildChatCopyText(anchorDeck) {
    const queue = progress.termQueue || [];
    const afterLabel = anchorDeck ? `${anchorDeck.days} (${anchorDeck.title})` : 'my current deck';
    const nextNumMatch = anchorDeck && /^FP\s+(\d+)/.exec(anchorDeck.days || '');
    const nextNum = nextNumMatch ? Number(nextNumMatch[1]) + 1 : null;
    const lines = queue.map((item, idx) => {
      const src = item.sourceDeckLabel ? ` [from ${item.sourceDeckLabel}]` : '';
      return `${idx + 1}. ${item.term}${src}`;
    });
    if (queue.length > 5) {
      const deckCount = Math.ceil(queue.length / 5);
      const startLabel = nextNum ? `starting at new FP ${nextNum}` : 'right after my current deck';
      return `Insert ${deckCount} new 5-card first-principles decks (${queue.length} cards total, plain-English analogies) ${startLabel}, right after ${afterLabel}, going deeper into these queued terms:\n${lines.join('\n')}`;
    }
    const nextLabel = nextNum ? `new FP ${nextNum}` : 'the next deck';
    return `Insert a ${nextLabel} (${queue.length} first-principles ${queue.length === 1 ? 'card' : 'cards'} with plain-English analogies) right after ${afterLabel} going deeper into these queued terms:\n${lines.join('\n')}`;
  }

  function deleteCustomDeck(deckId) {
    if (!deckId) return;
    if (!progress.deletedCustomDecks) progress.deletedCustomDecks = {};
    progress.deletedCustomDecks[deckId] = Date.now();
    progress.customDecks = (progress.customDecks || []).filter(d => d.id !== deckId);
    saveProgress(true);
    const decks = getAllDecks();
    if (typeof ui.deckIdx === 'number' && (!decks[ui.deckIdx] || decks[ui.deckIdx].id === deckId)) {
      const target = findCurrentTarget();
      ui.deckIdx = target.deckIdx;
      ui.cardIdx = target.cardIdx;
      ui.flipped = false;
    }
    renderApp();
  }

  function activeFlaggedCount() {
    const decks = getAllDecks();
    let n = 0;
    decks.forEach(d => {
      if (d.archived) return;
      d.cards.forEach(c => {
        if (progress.flaggedCards[c.id]) n++;
      });
    });
    return n;
  }

  function findCurrentTarget() {
    const decks = getAllDecks();
    if (!decks.length) return { deckIdx: 0, cardIdx: 0 };
    let lastActiveIdx = -1;
    for (let d = 0; d < decks.length; d++) {
      if (decks[d].archived) continue;
      lastActiveIdx = d;
      const cards = decks[d].cards;
      const firstUnfinished = cards.findIndex(c => !progress.doneCards[c.id]);
      if (firstUnfinished !== -1) {
        return { deckIdx: d, cardIdx: firstUnfinished };
      }
    }
    return { deckIdx: lastActiveIdx !== -1 ? lastActiveIdx : 0, cardIdx: 0 };
  }

  function findPrincipleTarget() {
    const list = (DATA && Array.isArray(DATA.principles)) ? DATA.principles : [];
    if (!list.length) return 0;
    let lastActiveIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].archived) continue;
      lastActiveIdx = i;
      if (!progress.donePrinciples[list[i].id]) return i;
    }
    return lastActiveIdx !== -1 ? lastActiveIdx : 0;
  }

  function scrollActivePickerIntoView() {
    requestAnimationFrame(() => {
      const activeItem = document.querySelector('.picker-item.active');
      if (activeItem) {
        activeItem.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function bytesToB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function toUrlCode(str) {
    return btoa(unescape(encodeURIComponent(str)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  function fromUrlCode(code) {
    let b64 = code.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return decodeURIComponent(escape(atob(b64)));
  }

  async function deriveAesKey(passcode, saltBytes, iterations, usages) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(passcode.trim()),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations,
        hash: 'SHA-256'
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      usages
    );
  }

  async function decryptJsonWithPasscode(payload, passcode) {
    const aesKey = await deriveAesKey(
      passcode,
      b64ToBytes(payload.salt),
      payload.iter || 100000,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(payload.iv) },
      aesKey,
      b64ToBytes(payload.ct)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  async function encryptWithPasscode(obj, passcode, iterations = 100000) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aesKey = await deriveAesKey(passcode, salt, iterations, ['encrypt']);
    const plainBytes = new TextEncoder().encode(JSON.stringify(obj));
    const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
    return {
      v: 1,
      iter: iterations,
      salt: bytesToB64(salt),
      iv: bytesToB64(iv),
      ct: bytesToB64(new Uint8Array(ctBuf))
    };
  }

  async function unlockWithPasscode(passcode) {
    let res;
    try {
      res = await fetch('./vault.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (_) {
      res = await fetch('./vault.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }
    const vault = await res.json();
    let data;
    try {
      data = await decryptJsonWithPasscode(vault, passcode);
    } catch (err) {
      const authErr = new Error('Decryption failed');
      authErr.isAuthError = true;
      throw authErr;
    }
    SESSION_PASS = passcode.trim();
    return data;
  }

  async function getFirebaseDocUrl() {
    const bytes = new TextEncoder().encode('cadence-sync-doc:' + SESSION_PASS.trim());
    const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(hashBuf))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    return `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${FIREBASE_COLLECTION}/${hex}`;
  }

  async function loadLegacyGistCfg() {
    if (!SESSION_PASS) return null;
    try {
      const raw = localStorage.getItem(LS_SYNC);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const cfg = await decryptJsonWithPasscode(parsed, SESSION_PASS);
      if (cfg && cfg.token && cfg.gistId) return cfg;
    } catch (_) {}
    return null;
  }

  async function pullLegacyGistOnce() {
    const legacy = await loadLegacyGistCfg();
    if (!legacy) return;
    try {
      const res = await fetch(`https://api.github.com/gists/${legacy.gistId}`, {
        cache: 'no-store',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${legacy.token}`
        }
      });
      if (!res.ok) return;
      const gist = await res.json();
      const content = gist.files && gist.files[SYNC_FILENAME] && gist.files[SYNC_FILENAME].content;
      if (content) {
        const remoteData = await decryptJsonWithPasscode(JSON.parse(content), SESSION_PASS);
        progress = mergeProgress(progress, remoteData);
        saveProgress(false);
      }
    } catch (_) {}
  }

  function syncDotClass() {
    if (!syncCfg) return '';
    if (ui.syncStatus === 'syncing') return 'syncing';
    if (ui.syncStatus === 'err') return 'err';
    return 'ok';
  }

  function updateSyncHeaderBtn() {
    const dot = document.getElementById('util-sync-dot');
    if (!dot) return;
    dot.className = `util-sync-dot ${syncDotClass()}`;
  }

  function scheduleCloudPush() {
    if (!syncCfg || !SESSION_PASS) return;
    clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(() => {
      syncWithCloud({ silent: true });
    }, 2800);
  }

  async function flushCloudPushKeepalive() {
    if (!syncCfg || !SESSION_PASS || syncInFlight) return;
    try {
      const docUrl = await getFirebaseDocUrl();
      const encOut = await encryptWithPasscode(progress, SESSION_PASS, 100000);
      syncDirty = false;
      fetch(docUrl, {
        method: 'PATCH',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            payload: { stringValue: JSON.stringify(encOut) },
            updatedAt: { integerValue: String(Date.now()) }
          }
        })
      }).catch(() => { syncDirty = true; });
    } catch (_) {}
  }

  async function syncWithCloud({ silent = false, isInitial = false } = {}) {
    if (!syncCfg || !SESSION_PASS || syncInFlight) return;
    clearTimeout(syncPushTimer);
    syncInFlight = true;
    ui.syncStatus = 'syncing';
    if (!silent || ui.showSyncDrawer) renderApp();
    else updateSyncHeaderBtn();

    try {
      const docUrl = await getFirebaseDocUrl();
      const getRes = await fetch(docUrl, { cache: 'no-store' });
      if (!getRes.ok && getRes.status !== 404) {
        throw new Error(`HTTP ${getRes.status}`);
      }

      const beforeSig = JSON.stringify([
        progress.doneCards,
        progress.flaggedCards,
        progress.doneRules,
        progress.donePrinciples,
        progress.doneDuels,
        progress.trickyDuels,
        progress.answers,
        progress.missedQs,
        progress.itemStats,
        progress.doneDays,
        progress.termQueue,
        progress.customDecks,
        progress.deletedCustomDecks,
        progress.aiConfig
      ]);

      if (getRes.ok) {
        const doc = await getRes.json();
        const payloadStr = doc && doc.fields && doc.fields.payload && doc.fields.payload.stringValue;
        if (payloadStr) {
          try {
            const remoteEnc = JSON.parse(payloadStr);
            const remoteData = await decryptJsonWithPasscode(remoteEnc, SESSION_PASS);
            progress = mergeProgress(progress, remoteData);
            pruneFulfilledQueueTerms(false);
            saveProgress(false);
          } catch (_) {}
        }
      }

      pruneFulfilledQueueTerms(false);

      const encOut = await encryptWithPasscode(progress, SESSION_PASS, 100000);
      const patchRes = await fetch(docUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            payload: { stringValue: JSON.stringify(encOut) },
            updatedAt: { integerValue: String(Date.now()) }
          }
        })
      });
      if (!patchRes.ok) throw new Error(`HTTP ${patchRes.status}`);

      const afterSig = JSON.stringify([
        progress.doneCards,
        progress.flaggedCards,
        progress.doneRules,
        progress.donePrinciples,
        progress.doneDuels,
        progress.trickyDuels,
        progress.answers,
        progress.missedQs,
        progress.itemStats,
        progress.doneDays,
        progress.termQueue,
        progress.customDecks,
        progress.deletedCustomDecks,
        progress.aiConfig
      ]);

      lastSyncPullAt = Date.now();
      ui.lastSyncedAt = Date.now();
      syncDirty = false;
      ui.syncStatus = 'ok';
      if (!silent) ui.syncMsg = '✓ Synced with Firebase!';

      if (afterSig !== beforeSig) {
        // Keep Chill Round synced across devices so mastered items never repeat after pull
        if (ui.duelFilter === 'ROUND10' && !ui.duelRefreshPass && Object.keys(ui.duelSessionPicks || {}).length === 0) {
          const hasMasteredInRound = (ui.duelRoundIds || []).some(id => !!progress.doneDuels[id]);
          if (hasMasteredInRound || !(ui.duelRoundIds && ui.duelRoundIds.length)) {
            dealChillRound(false);
          }
        }
        if (isInitial) {
          const curCards = getActiveCards();
          if (typeof ui.deckIdx === 'number' && curCards[ui.cardIdx] && progress.doneCards[curCards[ui.cardIdx].id]) {
            const cardTarget = findCurrentTarget();
            ui.deckIdx = cardTarget.deckIdx;
            ui.cardIdx = cardTarget.cardIdx;
            ui.flipped = false;
          }
          const curQs = getActiveQuestions();
          if (ui.quizFilter !== 'MISSED' && ui.quizFilter !== 'WEAKEST' && curQs[ui.qIdx] && progress.answers[curQs[ui.qIdx].id] !== undefined) {
            const qt = findQuizResumeTarget();
            ui.quizFilter = qt.quizFilter;
            ui.qIdx = qt.qIdx;
          }
          if (DATA && Array.isArray(DATA.principles) && DATA.principles[ui.pIdx] && (DATA.principles[ui.pIdx].archived || progress.donePrinciples[DATA.principles[ui.pIdx].id])) {
            ui.pIdx = findPrincipleTarget();
            ui.pStep = 0;
          }
        }
        saveUiState();
      }

      const activeId = document.activeElement && document.activeElement.id;
      const isTyping = activeId === 'trig-search' || activeId === 'manual-sync-input' || activeId === 'custom-term-input';
      if ((!silent || ui.showSyncDrawer || afterSig !== beforeSig) && !isTyping) {
        renderApp();
      } else {
        updateSyncHeaderBtn();
      }
    } catch (_) {
      ui.syncStatus = 'err';
      if (!silent) ui.syncMsg = 'Sync error — check connection or Firestore rules.';
      if (!silent || ui.showSyncDrawer) renderApp();
      else updateSyncHeaderBtn();
    } finally {
      syncInFlight = false;
    }
  }

  async function initSyncAfterUnlock() {
    if (!SESSION_PASS) return;
    pendingPairCode = null;
    syncCfg = { mode: 'firebase' };
    updateSyncHeaderBtn();
    await pullLegacyGistOnce();
    await syncWithCloud({ silent: true, isInitial: true });
  }

  function shuffleCopy(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function isMultiSelectQ(q) {
    return !!(q && Array.isArray(q.ans));
  }

  function isQuizAnswerCorrect(q, chosen) {
    if (!q || chosen === undefined || chosen === null) return false;
    if (Array.isArray(q.ans)) {
      if (!Array.isArray(chosen) || chosen.length !== q.ans.length) return false;
      const a = [...q.ans].sort((x, y) => x - y);
      const b = [...chosen].sort((x, y) => x - y);
      return a.every((v, idx) => v === b[idx]);
    }
    return chosen === q.ans;
  }

  function computeDiagnostics() {
    const secs = ['Sec 1', 'Sec 2', 'Sec 3', 'Sec 4', 'Sec 5', 'Sec 6'];
    const meta = (DATA && DATA.sectionMeta) || {};
    const allQs = (DATA && Array.isArray(DATA.questions)) ? DATA.questions : [];
    const allDuels = (DATA && Array.isArray(DATA.duels)) ? DATA.duels : [];
    const allDecks = getAllDecks();

    const topicMap = {};
    const touchTopic = (topic, sec) => {
      const key = topic || sec;
      if (!topicMap[key]) {
        topicMap[key] = {
          topic: key,
          sec,
          tries: 0,
          misses: 0,
          activeMiss: 0
        };
      }
      return topicMap[key];
    };

    const rows = secs.map(s => {
      const sMeta = meta[s] || { label: s, weight: 16 };
      const qs = allQs.filter(q => q.sec === s);
      const ds = allDuels.filter(d => d.sec === s);

      let qTried = 0;
      let qRight = 0;
      let qActiveMissed = 0;
      let qHistMisses = 0;
      let qHistTries = 0;

      qs.forEach(q => {
        const st = getItemStat('q', q.id);
        const answered = progress.answers[q.id] !== undefined;
        const isCorrectNow = answered && isQuizAnswerCorrect(q, progress.answers[q.id]);
        const isActiveMissed = !!progress.missedQs[q.id];
        if (answered) {
          qTried++;
          if (isCorrectNow) qRight++;
        }
        if (isActiveMissed) qActiveMissed++;
        qHistMisses += st.misses;
        qHistTries += st.tries;

        if (st.tries > 0 || isActiveMissed) {
          const tm = touchTopic(q.topic, s);
          tm.tries += Math.max(st.tries, answered ? 1 : 0);
          tm.misses += st.misses;
          if (isActiveMissed) tm.activeMiss++;
        }
      });

      let dDone = 0;
      let dTricky = 0;
      let dHistMisses = 0;
      let dHistTries = 0;

      ds.forEach(d => {
        const st = getItemStat('d', d.id);
        if (progress.doneDuels[d.id]) dDone++;
        if (progress.trickyDuels[d.id]) dTricky++;
        dHistMisses += st.misses;
        dHistTries += st.tries;

        if (st.tries > 0 || progress.trickyDuels[d.id]) {
          const tm = touchTopic(d.topic, s);
          tm.tries += Math.max(st.tries, (progress.doneDuels[d.id] || progress.trickyDuels[d.id]) ? 1 : 0);
          tm.misses += st.misses;
          if (progress.trickyDuels[d.id]) tm.activeMiss++;
        }
      });

      let savedCards = 0;
      allDecks.forEach(dk => {
        if (dk.archived) return;
        if (dk.domain && dk.domain.includes(s)) {
          dk.cards.forEach(c => {
            if (progress.flaggedCards[c.id]) savedCards++;
          });
        }
      });

      // Weighted accuracy combines Quiz (2x) + Duel (1x) historical hits vs misses
      const weightedTries = qHistTries * 2 + dHistTries;
      const weightedMisses = qHistMisses * 2 + dHistMisses;
      const effAcc = weightedTries > 0
        ? Math.max(0, Math.min(100, Math.round(((weightedTries - weightedMisses) / weightedTries) * 100)))
        : null;

      const quizAcc = qTried > 0 ? Math.round((qRight / qTried) * 100) : null;
      const unseenRatio = (qs.length + ds.length) > 0
        ? ((qs.length - qTried) + (ds.length - dDone)) / (qs.length + ds.length)
        : 0;

      // Hill-climb priority: higher = needs focus most urgently
      const weightFactor = (sMeta.weight || 16) / 16;
      const errorGap = effAcc === null ? 38 : (100 - effAcc);
      const activePenalty = qActiveMissed * 20 + dTricky * 12;
      const savedPenalty = Math.min(savedCards, 6) * 2.5;
      const priority = Math.round((errorGap * 1.15 + activePenalty + unseenRatio * 18 + savedPenalty) * weightFactor);

      let status = 'open';
      if (qActiveMissed > 0 || dTricky > 0 || (effAcc !== null && effAcc < 75)) {
        status = 'focus';
      } else if (effAcc !== null && effAcc < 90) {
        status = 'build';
      } else if (effAcc !== null && (qTried >= 3 || dDone >= 4)) {
        status = 'strong';
      }

      return {
        sec: s,
        label: sMeta.label || s,
        weight: sMeta.weight || 16,
        qTried,
        qRight,
        qTotal: qs.length,
        qActiveMissed,
        qHistMisses,
        dDone,
        dTotal: ds.length,
        dTricky,
        dHistMisses,
        savedCards,
        quizAcc,
        effAcc,
        priority,
        status
      };
    });

    const secPriorityMap = {};
    rows.forEach(r => { secPriorityMap[r.sec] = r.priority; });

    const sortedByPriority = rows.slice().sort((a, b) => b.priority - a.priority);
    const weakTopics = Object.values(topicMap)
      .filter(t => t.misses > 0 || t.activeMiss > 0)
      .sort((a, b) => (b.activeMiss * 10 + b.misses * 4) - (a.activeMiss * 10 + a.misses * 4))
      .slice(0, 6);

    const totalQTried = rows.reduce((s, r) => s + r.qTried, 0);
    const totalQRight = rows.reduce((s, r) => s + r.qRight, 0);
    const totalActiveQueue = rows.reduce((s, r) => s + r.qActiveMissed + r.dTricky, 0);

    return {
      rows,
      sortedByPriority,
      topFocus: sortedByPriority[0] || null,
      secPriorityMap,
      weakTopics,
      overallQuizAcc: totalQTried > 0 ? Math.round((totalQRight / totalQTried) * 100) : null,
      totalActiveQueue
    };
  }

  function dealChillRound(allowRefreshPass = false) {
    const all = (DATA && Array.isArray(DATA.duels)) ? DATA.duels : [];
    ui.duelRefreshPass = !!allowRefreshPass;
    if (!all.length) {
      ui.duelRoundIds = [];
      ui.duelIdx = 0;
      ui.duelSessionPicks = {};
      ui.duelRoundDone = false;
      return;
    }

    const diag = computeDiagnostics();
    const prio = diag.secPriorityMap || {};

    if (allowRefreshPass) {
      // Explicit post-mastery review pass weighted toward historically missed & weakest sections
      const scored = all.map(d => {
        const st = getItemStat('d', d.id);
        const s = (prio[d.sec] || 20) + st.misses * 25 + Math.random() * 35;
        return { d, s };
      }).sort((a, b) => b.s - a.s);
      ui.duelRoundIds = scored.slice(0, 10).map(x => x.d.id);
      ui.duelIdx = 0;
      ui.duelSessionPicks = {};
      ui.duelRoundDone = false;
      return;
    }

    // Missed/tricky items: oldest-seen first so muscle memory is spaced cleanly
    const tricky = all
      .filter(d => !!progress.trickyDuels[d.id])
      .sort((a, b) => (getItemStat('d', a.id).lastAt || 0) - (getItemStat('d', b.id).lastAt || 0));

    // Unseen items: hill-climb weighted toward weakest sections + light shuffle jitter
    const unseen = all
      .filter(d => !progress.doneDuels[d.id] && !progress.trickyDuels[d.id])
      .map(d => ({ d, score: (prio[d.sec] || 20) + Math.random() * 22 }))
      .sort((a, b) => b.score - a.score)
      .map(x => x.d);

    // STRICT NO-REPEAT: never mix already-mastered items into a round while unseen/tricky remain
    const ordered = [
      ...tricky.slice(0, 3),
      ...unseen,
      ...tricky.slice(3)
    ].slice(0, 10);

    ui.duelRoundIds = ordered.map(d => d.id);
    ui.duelIdx = 0;
    ui.duelSessionPicks = {};
    ui.duelRoundDone = false;
  }

  function getActiveDuels() {
    const all = (DATA && Array.isArray(DATA.duels)) ? DATA.duels : [];
    if (!all.length) return [];
    if (ui.duelFilter === 'ROUND10') {
      const hasRemaining = all.some(d => !progress.doneDuels[d.id] || !!progress.trickyDuels[d.id]);
      if (!ui.duelRefreshPass && !hasRemaining && Object.keys(ui.duelSessionPicks || {}).length === 0) {
        return [];
      }
      if (!Array.isArray(ui.duelRoundIds) || !ui.duelRoundIds.length) {
        dealChillRound(ui.duelRefreshPass);
      }
      const byId = {};
      all.forEach(d => { byId[d.id] = d; });
      const resolved = ui.duelRoundIds.map(id => byId[id]).filter(Boolean);
      if (!resolved.length && (hasRemaining || ui.duelRefreshPass)) {
        dealChillRound(ui.duelRefreshPass);
        return ui.duelRoundIds.map(id => byId[id]).filter(Boolean);
      }
      return resolved;
    }
    if (ui.duelFilter === 'ALL') return all;
    if (ui.duelFilter === 'TRICKY') {
      return all.filter(d => !!progress.trickyDuels[d.id] || ui.duelSessionPicks[d.id] !== undefined);
    }
    return all.filter(d => d.sec === ui.duelFilter);
  }

  function buildWeakestQuizQueue() {
    const all = (DATA && Array.isArray(DATA.questions)) ? DATA.questions : [];
    const diag = computeDiagnostics();
    const prio = diag.secPriorityMap || {};

    const missed = all
      .filter(q => !!progress.missedQs[q.id])
      .sort((a, b) => (prio[b.sec] || 0) - (prio[a.sec] || 0));

    const unanswered = all
      .filter(q => progress.answers[q.id] === undefined && !progress.missedQs[q.id])
      .sort((a, b) => (prio[b.sec] || 0) - (prio[a.sec] || 0));

    ui.quizWeakIds = [...missed, ...unanswered].map(q => q.id);
    ui.qIdx = 0;
  }

  function getQuizSets() {
    if (!DATA || !Array.isArray(DATA.questions)) return [];
    const seen = new Set();
    const sets = [];
    DATA.questions.forEach(q => {
      const s = q.set || q.sec;
      if (s && !seen.has(s)) {
        seen.add(s);
        sets.push(s);
      }
    });
    return sets;
  }

  function findQuizResumeTarget() {
    if (!DATA || !Array.isArray(DATA.questions) || !DATA.questions.length) {
      return { quizFilter: 'ALL', qIdx: 0 };
    }
    const sets = getQuizSets();
    for (let i = 0; i < sets.length; i++) {
      const s = sets[i];
      const qs = DATA.questions.filter(q => (q.set || q.sec) === s);
      const openIdx = qs.findIndex(q => progress.answers[q.id] === undefined);
      if (openIdx !== -1) {
        return { quizFilter: s, qIdx: openIdx };
      }
    }
    return { quizFilter: 'ALL', qIdx: 0 };
  }

  function jumpToResumeTarget(restoreSavedUi = false) {
    if (restoreSavedUi) {
      pruneFulfilledQueueTerms(true);
    }
    const cardTarget = findCurrentTarget();
    const quizTarget = findQuizResumeTarget();
    ui.deckIdx = cardTarget.deckIdx;
    ui.cardIdx = cardTarget.cardIdx;
    ui.flipped = false;
    ui.quizFilter = quizTarget.quizFilter;
    ui.qIdx = quizTarget.qIdx;
    if (DATA && Array.isArray(DATA.principles) && DATA.principles.length) {
      ui.pIdx = findPrincipleTarget();
      ui.pStep = 0;
    }
    dealChillRound(false);

    if (restoreSavedUi) {
      const saved = loadSavedUiState();
      if (saved && typeof saved === 'object') {
        if (saved.tab === 'triggers') {
          ui.tab = 'duel';
        } else if (['cards', 'duel', 'quiz', 'principles'].includes(saved.tab)) {
          ui.tab = saved.tab;
        }
        if (saved.duelSub === 'duel' || saved.duelSub === 'rules') {
          ui.duelSub = saved.duelSub;
        }
        if (typeof saved.duelFilter === 'string') {
          ui.duelFilter = saved.duelFilter;
        }
        // Only restore un-mastered Chill Round items that still exist; if any were mastered or replaced, deal fresh no-repeat round
        if (ui.duelFilter === 'ROUND10') {
          if (Array.isArray(saved.duelRoundIds) && saved.duelRoundIds.length) {
            const validDuelIds = new Set(((DATA && Array.isArray(DATA.duels)) ? DATA.duels : []).map(d => d.id));
            const unmastered = saved.duelRoundIds.filter(id => validDuelIds.has(id) && (!progress.doneDuels[id] || !!progress.trickyDuels[id]));
            if (unmastered.length === saved.duelRoundIds.length && unmastered.length > 0) {
              ui.duelRoundIds = unmastered;
            } else {
              dealChillRound(false);
            }
          } else {
            dealChillRound(false);
          }
        }
        const activeDuels = getActiveDuels();
        if (ui.duelFilter !== 'ROUND10' && typeof saved.duelIdx === 'number' && saved.duelIdx >= 0 && saved.duelIdx < activeDuels.length) {
          ui.duelIdx = saved.duelIdx;
        } else if (ui.duelFilter === 'ROUND10') {
          ui.duelIdx = 0;
        }
        if (typeof saved.timerOn === 'boolean') {
          ui.timerOn = saved.timerOn;
        }
        if (typeof saved.trigFilter === 'string') {
          ui.trigFilter = saved.trigFilter;
        }
        if (saved.deckIdx === 'flagged' && activeFlaggedCount() > 0) {
          ui.deckIdx = 'flagged';
          const cards = getActiveCards();
          if (typeof saved.cardIdx === 'number' && saved.cardIdx >= 0 && saved.cardIdx < cards.length) {
            ui.cardIdx = saved.cardIdx;
          }
        } else if (typeof saved.deckId === 'string') {
          const allDecks = getAllDecks();
          const byIdIdx = allDecks.findIndex(d => d.id === saved.deckId && !d.archived);
          if (byIdIdx !== -1) {
            ui.deckIdx = byIdIdx;
            const cards = getActiveCards();
            if (typeof saved.cardIdx === 'number' && saved.cardIdx >= 0 && saved.cardIdx < cards.length) {
              ui.cardIdx = saved.cardIdx;
            }
          }
        }
        if (typeof saved.pId === 'string' && DATA.principles) {
          const byPId = DATA.principles.findIndex(item => item.id === saved.pId && !item.archived);
          if (byPId !== -1) {
            ui.pIdx = byPId;
            const maxS = principleMaxStep(DATA.principles[byPId]);
            if (typeof saved.pStep === 'number' && saved.pStep >= 0 && saved.pStep <= maxS) {
              ui.pStep = saved.pStep;
            }
          }
        }
        if (saved.pView === 'step' || saved.pView === 'full') {
          ui.pView = saved.pView;
        }
        const validSets = getQuizSets();
        if (saved.quizFilter === 'ALL' || saved.quizFilter === 'MISSED' || saved.quizFilter === 'WEAKEST' || validSets.includes(saved.quizFilter)) {
          ui.quizFilter = saved.quizFilter;
          if (ui.quizFilter === 'WEAKEST') {
            buildWeakestQuizQueue();
          } else {
            const qs = getActiveQuestions();
            if (typeof saved.qIdx === 'number' && saved.qIdx >= 0 && saved.qIdx < qs.length) {
              if (ui.quizFilter === 'ALL' && saved.qIdx === 0 && qs[0] && progress.answers[qs[0].id] !== undefined) {
                const openAll = qs.findIndex(item => progress.answers[item.id] === undefined);
                ui.qIdx = openAll !== -1 ? openAll : 0;
              } else {
                ui.qIdx = saved.qIdx;
              }
            }
          }
        }
      }
    }
    saveUiState();
  }

  function renderLock(errMsg = '') {
    const root = document.getElementById('root');
    const pairBanner = pendingPairCode
      ? `<div style="background:var(--surface-2);border:1px solid var(--primary);border-radius:12px;padding:10px 12px;font-size:13.5px;color:var(--text);">🔗 <strong>Pairing link detected.</strong> Enter your access key to unlock and link cross-device sync automatically.</div>`
      : '';
    root.innerHTML = `
      <div class="lock-wrap">
        <div class="lock-card">
          <div style="display:flex;align-items:center;gap:13px;">
            <img src="icon-192.png?v=11" alt="Cadence" style="width:52px;height:52px;border-radius:14px;border:1px solid var(--border);flex-shrink:0;" />
            <div>
              <div style="font-size:24px;font-weight:800;letter-spacing:-0.02em;">Cadence</div>
              <div style="font-size:14.5px;color:var(--muted);margin-top:3px;">Enter your private access key to unlock your personal workspace.</div>
            </div>
          </div>
          ${pairBanner}
          <form id="unlock-form" style="display:flex;flex-direction:column;gap:14px;">
            <input id="pass-input" type="password" class="text-input" placeholder="Access key" autocomplete="current-password" required />
            <label style="display:flex;align-items:center;gap:10px;font-size:15px;color:var(--muted);">
              <input id="remember-chk" type="checkbox" checked style="width:18px;height:18px;" />
              Remember on this device
            </label>
            ${errMsg ? `<div style="color:var(--danger);font-size:14px;font-weight:600;">${errMsg}</div>` : ''}
            <button id="unlock-btn" type="submit" class="primary-btn">Unlock Cadence</button>
          </form>
        </div>
      </div>
    `;
    document.getElementById('unlock-form').addEventListener('submit', async e => {
      e.preventDefault();
      const btn = document.getElementById('unlock-btn');
      const val = document.getElementById('pass-input').value;
      const remember = document.getElementById('remember-chk').checked;
      btn.disabled = true;
      btn.textContent = 'Decrypting...';
      try {
        DATA = await unlockWithPasscode(val);
        if (remember) localStorage.setItem(LS_KEY, val.trim());
        jumpToResumeTarget(true);
        ui.didInitialResume = true;
        startQuizTimerIfNeeded();
        renderApp();
        initSyncAfterUnlock();
      } catch (_) {
        renderLock('Invalid access key. Please check and try again.');
      }
    });
  }

  function getActiveCards() {
    const decks = getAllDecks();
    if (ui.deckIdx === 'flagged') {
      const list = [];
      decks.forEach(d => {
        if (d.archived) return;
        d.cards.forEach(c => {
          if (progress.flaggedCards[c.id]) list.push({ ...c, deckTitle: d.days });
        });
      });
      return list;
    }
    const deck = decks[ui.deckIdx] || decks[0];
    return deck ? deck.cards : [];
  }

  function getActiveQuestions() {
    if (ui.quizFilter === 'ALL') return DATA.questions;
    if (ui.quizFilter === 'MISSED') {
      return DATA.questions.filter(q => !!progress.missedQs[q.id] || !!(ui.quizSessionTouched && ui.quizSessionTouched[q.id]));
    }
    if (ui.quizFilter === 'WEAKEST') {
      if (!Array.isArray(ui.quizWeakIds)) buildWeakestQuizQueue();
      const byId = {};
      DATA.questions.forEach(q => { byId[q.id] = q; });
      return (ui.quizWeakIds || []).map(id => byId[id]).filter(Boolean);
    }
    return DATA.questions.filter(q => (q.set || q.sec) === ui.quizFilter);
  }

  function startQuizTimerIfNeeded() {
    clearInterval(ui.timerHandle);
    if (ui.tab !== 'quiz' || !ui.timerOn) return;
    const qs = getActiveQuestions();
    const cur = qs[ui.qIdx];
    if (!cur || progress.answers[cur.id] !== undefined) return;
    ui.timerHandle = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!windowFocused || (typeof document.hasFocus === 'function' && !document.hasFocus())) return;
      if (ui.secLeft > 0) {
        ui.secLeft--;
        const el = document.getElementById('timer-badge');
        if (el) {
          const m = Math.floor(ui.secLeft / 60);
          const s = String(ui.secLeft % 60).padStart(2, '0');
          el.textContent = `⏱ ${m}:${s}`;
          el.style.color = ui.secLeft <= 20 ? 'var(--danger)' : 'var(--muted)';
        }
      }
    }, 1000);
  }

  function toggleTheme() {
    document.body.classList.toggle('light');
    localStorage.setItem(LS_THEME, document.body.classList.contains('light') ? 'light' : 'dark');
    syncThemeColorMeta();
  }

  function cycleFontScale() {
    ui.fontScale = (ui.fontScale + 1) % 3;
    try { localStorage.setItem(LS_FONT, String(ui.fontScale)); } catch (_) {}
    applyFontScale(ui.fontScale);
    const btn = document.getElementById('font-btn');
    if (btn) btn.textContent = fontBtnLabel();
  }

  function lockNow() {
    saveProgress(false);
    localStorage.removeItem(LS_KEY);
    DATA = null;
    SESSION_PASS = null;
    syncCfg = null;
    ui.showTimeDrawer = false;
    ui.showSyncDrawer = false;
    ui.picker = null;
    clearTimeout(syncPushTimer);
    clearInterval(ui.timerHandle);
    renderLock();
  }

  function renderTimeDrawer(stats) {
    if (!ui.showTimeDrawer) return '';
    const isRadar = ui.drawerTab === 'radar';
    const diag = isRadar ? computeDiagnostics() : null;

    let bodyHtml = '';
    if (isRadar) {
      const top = diag.topFocus;
      const statusLabel = st => {
        if (st === 'focus') return 'Focus';
        if (st === 'build') return 'Build';
        if (st === 'strong') return 'Strong';
        return 'Open';
      };
      const barColor = st => {
        if (st === 'focus') return 'var(--danger)';
        if (st === 'build') return 'var(--warn)';
        if (st === 'strong') return 'var(--success)';
        return 'var(--primary)';
      };

      const focusCardHtml = top
        ? `
          <div class="diag-focus-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-size:calc(12.5px + var(--fs-bump) * 0.3);font-weight:800;color:var(--primary);letter-spacing:0.04em;">NEXT FOCUS</span>
              <span style="font-size:calc(13.5px + var(--fs-bump) * 0.35);font-weight:700;color:var(--muted);">
                ${diag.overallQuizAcc !== null ? `Quiz ${diag.overallQuizAcc}%` : 'Ready'}${diag.totalActiveQueue > 0 ? ` • ${diag.totalActiveQueue} to retry` : ''}
              </span>
            </div>
            <div>
              <div style="font-size:calc(17px + var(--fs-bump) * 0.5);font-weight:800;line-height:1.3;">${top.sec} • ${fmtText(top.label)}</div>
              <div style="font-size:calc(14px + var(--fs-bump) * 0.4);color:var(--muted);margin-top:4px;line-height:1.4;">
                Quiz ${top.qRight}/${top.qTried} • Duels ${top.dDone}/${top.dTotal}${top.qActiveMissed + top.dTricky > 0 ? ` • <strong style="color:var(--warn);">${top.qActiveMissed + top.dTricky} to lock in</strong>` : ''}
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px;">
              <button class="primary-btn" id="diag-drill-weakest-btn" style="padding:12px 10px;font-size:calc(14.5px + var(--fs-bump) * 0.35);border-radius:12px;">🎯 Drill Weakest</button>
              <button class="sec-btn" id="diag-smart-duel-btn" style="padding:12px 10px;font-size:calc(14.5px + var(--fs-bump) * 0.35);border-radius:12px;">⚔️ Smart Duel</button>
            </div>
          </div>
        `
        : '';

      const secRowsHtml = diag.sortedByPriority.map(r => {
        const barPct = r.effAcc !== null ? Math.max(8, r.effAcc) : Math.max(8, Math.round(((r.qTried + r.dDone) / Math.max(1, r.qTotal + r.dTotal)) * 100));
        const accLabel = r.effAcc !== null ? `${r.effAcc}%` : 'New';
        const retryTotal = r.qActiveMissed + r.dTricky;
        const missNote = retryTotal > 0
          ? ` • <span style="color:var(--warn);font-weight:700;">${retryTotal} to retry</span>`
          : '';
        return `
          <button class="diag-sec-row" data-diag-sec="${r.sec}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span style="font-size:calc(15px + var(--fs-bump) * 0.45);font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${r.sec} • ${fmtText(r.label)}</span>
              <span class="diag-pill ${r.status}">${statusLabel(r.status)} ${accLabel}</span>
            </div>
            <div class="diag-bar-track">
              <div class="diag-bar-fill" style="width:${barPct}%;background:${barColor(r.status)};"></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:calc(13.5px + var(--fs-bump) * 0.35);color:var(--muted);gap:8px;">
              <span>Quiz ${r.qRight}/${r.qTried} • Duels ${r.dDone}/${r.dTotal}${missNote}</span>
              <span style="font-weight:700;color:var(--primary);white-space:nowrap;">Practice →</span>
            </div>
          </button>
        `;
      }).join('');

      const topicsHtml = diag.weakTopics.length
        ? `
          <div class="drawer-section-label" style="margin-top:4px;">FRICTION SUB-TOPICS</div>
          <div class="diag-topic-wrap">
            ${diag.weakTopics.map(t => `
              <span class="diag-topic-chip">
                <span>${fmtText(t.topic)}</span>
                <span style="color:var(--warn);font-weight:800;">${t.misses}×</span>
              </span>
            `).join('')}
          </div>
        `
        : `<div style="font-size:calc(14px + var(--fs-bump) * 0.35);color:var(--muted);">No friction topics yet — missed picks and questions are tracked here automatically.</div>`;

      bodyHtml = `
        ${focusCardHtml}
        <div class="drawer-section-label">SECTIONS (WEAKEST FIRST)</div>
        <div class="day-log-list">
          ${secRowsHtml}
          ${topicsHtml}
        </div>
      `;
    } else {
      const today = new Date();
      const todayKey = localDateKey(today);
      const yest = new Date(today);
      yest.setDate(yest.getDate() - 1);
      const yestKey = localDateKey(yest);

      const dateSet = new Set();
      for (let i = 0; i < 7; i++) {
        const d = new Date(today);
        d.setDate(d.getDate() - i);
        dateSet.add(localDateKey(d));
      }
      Object.keys(progress.dailySeconds || {}).forEach(k => dateSet.add(k));
      Object.keys(progress.dailyActivity || {}).forEach(k => dateSet.add(k));

      const sortedDays = Array.from(dateSet).sort((a, b) => b.localeCompare(a));

      const dayRowsHtml = sortedDays.map(dk => {
        const secs = (progress.dailySeconds && progress.dailySeconds[dk]) || 0;
        const reps = (progress.dailyActivity && progress.dailyActivity[dk]) || 0;
        const pct = Math.min(100, Math.round((secs / 3600) * 100));
        const isToday = dk === todayKey;
        const repsTag = reps > 0 ? ` • ${reps} ${reps === 1 ? 'item' : 'items'}` : '';
        return `
          <div class="day-log-row">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span style="font-size:calc(15px + var(--fs-bump) * 0.45);font-weight:${isToday ? '800' : '600'};color:${isToday ? 'var(--text)' : 'var(--muted)'};">
                ${formatDateHeading(dk, todayKey, yestKey)}
              </span>
              <span style="font-size:calc(14.5px + var(--fs-bump) * 0.4);font-weight:700;">
                <span ${isToday ? 'id="today-row-time"' : ''}>${formatCalmMinutes(secs)}</span><span style="color:var(--muted);font-weight:600;">${repsTag}</span>
              </span>
            </div>
            <div class="day-log-bar-track">
              <div class="day-log-bar-fill" ${isToday ? 'id="today-row-bar"' : ''} style="width:${pct}%;"></div>
            </div>
          </div>
        `;
      }).join('');

      bodyHtml = `
        <div class="drawer-stat-grid">
          <div class="drawer-stat-box">
            <span class="drawer-stat-label">TODAY</span>
            <span class="drawer-stat-val" id="drawer-today-time" style="color:var(--primary);">${formatCalmMinutes(stats.todaySecs)}</span>
          </div>
          <div class="drawer-stat-box">
            <span class="drawer-stat-label">STREAK</span>
            <span class="drawer-stat-val" id="drawer-streak-val" style="color:${stats.studiedToday ? 'var(--warn)' : 'var(--muted)'};"><span id="drawer-streak-fire" class="streak-fire ${stats.studiedToday ? '' : 'cold'}">🔥</span> ${stats.displayStreak}d</span>
          </div>
          <div class="drawer-stat-box">
            <span class="drawer-stat-label">TOTAL</span>
            <span class="drawer-stat-val" id="drawer-total-time">${formatCalmMinutes(stats.totalSecs)}</span>
          </div>
        </div>

        <div class="drawer-section-label">DAILY HISTORY</div>

        <div class="day-log-list">
          ${dayRowsHtml}
        </div>
      `;
    }

    return `
      <div class="drawer-backdrop" id="time-drawer-backdrop">
        <div class="drawer-sheet" role="dialog" aria-label="Progress and Diagnostics">
          <div class="drawer-handle"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div style="font-size:calc(19px + var(--fs-bump) * 0.4);font-weight:800;">🔥 Study Log & Radar</div>
            <button class="icon-btn" id="drawer-close-btn" aria-label="Close" style="padding:7px 12px;font-size:15px;">✕</button>
          </div>

          <div class="drawer-seg" role="tablist">
            <button class="drawer-seg-btn ${!isRadar ? 'active' : ''}" data-drawer-tab="log">🔥 Study Log</button>
            <button class="drawer-seg-btn ${isRadar ? 'active' : ''}" data-drawer-tab="radar">🎯 Radar</button>
          </div>

          ${bodyHtml}
        </div>
      </div>
    `;
  }

  function renderPickerDrawer() {
    if (!ui.picker) return '';

    if (ui.picker === 'deck') {
      const decks = getAllDecks();
      const flaggedTotal = activeFlaggedCount();
      const curDeck = ui.deckIdx === 'flagged' ? null : decks[ui.deckIdx];
      const canMarkDone = curDeck && !isDeckComplete(curDeck);

      const renderDeckRow = (d, idx, isArchived) => {
        const doneCnt = deckDoneCount(d);
        const complete = doneCnt === d.cards.length;
        const active = ui.deckIdx === idx;
        const prefix = complete ? '✓ ' : (active ? '▶ ' : '');
        const customTag = d.custom ? '✨ ' : '';
        const styleAttr = isArchived && !active ? ' style="opacity:0.76;"' : '';
        const rowBtn = `
          <button class="picker-item ${active ? 'active' : ''} ${complete && !active ? 'done-item' : ''}" data-pick-deck="${idx}"${styleAttr}>
            <div style="min-width:0;">
              <div style="font-size:14.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${prefix}${customTag}${escHtml(d.days)} • ${escHtml(d.title)}</div>
              <div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(d.phase)}</div>
            </div>
            <span style="font-size:13px;font-weight:700;color:${complete ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${doneCnt}/${d.cards.length}</span>
          </button>
        `;
        if (d.custom && !isArchived) {
          return `
            <div class="custom-deck-row-wrap">
              ${rowBtn}
              <button class="custom-deck-del" data-del-custom-deck="${escHtml(d.id)}" title="Remove custom deck" aria-label="Remove custom deck">🗑</button>
            </div>
          `;
        }
        return rowBtn;
      };

      const activeEntries = [];
      const archivedEntries = [];
      decks.forEach((d, idx) => {
        if (d.archived) archivedEntries.push({ d, idx });
        else activeEntries.push({ d, idx });
      });

      const activeDeckItems = activeEntries.map(({ d, idx }) => renderDeckRow(d, idx, false)).join('');
      const archivedDeckItems = archivedEntries.map(({ d, idx }) => renderDeckRow(d, idx, true)).join('');

      const savedItem = `
        <button class="picker-item ${ui.deckIdx === 'flagged' ? 'active' : ''}" data-pick-deck="flagged">
          <div style="font-size:14.5px;font-weight:700;">⭐ Saved Review Pile</div>
          <span style="font-size:13px;font-weight:700;color:var(--muted);white-space:nowrap;">${flaggedTotal}</span>
        </button>
      `;

      const archivedSection = archivedEntries.length > 0 ? `
        <button class="picker-item" id="toggle-archived-decks" style="margin-top:6px;background:transparent;border-style:dashed;opacity:0.86;">
          <div style="font-size:13.5px;font-weight:700;color:var(--muted);">📦 Archived Decks (${archivedEntries.length})</div>
          <span style="font-size:13px;font-weight:700;color:var(--muted);">${ui.showArchivedDecks ? '▾' : '▸'}</span>
        </button>
        ${ui.showArchivedDecks ? archivedDeckItems : ''}
      ` : '';

      return `
        <div class="drawer-backdrop" id="picker-backdrop">
          <div class="drawer-sheet" role="dialog" aria-label="Select Deck">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div style="font-size:18px;font-weight:800;">Select Deck</div>
              <div style="display:flex;align-items:center;gap:7px;">
                ${canMarkDone ? `<button class="icon-btn" id="mark-deck-btn" style="padding:7px 10px;font-size:12.5px;">✓ Mark Deck Done</button>` : ''}
                <button class="icon-btn" id="picker-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
              </div>
            </div>
            <div class="picker-list">
              ${activeDeckItems}
              ${savedItem}
              ${archivedSection}
            </div>
          </div>
        </div>
      `;
    }

    if (ui.picker === 'quiz') {
      const missedCount = Object.values(progress.missedQs).filter(Boolean).length;
      const allAnswered = DATA.questions.filter(q => progress.answers[q.id] !== undefined).length;
      const openWeakCount = DATA.questions.filter(q => !!progress.missedQs[q.id] || progress.answers[q.id] === undefined).length;
      const allDone = DATA.questions.length > 0 && allAnswered === DATA.questions.length;
      const sets = getQuizSets();
      const activeQs = getActiveQuestions();
      const activeLabel = ui.quizFilter === 'ALL'
        ? 'All Sections'
        : (ui.quizFilter === 'MISSED' ? 'Missed Items' : (ui.quizFilter === 'WEAKEST' ? 'Weakest First' : ui.quizFilter));

      const qPillsHtml = activeQs.length
        ? `
          <div class="day-log-row" style="gap:8px;">
            <div style="font-size:12px;font-weight:800;color:var(--muted);letter-spacing:0.03em;">QUESTIONS IN ${activeLabel.toUpperCase()} (TAP TO JUMP)</div>
            <div class="q-jump-grid">
              ${activeQs.map((item, idx) => {
                const ans = progress.answers[item.id];
                let cls = 'q-jump-pill';
                let mark = '';
                if (ans !== undefined) {
                  if (isQuizAnswerCorrect(item, ans)) { cls += ' done'; mark = '✓ '; }
                  else { cls += ' wrong'; mark = '✗ '; }
                }
                if (idx === ui.qIdx) cls += ' current';
                return `<button class="${cls}" data-pick-qidx="${idx}">${mark}${idx + 1}</button>`;
              }).join('')}
            </div>
          </div>
        `
        : '';

      const setRows = sets.map(s => {
        const list = DATA.questions.filter(q => (q.set || q.sec) === s);
        const ansCnt = list.filter(q => progress.answers[q.id] !== undefined).length;
        const complete = list.length > 0 && ansCnt === list.length;
        const active = ui.quizFilter === s;
        const prefix = complete ? '✓ ' : (active ? '▶ ' : '');
        return `
          <button class="picker-item ${active ? 'active' : ''} ${complete && !active ? 'done-item' : ''}" data-pick-qfilter="${s}">
            <div style="font-size:14.5px;font-weight:700;">${prefix}${s}</div>
            <span style="font-size:13px;font-weight:700;color:${complete ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${ansCnt}/${list.length}</span>
          </button>
        `;
      }).join('');

      return `
        <div class="drawer-backdrop" id="picker-backdrop">
          <div class="drawer-sheet" role="dialog" aria-label="Select Practice Set">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div style="font-size:18px;font-weight:800;">Select Practice Set</div>
              <button class="icon-btn" id="picker-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
            </div>
            <div class="picker-list">
              ${qPillsHtml}
              <button class="picker-item ${ui.quizFilter === 'WEAKEST' ? 'active' : ''}" data-pick-qfilter="WEAKEST">
                <div>
                  <div style="font-size:14.5px;font-weight:700;">${ui.quizFilter === 'WEAKEST' ? '▶ ' : ''}🎯 Weakest First (Adaptive)</div>
                  <div style="font-size:12px;color:var(--muted);margin-top:2px;">Missed + unseen prioritized by weakest sections</div>
                </div>
                <span style="font-size:13px;font-weight:700;color:var(--primary);white-space:nowrap;">${openWeakCount}</span>
              </button>
              <button class="picker-item ${ui.quizFilter === 'MISSED' ? 'active' : ''}" data-pick-qfilter="MISSED">
                <div style="font-size:14.5px;font-weight:700;">${ui.quizFilter === 'MISSED' ? '▶ ' : ''}🔁 Missed Items</div>
                <span style="font-size:13px;font-weight:700;color:${missedCount ? 'var(--warn)' : 'var(--muted)'};white-space:nowrap;">${missedCount}</span>
              </button>
              <button class="picker-item ${ui.quizFilter === 'ALL' ? 'active' : ''} ${allDone && ui.quizFilter !== 'ALL' ? 'done-item' : ''}" data-pick-qfilter="ALL">
                <div style="font-size:14.5px;font-weight:700;">${allDone ? '✓ ' : (ui.quizFilter === 'ALL' ? '▶ ' : '')}All Sections</div>
                <span style="font-size:13px;font-weight:700;color:${allDone ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${allAnswered}/${DATA.questions.length}</span>
              </button>
              ${setRows}
            </div>
          </div>
        </div>
      `;
    }

    if (ui.picker === 'trig') {
      const secs = ['ALL', 'Sec 1', 'Sec 2', 'Sec 3', 'Sec 4', 'Sec 5', 'Sec 6'];
      const curTargets = DATA.triggers
        .map((t, idx) => ({ t, id: t.id || ('r_' + idx) }))
        .filter(item => ui.trigFilter === 'ALL' || item.t.sec === ui.trigFilter);
      const canMarkRulesDone = curTargets.some(item => !progress.doneRules[item.id]);

      const rows = secs.map(s => {
        const indices = [];
        DATA.triggers.forEach((t, idx) => {
          if (s === 'ALL' || t.sec === s) indices.push(t.id || ('r_' + idx));
        });
        const doneCnt = indices.filter(id => !!progress.doneRules[id]).length;
        const complete = indices.length > 0 && doneCnt === indices.length;
        const active = ui.trigFilter === s;
        const prefix = complete ? '✓ ' : (active ? '▶ ' : '');
        return `
          <button class="picker-item ${active ? 'active' : ''} ${complete && !active ? 'done-item' : ''}" data-pick-trigsec="${s}">
            <div style="font-size:14.5px;font-weight:700;">${prefix}${s === 'ALL' ? 'All Sections' : s}</div>
            <span style="font-size:13px;font-weight:700;color:${complete ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${doneCnt}/${indices.length}</span>
          </button>
        `;
      }).join('');

      return `
        <div class="drawer-backdrop" id="picker-backdrop">
          <div class="drawer-sheet" role="dialog" aria-label="Filter Rules">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div style="font-size:18px;font-weight:800;">Filter Rules</div>
              <div style="display:flex;align-items:center;gap:7px;">
                ${canMarkRulesDone ? `<button class="icon-btn" id="mark-rules-btn" style="padding:7px 10px;font-size:12.5px;">✓ Mark ${ui.trigFilter === 'ALL' ? 'All' : ui.trigFilter} Done</button>` : ''}
                <button class="icon-btn" id="picker-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
              </div>
            </div>
            <div class="picker-list">
              ${rows}
            </div>
          </div>
        </div>
      `;
    }

    if (ui.picker === 'principle') {
      const list = DATA.principles || [];
      const activeEntries = [];
      const archivedEntries = [];
      list.forEach((p, idx) => {
        if (p.archived) archivedEntries.push({ p, idx });
        else activeEntries.push({ p, idx });
      });

      const activeDone = activeEntries.filter(({ p }) => !!progress.donePrinciples[p.id]).length;

      const renderPRow = (p, idx, isArchived) => {
        const done = !!progress.donePrinciples[p.id];
        const active = ui.pIdx === idx;
        const prefix = done ? '✓ ' : (active ? '▶ ' : '');
        const badgeIcon = p.lab ? '🧪 ' : '';
        const label = p.lab ? `${p.shortLabel || `Lab ${p.num}`} • ${p.title}` : `${p.num}. ${p.title}`;
        const styleAttr = isArchived && !active ? ' style="opacity:0.76;"' : '';
        return `
          <button class="picker-item ${active ? 'active' : ''} ${done && !active ? 'done-item' : ''}" data-pick-principle="${idx}"${styleAttr}>
            <div style="min-width:0;">
              <div style="font-size:14.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${prefix}${badgeIcon}${escHtml(label)}</div>
              <div style="font-size:12.5px;color:var(--muted);margin-top:2px;line-height:1.35;">${escHtml(p.guideScope || p.sec || '')}</div>
            </div>
            <span style="font-size:13px;font-weight:700;color:${done ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${done ? '✓' : '○'}</span>
          </button>
        `;
      };

      const activeRows = activeEntries.map(({ p, idx }) => renderPRow(p, idx, false)).join('');
      const archivedRows = archivedEntries.map(({ p, idx }) => renderPRow(p, idx, true)).join('');

      const archivedSection = archivedEntries.length > 0 ? `
        <button class="picker-item" id="toggle-archived-principles" style="margin-top:6px;background:transparent;border-style:dashed;opacity:0.86;">
          <div style="font-size:13.5px;font-weight:700;color:var(--muted);">📦 Archived Guides (${archivedEntries.length})</div>
          <span style="font-size:13px;font-weight:700;color:var(--muted);">${ui.showArchivedPrinciples ? '▾' : '▸'}</span>
        </button>
        ${ui.showArchivedPrinciples ? archivedRows : ''}
      ` : '';

      return `
        <div class="drawer-backdrop" id="picker-backdrop">
          <div class="drawer-sheet" role="dialog" aria-label="Interactive Principles">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div style="font-size:18px;font-weight:800;">Interactive Labs (${activeDone}/${activeEntries.length})</div>
              <button class="icon-btn" id="picker-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
            </div>
            <div class="picker-list">
              ${activeRows}
              ${archivedSection}
            </div>
          </div>
        </div>
      `;
    }

    if (ui.picker === 'duel') {
      const allDuels = DATA.duels || [];
      const doneTotal = allDuels.filter(d => !!progress.doneDuels[d.id]).length;
      const trickyTotal = allDuels.filter(d => !!progress.trickyDuels[d.id]).length;
      const unseenTotal = allDuels.filter(d => !progress.doneDuels[d.id] && !progress.trickyDuels[d.id]).length;
      const remTotal = unseenTotal + trickyTotal;
      const secs = ['Sec 1', 'Sec 2', 'Sec 3', 'Sec 4', 'Sec 5', 'Sec 6'];

      const secRows = secs.map(s => {
        const list = allDuels.filter(d => d.sec === s);
        const cnt = list.filter(d => !!progress.doneDuels[d.id]).length;
        const complete = list.length > 0 && cnt === list.length;
        const active = ui.duelFilter === s;
        const prefix = complete ? '✓ ' : (active ? '▶ ' : '');
        return `
          <button class="picker-item ${active ? 'active' : ''} ${complete && !active ? 'done-item' : ''}" data-pick-duelfilter="${s}">
            <div style="font-size:14.5px;font-weight:700;">${prefix}${s}</div>
            <span style="font-size:13px;font-weight:700;color:${complete ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${cnt}/${list.length}</span>
          </button>
        `;
      }).join('');

      return `
        <div class="drawer-backdrop" id="picker-backdrop">
          <div class="drawer-sheet" role="dialog" aria-label="Select Duel Mode">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div style="font-size:18px;font-weight:800;">⚔️ Quick Duel Mode</div>
              <div style="display:flex;align-items:center;gap:7px;">
                <button class="icon-btn" id="reshuffle-chill-btn" style="padding:7px 10px;font-size:12.5px;">↻ Fresh Round</button>
                <button class="icon-btn" id="picker-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
              </div>
            </div>
            <div class="picker-list">
              <button class="picker-item ${ui.duelFilter === 'ROUND10' ? 'active' : ''}" data-pick-duelfilter="ROUND10">
                <div>
                  <div style="font-size:14.5px;font-weight:700;">${ui.duelFilter === 'ROUND10' ? '▶ ' : ''}☕ Smart Chill Round</div>
                  <div style="font-size:12px;color:var(--muted);margin-top:2px;">No repeats for mastered • Missed + weakest sections first</div>
                </div>
                <span style="font-size:13px;font-weight:700;color:${remTotal ? 'var(--primary)' : 'var(--success)'};white-space:nowrap;">${remTotal ? `${remTotal} left` : '✓ Done'}</span>
              </button>
              <button class="picker-item ${ui.duelFilter === 'TRICKY' ? 'active' : ''}" data-pick-duelfilter="TRICKY">
                <div style="font-size:14.5px;font-weight:700;">${ui.duelFilter === 'TRICKY' ? '▶ ' : ''}🔁 Tricky Picks (2× to clear)</div>
                <span style="font-size:13px;font-weight:700;color:${trickyTotal ? 'var(--warn)' : 'var(--muted)'};white-space:nowrap;">${trickyTotal}</span>
              </button>
              <button class="picker-item ${ui.duelFilter === 'ALL' ? 'active' : ''} ${doneTotal === allDuels.length && allDuels.length > 0 && ui.duelFilter !== 'ALL' ? 'done-item' : ''}" data-pick-duelfilter="ALL">
                <div style="font-size:14.5px;font-weight:700;">${doneTotal === allDuels.length && allDuels.length > 0 ? '✓ ' : (ui.duelFilter === 'ALL' ? '▶ ' : '')}⚡ All Duels</div>
                <span style="font-size:13px;font-weight:700;color:${doneTotal === allDuels.length && allDuels.length > 0 ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">${doneTotal}/${allDuels.length}</span>
              </button>
              ${secRows}
            </div>
          </div>
        </div>
      `;
    }

    return '';
  }

  function renderSyncDrawer() {
    if (!ui.showSyncDrawer) return '';

    const lastTimeStr = ui.lastSyncedAt
      ? new Date(ui.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : 'Ready';

    const msgBanner = ui.syncMsg
      ? `<div style="background:var(--surface-2);border:1px solid ${ui.syncStatus === 'err' ? 'var(--danger)' : 'var(--primary)'};border-radius:12px;padding:10px 12px;font-size:13.5px;line-height:1.4;color:${ui.syncStatus === 'err' ? 'var(--danger)' : 'var(--text)'};">${ui.syncMsg}</div>`
      : '';

    const autoSyncHtml = `
      <div class="day-log-row" style="gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span style="font-size:14.5px;font-weight:800;color:var(--success);">🟢 Firebase Auto-Sync Active</span>
          <span style="font-size:12.5px;font-weight:600;color:var(--muted);">${ui.syncStatus === 'syncing' ? 'Syncing...' : `Synced • ${lastTimeStr}`}</span>
        </div>
        <div style="font-size:13px;color:var(--muted);line-height:1.4;">
          Automatic across any phone or laptop — just open Cadence and enter your access key. No pairing links or extra keys needed.
        </div>
        <button class="primary-btn" id="sync-now-btn" style="padding:11px 10px;font-size:14px;width:100%;" ${ui.syncStatus === 'syncing' ? 'disabled' : ''}>
          ${ui.syncStatus === 'syncing' ? 'Syncing...' : '↻ Sync Now'}
        </button>
      </div>
    `;

    const pasteBoxHtml = ui.showPasteBox
      ? `
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
          <input id="manual-sync-input" type="text" class="text-input" placeholder="Paste SYNC1:... code here" style="padding:10px 12px;font-size:14px;border-radius:11px;" autocomplete="off" />
          <button class="success-btn" id="apply-manual-sync-btn" style="padding:11px;font-size:14.5px;">Merge Imported Progress</button>
        </div>
      `
      : '';

    return `
      <div class="drawer-backdrop" id="sync-drawer-backdrop">
        <div class="drawer-sheet" role="dialog" aria-label="Cross-Device Sync">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div style="font-size:18px;font-weight:800;">☁ Cross-Device Sync</div>
            <button class="icon-btn" id="sync-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
          </div>

          ${msgBanner}
          ${autoSyncHtml}

          <div class="day-log-row" style="gap:9px;">
            <div style="font-size:13.5px;font-weight:800;color:var(--muted);">INSTANT TRANSFER (NO KEY NEEDED)</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <button class="sec-btn" id="copy-manual-sync-btn" style="padding:10px;font-size:13.5px;">📤 Copy Sync Code</button>
              <button class="sec-btn" id="toggle-paste-sync-btn" style="padding:10px;font-size:13.5px;">📥 Paste Sync Code</button>
            </div>
            ${pasteBoxHtml}
          </div>

          <button class="sec-btn" id="hard-refresh-btn" style="padding:10px;font-size:13.5px;width:100%;">↻ Check for App Update / Refresh</button>

          <div style="font-size:12px;color:var(--muted);line-height:1.4;">
            🔒 End-to-end encrypted locally with AES-256-GCM using your access key before leaving this device.
          </div>
        </div>
      </div>
    `;
  }

  async function forceAppRefresh() {
    if (swReloading) return;
    try {
      if (DATA) {
        saveUiState();
        saveProgress(false);
      }
      if (DATA && syncCfg && SESSION_PASS && navigator.onLine !== false) {
        await Promise.race([
          syncWithCloud({ silent: true }),
          new Promise(res => setTimeout(res, 2500))
        ]);
      }
      if (navigator.onLine !== false && 'caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      if (swReg) {
        await swReg.update().catch(() => {});
      }
    } catch (_) {}
    swReloading = true;
    window.location.reload();
  }

  function renderQueueDrawer() {
    if (!ui.showQueueDrawer) return '';
    const cards = getActiveCards();
    const curCard = cards[ui.cardIdx] || null;
    const queue = progress.termQueue || [];
    const anchorDeck = resolveQueueAnchorDeck();
    const nextNumMatch = anchorDeck && /^FP\s+(\d+)/.exec(anchorDeck.days || '');
    const nextLabel = nextNumMatch ? `FP ${Number(nextNumMatch[1]) + 1}` : 'next deck';
    const isCardTab = ui.queueTab !== 'queue';
    const cardTerms = curCard ? extractCardTerms(curCard) : [];

    const statusHtml = ui.queueStatus
      ? `<div class="ai-status-banner ${ui.queueStatusKind}">${escHtml(ui.queueStatus)}</div>`
      : '';

    let bodyHtml = '';
    if (isCardTab) {
      const chipsHtml = cardTerms.length
        ? `<div class="queue-chip-wrap">
            ${cardTerms.map(term => {
              const qd = isTermQueued(term);
              return `<button class="term-chip ${qd ? 'queued' : ''}" data-toggle-term="${escHtml(term)}">${qd ? '✓ ' : '+ '}${escHtml(term)}</button>`;
            }).join('')}
          </div>`
        : `<div style="font-size:13.5px;color:var(--muted);">Type any keyword or concept below to add it to your Deep-Dive Queue.</div>`;

      bodyHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="drawer-section-label">TAP KEY TERMS FROM THIS CARD</div>
          ${chipsHtml}
        </div>

        <form id="custom-term-form" style="display:flex;gap:8px;align-items:center;">
          <input id="custom-term-input" type="text" class="text-input" value="${escHtml(ui.queueCustomInput)}" placeholder="Add any custom term or concept..." style="padding:11px 13px;font-size:14.5px;border-radius:13px;" autocomplete="off" />
          <button type="submit" class="primary-btn" style="width:auto;padding:11px 16px;font-size:14px;flex-shrink:0;">+ Add</button>
        </form>

        ${queue.length > 0 ? `
          <button class="success-btn" id="switch-to-queue-tab-btn" style="padding:12px 16px;font-size:14.5px;">
            ✨ Review Queue (${queue.length}) →
          </button>
        ` : `
          <div style="font-size:12.5px;color:var(--muted);line-height:1.45;">
            Tip: You can also highlight any phrase directly on a card to queue it. Collect as many terms as you like across decks, then copy your queue to generate your next checkpoint decks.
          </div>
        `}
      `;
    } else {
      const listHtml = queue.length
        ? `<div class="day-log-list" style="max-height:240px;overflow-y:auto;">
            ${queue.map((item, idx) => `
              <div class="queue-item-row">
                <div style="min-width:0;">
                  <div style="font-size:14.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${idx + 1}. ${escHtml(item.term)}</div>
                  ${item.sourceDeckLabel ? `<div style="font-size:12px;color:var(--muted);margin-top:2px;">Queued from ${escHtml(item.sourceDeckLabel)}</div>` : ''}
                </div>
                <button class="queue-remove-btn" data-remove-term="${escHtml(item.id)}" aria-label="Remove term" title="Remove">✕</button>
              </div>
            `).join('')}
          </div>`
        : `<div class="day-log-row" style="text-align:center;color:var(--muted);font-size:14px;padding:18px 12px;">
            Your queue is empty. Tap terms in <strong>This Card</strong> or highlight any word on a card to queue concepts for your next checkpoint deck.
          </div>`;

      const deckPlanNote = queue.length > 5
        ? `Splits into ${Math.ceil(queue.length / 5)} decks starting at <strong style="color:var(--text);">${escHtml(nextLabel)}</strong>`
        : `Inserts as <strong style="color:var(--text);">${escHtml(nextLabel)}</strong> right after ${escHtml(anchorDeck ? anchorDeck.days : 'current deck')}`;

      bodyHtml = `
        ${statusHtml}
        ${listHtml}
        ${queue.length > 0 ? `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);">
            <span>${deckPlanNote}</span>
            <button id="clear-queue-btn" style="border:none;background:transparent;color:var(--muted);font-size:12.5px;font-weight:700;cursor:pointer;text-decoration:underline;flex-shrink:0;">Clear all</button>
          </div>
          <button class="primary-btn" id="copy-queue-chat-btn">
            📋 Copy Queue for Chat (${queue.length} ${queue.length === 1 ? 'term' : 'terms'})
          </button>
        ` : ''}
      `;
    }

    return `
      <div class="drawer-backdrop" id="queue-drawer-backdrop">
        <div class="drawer-sheet" role="dialog" aria-label="Dig Deeper and Term Queue">
          <div class="drawer-handle"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div style="font-size:18px;font-weight:800;">🔍 Dig Deeper</div>
            <button class="icon-btn" id="queue-close-btn" aria-label="Close" style="padding:7px 11px;font-size:14px;">✕</button>
          </div>

          <div class="drawer-seg" role="tablist">
            <button class="drawer-seg-btn ${isCardTab ? 'active' : ''}" data-queue-tab="card">🔍 This Card</button>
            <button class="drawer-seg-btn ${!isCardTab ? 'active' : ''}" data-queue-tab="queue">✨ Queue (${queue.length})</button>
          </div>

          ${isCardTab ? statusHtml : ''}
          ${bodyHtml}
        </div>
      </div>
    `;
  }

  function renderUtilPopover() {
    if (!ui.showUtilMenu) return '';
    const isLight = document.body.classList.contains('light');
    let syncText = 'Ready';
    let syncColor = 'var(--muted)';
    if (syncCfg) {
      if (ui.syncStatus === 'syncing') { syncText = '↻ Syncing…'; syncColor = 'var(--warn)'; }
      else if (ui.syncStatus === 'err') { syncText = '! Retry'; syncColor = 'var(--danger)'; }
      else { syncText = '● Synced'; syncColor = 'var(--success)'; }
    }
    return `
      <div class="util-popover-backdrop" id="util-popover-backdrop">
        <div class="util-popover" role="menu" aria-label="Workspace settings">
          <div class="util-row" style="cursor:default;">
            <span style="font-size:13px;font-weight:700;color:var(--muted);">Text Size</span>
            <div class="util-font-seg">
              <button class="util-font-pill ${ui.fontScale === 0 ? 'active' : ''}" data-set-font="0">A</button>
              <button class="util-font-pill ${ui.fontScale === 1 ? 'active' : ''}" data-set-font="1">A+</button>
              <button class="util-font-pill ${ui.fontScale === 2 ? 'active' : ''}" data-set-font="2">A++</button>
            </div>
          </div>
          <div class="util-divider"></div>
          <button class="util-row" id="util-sync-btn">
            <span>☁ Cloud Sync</span>
            <span style="font-size:12px;font-weight:700;color:${syncColor};">${syncText}</span>
          </button>
          <button class="util-row" id="util-theme-btn">
            <span>◐ Appearance</span>
            <span style="font-size:12px;font-weight:700;color:var(--muted);">${isLight ? 'Light' : 'Dark'}</span>
          </button>
          <button class="util-row" id="util-lock-btn">
            <span>🔒 Lock Workspace</span>
            <span style="font-size:12px;color:var(--muted);">→</span>
          </button>
        </div>
      </div>
    `;
  }

  function renderApp() {
    if (!DATA) return renderLock();
    saveUiState();
    const root = document.getElementById('root');
    const stats = computeStreakStats();

    let mainHtml = '';
    if (ui.tab === 'cards') mainHtml = renderCardsTab();
    else if (ui.tab === 'duel' || ui.tab === 'triggers') mainHtml = renderDuelTab();
    else if (ui.tab === 'quiz') mainHtml = renderQuizTab();
    else mainHtml = renderPrinciplesTab();

    root.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;">
            <img src="icon-192.png?v=11" alt="" style="width:27px;height:27px;border-radius:9px;flex-shrink:0;" />
            <div class="brand-title">${DATA.appTitle}</div>
          </div>
          <div style="display:flex;align-items:center;gap:7px;flex-shrink:0;">
            <button class="streak-chip ${stats.studiedToday ? '' : 'cold'}" id="streak-open-btn" title="Study Log & Weakness Radar">
              <span id="streak-count-label" style="display:inline-flex;align-items:center;gap:4px;"><span class="streak-fire">🔥</span> ${stats.displayStreak}d</span>
            </button>
            <button class="util-btn" id="util-menu-btn" aria-label="Settings and Sync" title="Text size, sync, theme & lock">
              ${UI_ICONS.gear}
              <span id="util-sync-dot" class="util-sync-dot ${syncDotClass()}"></span>
            </button>
          </div>
        </header>

        <main class="main-area">
          ${mainHtml}
        </main>

        <nav class="bottom-nav">
          <div class="bottom-nav-inner">
            <button class="nav-tab ${ui.tab === 'cards' ? 'active' : ''}" data-tab="cards">
              <span class="nav-pill">${UI_ICONS.cards(ui.tab === 'cards')}</span>
              <span>Cards</span>
            </button>
            <button class="nav-tab ${ui.tab === 'duel' || ui.tab === 'triggers' ? 'active' : ''}" data-tab="duel">
              <span class="nav-pill">${UI_ICONS.duel(ui.tab === 'duel' || ui.tab === 'triggers')}</span>
              <span>Duel</span>
            </button>
            <button class="nav-tab ${ui.tab === 'quiz' ? 'active' : ''}" data-tab="quiz">
              <span class="nav-pill">${UI_ICONS.practice(ui.tab === 'quiz')}</span>
              <span>Practice</span>
            </button>
            <button class="nav-tab ${ui.tab === 'principles' ? 'active' : ''}" data-tab="principles">
              <span class="nav-pill">${UI_ICONS.principles(ui.tab === 'principles')}</span>
              <span>Principles</span>
            </button>
          </div>
        </nav>

        ${renderTimeDrawer(stats)}
        ${renderSyncDrawer()}
        ${renderQueueDrawer()}
        ${renderPickerDrawer()}
        ${renderUtilPopover()}
      </div>
    `;

    bindEvents();
    if (ui.picker) scrollActivePickerIntoView();
  }

  function renderCardsTab() {
    const decks = getAllDecks();
    const flaggedTotal = activeFlaggedCount();
    const queueCount = (progress.termQueue || []).length;
    const resumeTarget = findCurrentTarget();
    const onResumeDeck = ui.deckIdx === resumeTarget.deckIdx;
    const curDeck = ui.deckIdx === 'flagged' ? null : decks[ui.deckIdx];
    const deckAllDone = curDeck ? isDeckComplete(curDeck) : false;
    const nextDeckExists = curDeck && !curDeck.archived && ui.deckIdx < decks.length - 1 && !decks[ui.deckIdx + 1].archived;

    const selectorLabel = curDeck
      ? `${curDeck.archived ? '📦 ' : ''}${curDeck.custom ? '✨ ' : ''}${deckAllDone ? '✓ ' : ''}${curDeck.days}: ${curDeck.title} (${deckDoneCount(curDeck)}/${curDeck.cards.length})`
      : `⭐ Saved (${flaggedTotal})`;

    const queuePillHtml = `
      <button class="queue-pill-btn ${queueCount > 0 ? 'has-items' : ''}" id="open-queue-btn" title="Dig Deeper & Term Queue">
        ${queueCount > 0 ? `✨ ${queueCount}` : '🔍'}
      </button>
    `;

    const rightActionHtml = !onResumeDeck
      ? `<button class="icon-btn" id="jump-current-btn" style="padding:8px 10px;font-size:12.5px;border-color:var(--primary);color:var(--primary);">▶ ${escHtml(decks[resumeTarget.deckIdx].days)}</button>`
      : (deckAllDone && nextDeckExists
          ? `<button class="icon-btn" id="next-deck-btn" style="background:var(--success);border-color:var(--success);color:var(--success-fg);font-size:12.5px;padding:8px 12px;">Next: ${escHtml(decks[ui.deckIdx + 1].days)} →</button>`
          : '');

    const selectorBarHtml = `
      <div class="selector-bar">
        <button class="dropdown-btn" id="open-deck-picker">
          <span class="dropdown-btn-label">${escHtml(selectorLabel)}</span>
          <span class="dropdown-caret">▾</span>
        </button>
        ${queuePillHtml}
        ${rightActionHtml}
      </div>
    `;

    const cards = getActiveCards();
    if (!cards.length) {
      return `
        ${selectorBarHtml}
        <div class="flashcard" style="justify-content:center;align-items:center;text-align:center;">
          <div style="font-size:18px;font-weight:700;">No saved cards yet</div>
          <div style="color:var(--muted);font-size:15px;">Tap ☆ Save on any tough card to keep it in your review pile.</div>
        </div>
      `;
    }

    if (ui.cardIdx >= cards.length) ui.cardIdx = 0;
    const c = cards[ui.cardIdx];
    const isFlagged = !!progress.flaggedCards[c.id];
    const isCardDone = !!progress.doneCards[c.id];

    const dotsHtml = cards.map((item, idx) => {
      let dCls = 'cdot';
      if (progress.doneCards[item.id]) dCls += ' done';
      if (idx === ui.cardIdx) dCls += ' current';
      return `<div class="${dCls}" data-dot="${idx}"></div>`;
    }).join('');

    const centerBtnHtml = ui.flipped
      ? `<button class="success-btn" id="card-got-it">${isCardDone ? '✓ Done • Next →' : '✓ Got It • Next'}</button>`
      : `<button class="primary-btn" id="card-flip">Reveal Answer</button>`;

    const selPreview = ui.selectedText ? ui.selectedText.slice(0, 34) + (ui.selectedText.length > 34 ? '…' : '') : '';
    const selBarHtml = ui.selectedText ? `
      <div class="sel-queue-bar" id="sel-queue-bar">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Highlight: "${escHtml(selPreview)}"</span>
        <button id="queue-selected-btn">+ Queue</button>
      </div>
    ` : '';

    return `
      ${selectorBarHtml}

      <div class="card-dots">${dotsHtml}</div>

      <div class="flashcard ${isCardDone ? 'card-done' : ''}" id="flashcard-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="badge">${isCardDone ? '✓ ' : ''}${escHtml(c.tag)}</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <span style="font-size:13px;font-weight:700;color:var(--muted);">${ui.cardIdx + 1}/${cards.length}</span>
            <button class="icon-btn" id="flag-card-btn" style="padding:5px 10px;font-size:13px;">
              ${isFlagged ? '⭐ Saved' : '☆ Save'}
            </button>
          </div>
        </div>

        <div class="card-body">${fmtText(ui.flipped ? c.a : c.q)}</div>

        <div style="display:flex;flex-direction:column;gap:10px;">
          ${ui.flipped ? `<div class="card-tip"><strong>⚡ Key Rule:</strong> ${fmtText(c.tip)}</div>` : ''}
          ${ui.flipped ? `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <button class="icon-btn" id="card-dig-deeper-btn" style="padding:6px 11px;font-size:12.5px;border-color:var(--primary);color:var(--primary);">
                🔍 Dig Deeper${queueCount > 0 ? ` (${queueCount})` : ''}
              </button>
              <span style="font-size:12.5px;font-weight:600;color:var(--muted);">Tap card to flip</span>
            </div>
          ` : `
            <div style="text-align:center;font-size:13.5px;font-weight:600;color:var(--primary);">
              👆 Tap anywhere on card to flip
            </div>
          `}
        </div>
      </div>

      <div id="sel-queue-slot" style="flex-shrink:0;">${selBarHtml}</div>

      <div class="thumb-controls">
        <button class="sec-btn" id="card-prev" aria-label="Previous card" ${ui.cardIdx === 0 ? 'disabled' : ''}>←</button>
        ${centerBtnHtml}
        <button class="sec-btn" id="card-next" aria-label="Next card" ${ui.cardIdx === cards.length - 1 ? 'disabled' : ''}>→</button>
      </div>
    `;
  }

  function renderDuelTab() {
    if (ui.duelSub === 'rules') {
      return renderTriggersTab();
    }

    const allDuels = DATA.duels || [];
    const doneTotal = allDuels.filter(d => !!progress.doneDuels[d.id]).length;
    const trickyCount = allDuels.filter(d => !!progress.trickyDuels[d.id]).length;
    const unseenCount = allDuels.filter(d => !progress.doneDuels[d.id] && !progress.trickyDuels[d.id]).length;
    const remCount = unseenCount + trickyCount;
    const list = getActiveDuels();

    let dropLabel = '';
    if (ui.duelFilter === 'ROUND10') {
      if (ui.duelRefreshPass) {
        dropLabel = `↻ Review Pass (${Math.min(ui.duelIdx + 1, Math.max(1, list.length))}/${list.length || 10})`;
      } else if (!list.length) {
        dropLabel = `✓ All ${allDuels.length} Mastered`;
      } else {
        dropLabel = `☕ Chill Round (${Math.min(ui.duelIdx + 1, list.length)}/${list.length})`;
      }
    } else if (ui.duelFilter === 'TRICKY') {
      dropLabel = `🔁 Tricky Picks (${list.length})`;
    } else if (ui.duelFilter === 'ALL') {
      dropLabel = `⚡ All Duels (${doneTotal}/${allDuels.length})`;
    } else {
      const secDone = list.filter(d => !!progress.doneDuels[d.id]).length;
      const complete = list.length > 0 && secDone === list.length;
      dropLabel = `${complete ? '✓ ' : ''}${ui.duelFilter} (${secDone}/${list.length})`;
    }

    const comboHtml = ui.duelCombo >= 2
      ? `<span class="combo-pill">⚡ ${ui.duelCombo}x</span>`
      : '';

    const topBarHtml = `
      <div class="selector-bar">
        <button class="dropdown-btn" id="open-duel-picker">
          <span class="dropdown-btn-label">${dropLabel}</span>
          <span class="dropdown-caret">▾</span>
        </button>
        ${comboHtml}
        <button class="icon-btn" id="toggle-duel-rules-btn" style="padding:8.5px 13px;font-size:13.5px;font-weight:600;color:var(--muted);">${UI_ICONS.rules}<span>Rules</span></button>
      </div>
    `;

    if (ui.duelFilter === 'ROUND10' && ui.duelRoundDone && list.length > 0) {
      const roundHits = list.filter(item => ui.duelSessionPicks[item.id] === item.ans).length;
      const nextBtnHtml = remCount > 0
        ? `<button class="primary-btn" id="duel-new-round-btn" style="padding:14px 16px;">⚡ Deal Next ${Math.min(10, remCount)} Unseen/Tricky</button>`
        : `<button class="primary-btn" id="duel-refresh-pass-btn" style="padding:14px 16px;">↻ Start Fresh 10-Pick Review</button>`;
      return `
        ${topBarHtml}
        <div class="duel-prompt-card" style="gap:14px;">
          <div style="font-size:34px;line-height:1;">${remCount === 0 ? '🏆✨' : '☕✨'}</div>
          <div style="font-size:22px;font-weight:800;">${remCount === 0 ? 'All Duels Mastered!' : 'Chill Round Complete!'}</div>
          <div style="font-size:16px;color:var(--muted);line-height:1.5;max-width:420px;">
            You nailed <strong style="color:var(--success);">${roundHits}/${list.length}</strong> quick picks this round.<br/>
            Bank mastered: <strong>${doneTotal}/${allDuels.length}</strong>${remCount > 0 ? ` • ${unseenCount} unseen, ${trickyCount} tricky left` : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:9px;width:100%;max-width:320px;margin-top:4px;">
            ${nextBtnHtml}
            ${trickyCount > 0 ? `<button class="sec-btn" id="duel-go-tricky-btn" style="padding:12px 14px;">🔁 Review ${trickyCount} Tricky ${trickyCount === 1 ? 'Pick' : 'Picks'}</button>` : ''}
          </div>
        </div>
      `;
    }

    if (!list.length) {
      if (ui.duelFilter === 'ROUND10') {
        return `
          ${topBarHtml}
          <div class="duel-prompt-card" style="gap:14px;">
            <div style="font-size:36px;line-height:1;">🏆✨</div>
            <div style="font-size:22px;font-weight:800;">All ${allDuels.length} Duels Mastered!</div>
            <div style="color:var(--muted);font-size:15.5px;line-height:1.5;max-width:400px;">
              You’ve cleared every single duel cleanly with zero tricky picks left. Want an optional review pass weighted toward your toughest topics?
            </div>
            <button class="primary-btn" id="duel-refresh-pass-btn" style="padding:13px 18px;margin-top:4px;">↻ Start 10-Pick Review Pass</button>
          </div>
        `;
      }
      return `
        ${topBarHtml}
        <div class="duel-prompt-card" style="gap:12px;">
          <div style="font-size:20px;font-weight:800;">✨ Zero tricky duels left!</div>
          <div style="color:var(--muted);font-size:15.5px;max-width:380px;">You’ve cleared every tricky binary pick. Ready for fresh unseen duels?</div>
          <button class="primary-btn" id="duel-new-round-btn" style="padding:13px 18px;margin-top:4px;">☕ Open Smart Chill Round</button>
        </div>
      `;
    }

    if (ui.duelIdx >= list.length) ui.duelIdx = 0;
    const d = list[ui.duelIdx];
    const picked = ui.duelSessionPicks[d.id];
    const answered = picked !== undefined;
    const isMastered = !!progress.doneDuels[d.id];
    const isTricky = !!progress.trickyDuels[d.id];
    const st = getItemStat('d', d.id);

    const dotsHtml = list.map((item, idx) => {
      let cls = 'cdot';
      const sPick = ui.duelSessionPicks[item.id];
      if (sPick !== undefined) {
        cls += sPick === item.ans ? ' done' : ' wrong';
      } else if (ui.duelFilter !== 'ROUND10' && progress.doneDuels[item.id]) {
        cls += ' done';
      }
      if (idx === ui.duelIdx) cls += ' current';
      return `<div class="${cls}" data-dueldot="${idx}"></div>`;
    }).join('');

    const tileCls = idx => {
      if (!answered) return 'duel-tile';
      if (idx === d.ans) return 'duel-tile win';
      if (idx === picked && idx !== d.ans) return 'duel-tile miss';
      return 'duel-tile dim';
    };

    const tileBadge = idx => {
      if (!answered) return '';
      if (idx === d.ans) return `<span style="font-size:12.5px;font-weight:800;color:var(--success);">✓ Pick</span>`;
      if (idx === picked) return `<span style="font-size:12px;font-weight:700;color:var(--warn);">Not quite</span>`;
      return '';
    };

    let masteryNoteHtml = '';
    if (answered) {
      if (picked !== d.ans) {
        masteryNoteHtml = `<div style="margin-top:6px;font-size:12.5px;font-weight:700;color:var(--warn);">🔁 Added to retry queue — 2 clean hits to lock in</div>`;
      } else if (isTricky) {
        masteryNoteHtml = `<div style="margin-top:6px;font-size:12.5px;font-weight:700;color:var(--primary);">✓ 1/2 clean — will return once more to lock into muscle memory</div>`;
      } else if (st.misses > 0 && st.streak >= 2) {
        masteryNoteHtml = `<div style="margin-top:6px;font-size:12.5px;font-weight:700;color:var(--success);">✓ 2/2 locked in — retired from retry queue!</div>`;
      }
    }

    const feedbackHtml = answered
      ? `
        <div class="duel-feedback" id="duel-feedback-box" style="cursor:pointer;border-left-color:${picked === d.ans ? 'var(--success)' : 'var(--warn)'};">
          <strong style="color:${picked === d.ans ? 'var(--success)' : 'var(--warn)'};">${picked === d.ans ? '✓ Spot on:' : '💡 Quick rule:'}</strong>
          <span style="margin-left:4px;">${fmtText(d.why)}</span>
          ${masteryNoteHtml}
        </div>
      `
      : '';

    let centerActionHtml = `<button class="sec-btn" disabled style="opacity:0.7;">Tap A or B above</button>`;
    if (answered) {
      if (ui.duelFilter === 'ROUND10' && ui.duelIdx === list.length - 1) {
        centerActionHtml = `<button class="success-btn" id="duel-finish-round">🎉 Finish Round →</button>`;
      } else if (ui.duelIdx < list.length - 1) {
        centerActionHtml = `<button class="primary-btn" id="duel-next-main">Next Duel →</button>`;
      } else {
        centerActionHtml = `<button class="success-btn" id="duel-new-round-btn">☕ Next Round →</button>`;
      }
    }

    return `
      ${topBarHtml}
      <div class="card-dots">${dotsHtml}</div>

      <div class="duel-stage">
        <div class="duel-prompt-card ${isMastered ? 'done-card' : ''}" id="duel-prompt-box">
          <div class="duel-prompt-text">${fmtText(d.prompt)}</div>
        </div>

        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="duel-tiles">
            <button class="${tileCls(0)}" data-duel-pick="0">
              <div style="display:flex;justify-content:space-between;align-items:center;width:100%;gap:6px;">
                <span style="font-size:12px;font-weight:800;color:var(--muted);">A</span>
                ${tileBadge(0)}
              </div>
              <div class="duel-tile-label">${fmtText(d.a)}</div>
            </button>
            <button class="${tileCls(1)}" data-duel-pick="1">
              <div style="display:flex;justify-content:space-between;align-items:center;width:100%;gap:6px;">
                <span style="font-size:12px;font-weight:800;color:var(--muted);">B</span>
                ${tileBadge(1)}
              </div>
              <div class="duel-tile-label">${fmtText(d.b)}</div>
            </button>
          </div>

          ${feedbackHtml}
        </div>
      </div>

      <div class="thumb-controls">
        <button class="sec-btn" id="duel-prev" aria-label="Previous duel" ${ui.duelIdx === 0 ? 'disabled' : ''}>←</button>
        ${centerActionHtml}
        <button class="sec-btn" id="duel-next" aria-label="Skip duel" ${ui.duelIdx === list.length - 1 ? 'disabled' : ''}>→</button>
      </div>
    `;
  }

  function renderTriggersTab() {
    const q = ui.trigSearch.toLowerCase().trim();
    const indexed = DATA.triggers.map((t, idx) => ({ t, idx, id: t.id || ('r_' + idx) }));
    const secScope = indexed.filter(item => ui.trigFilter === 'ALL' || item.t.sec === ui.trigFilter);
    const secDoneCnt = secScope.filter(item => !!progress.doneRules[item.id]).length;
    const secComplete = secScope.length > 0 && secDoneCnt === secScope.length;

    const list = secScope.filter(item => {
      if (!q) return true;
      return (item.t.cue + ' ' + item.t.pick + ' ' + item.t.avoid).toLowerCase().includes(q);
    });

    const secs = ['Sec 1', 'Sec 2', 'Sec 3', 'Sec 4', 'Sec 5', 'Sec 6'];
    const curSecPos = secs.indexOf(ui.trigFilter);
    const nextSec = curSecPos >= 0 && curSecPos < secs.length - 1 ? secs[curSecPos + 1] : null;

    const items = list.map(({ t, id }) => {
      const isDone = !!progress.doneRules[id];
      return `
        <div class="trigger-card" style="${isDone ? 'border-color:rgba(16,185,129,0.55);' : ''}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="badge" style="${isDone ? 'color:var(--success);' : ''}">${isDone ? '✓ ' : ''}${t.sec}</span>
            <button class="icon-btn" data-toggle-rule="${id}" style="padding:5px 10px;font-size:12.5px;${isDone ? 'border-color:rgba(16,185,129,0.55);color:var(--success);background:var(--success-bg);' : ''}">
              ${isDone ? '✓ Done' : '○ Mark Read'}
            </button>
          </div>
          <div class="rule-cue">“${fmtText(t.cue)}”</div>
          <div class="box-win">
            <div style="font-size:12.5px;font-weight:800;color:var(--success);margin-bottom:5px;">✅ PICK</div>
            <div class="rule-pick">${fmtText(t.pick)}</div>
          </div>
          <div class="box-avoid">
            <div style="font-size:12.5px;font-weight:800;color:var(--danger);margin-bottom:5px;">❌ AVOID</div>
            <div class="rule-avoid">${fmtText(t.avoid)}</div>
          </div>
        </div>
      `;
    }).join('');

    const footerActionHtml = !q && ui.trigFilter !== 'ALL'
      ? (secComplete
          ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 14px;border-radius:15px;background:var(--success-bg);border:1px solid var(--success);">
               <span style="font-size:14px;font-weight:800;color:var(--success);">✓ ${ui.trigFilter} Rules Complete (${secDoneCnt}/${secScope.length})</span>
               ${nextSec ? `<button class="icon-btn" id="next-trigsec-btn" style="background:var(--success);border-color:var(--success);color:var(--success-fg);padding:7px 12px;font-size:13px;">Next: ${nextSec} →</button>` : ''}
             </div>`
          : `<button class="sec-btn" id="mark-rules-inline-btn" style="padding:12px;font-size:14.5px;">✓ Mark All ${ui.trigFilter} Rules Done (${secDoneCnt}/${secScope.length})</button>`)
      : '';

    const dropLabel = ui.trigFilter === 'ALL'
      ? `${secComplete ? '✓ ' : ''}All (${secDoneCnt}/${secScope.length})`
      : `${secComplete ? '✓ ' : ''}${ui.trigFilter} (${secDoneCnt}/${secScope.length})`;

    return `
      <div class="selector-bar">
        <button class="icon-btn" id="toggle-duel-rules-btn" style="padding:8.5px 13px;font-size:13.5px;font-weight:700;background:var(--primary-soft);border-color:transparent;color:var(--primary-soft-fg);">${UI_ICONS.bolt}<span>Duel</span></button>
        <input id="trig-search" class="text-input" placeholder="Search ${DATA.triggers.length} rules..." value="${ui.trigSearch.replace(/"/g, '&quot;')}" style="flex:1;min-width:0;padding:8.5px 14px;font-size:14.5px;border-radius:999px;" />
        <button class="dropdown-btn" id="open-trig-picker" style="flex:0 0 auto;width:auto;${secComplete ? 'border-color:rgba(16,185,129,0.6);color:var(--success);' : ''}">
          <span class="dropdown-btn-label">${dropLabel}</span>
          <span class="dropdown-caret">▾</span>
        </button>
      </div>
      <div class="scroll-pane">
        ${items || '<div style="text-align:center;color:var(--muted);padding:32px 0;">No matching rules.</div>'}
        ${footerActionHtml}
      </div>
    `;
  }

  function renderQuizTab() {
    const missedCount = Object.values(progress.missedQs).filter(Boolean).length;
    const qs = getActiveQuestions();

    const activeFilterLabel = ui.quizFilter === 'ALL'
      ? 'All Sections'
      : (ui.quizFilter === 'MISSED' ? `🔁 Missed (${missedCount})` : (ui.quizFilter === 'WEAKEST' ? '🎯 Weakest First' : ui.quizFilter));

    if (!qs.length) {
      return `
        <div class="selector-bar">
          <button class="dropdown-btn" id="open-quiz-picker">
            <span class="dropdown-btn-label">${activeFilterLabel}</span>
            <span class="dropdown-caret">▾</span>
          </button>
        </div>
        <div class="quiz-card" style="justify-content:center;align-items:center;text-align:center;padding:36px 20px;">
          <div style="font-size:18px;font-weight:700;">${ui.quizFilter === 'WEAKEST' ? 'All practice questions cleared! 🎉' : 'Zero missed items right now! 🎉'}</div>
          <div style="font-size:15.5px;color:var(--muted);">${ui.quizFilter === 'WEAKEST' ? 'Zero unanswered or missed questions left across all sections.' : 'Any question you miss lands here automatically until you clear it cleanly twice.'}</div>
        </div>
      `;
    }

    if (ui.qIdx >= qs.length) ui.qIdx = 0;
    const q = qs[ui.qIdx];
    const chosen = progress.answers[q.id];
    const qStat = getItemStat('q', q.id);
    const isActiveMissed = !!progress.missedQs[q.id];

    const answeredList = qs.filter(item => progress.answers[item.id] !== undefined);
    const rightCount = answeredList.filter(item => isQuizAnswerCorrect(item, progress.answers[item.id])).length;
    const setComplete = ui.quizFilter !== 'MISSED' && ui.quizFilter !== 'WEAKEST' && qs.length > 0 && answeredList.length === qs.length;
    const hasOpenAnywhere = DATA.questions.some(item => progress.answers[item.id] === undefined);
    const showResumeBtn = chosen !== undefined && ui.quizFilter !== 'MISSED' && ui.quizFilter !== 'WEAKEST' && hasOpenAnywhere;
    const m = Math.floor(ui.secLeft / 60);
    const s = String(ui.secLeft % 60).padStart(2, '0');

    const sets = getQuizSets();
    const curSecPos = sets.indexOf(ui.quizFilter);
    const nextQuizSec = curSecPos >= 0 && curSecPos < sets.length - 1 ? sets[curSecPos + 1] : null;

    const qProgressHtml = qs.length <= 20
      ? `<div class="card-dots">${qs.map((item, idx) => {
          let dCls = 'cdot';
          const ans = progress.answers[item.id];
          if (ans !== undefined) {
            dCls += isQuizAnswerCorrect(item, ans) ? ' done' : ' wrong';
          }
          if (idx === ui.qIdx) dCls += ' current';
          return `<div class="${dCls}" data-qdot="${idx}"></div>`;
        }).join('')}</div>`
      : `<div style="flex-shrink:0;width:100%;height:6px;border-radius:99px;background:var(--surface-2);border:1px solid var(--border);overflow:hidden;">
           <div style="height:100%;width:${Math.round((answeredList.length / qs.length) * 100)}%;background:var(--success);transition:width .2s;"></div>
         </div>`;

    const multi = isMultiSelectQ(q);
    const reqCount = multi ? q.ans.length : 1;
    const pendingMulti = (multi && ui.quizPendingMulti && Array.isArray(ui.quizPendingMulti[q.id])) ? ui.quizPendingMulti[q.id] : [];
    const optLetters = ['A', 'B', 'C', 'D', 'E', 'F'];
    const optsHtml = q.opts.map((opt, idx) => {
      let cls = 'opt-btn';
      let cap = optLetters[idx] || String(idx + 1);
      if (chosen !== undefined) {
        if (multi) {
          const isAnsOpt = q.ans.includes(idx);
          const wasPicked = Array.isArray(chosen) && chosen.includes(idx);
          if (isAnsOpt && wasPicked) { cls += ' correct'; cap = '✓'; }
          else if (isAnsOpt) { cls += ' missed-correct'; cap = '✓'; }
          else if (wasPicked) { cls += ' wrong'; cap = '✕'; }
          else { cls += ' dim'; }
        } else {
          if (idx === q.ans) { cls += ' correct'; cap = '✓'; }
          else if (idx === chosen) { cls += ' wrong'; cap = '✕'; }
          else { cls += ' dim'; }
        }
      } else if (multi && pendingMulti.includes(idx)) {
        cls += ' picked';
      }
      return `
        <button class="${cls}" data-opt="${idx}">
          <span class="opt-keycap">${cap}</span>
          <span style="min-width:0;flex:1;">${fmtText(opt)}</span>
        </button>
      `;
    }).join('');

    const multiSubmitHtml = (multi && chosen === undefined)
      ? `<button class="primary-btn" id="submit-multi-q" ${pendingMulti.length === reqCount ? '' : 'disabled'}>${pendingMulti.length === reqCount ? `Submit ${reqCount} Choices` : `Select ${reqCount} Choices (${pendingMulti.length}/${reqCount})`}</button>`
      : '';

    let qMasteryNoteHtml = '';
    if (chosen !== undefined) {
      if (!isQuizAnswerCorrect(q, chosen)) {
        qMasteryNoteHtml = `<div style="margin-top:8px;font-size:12.5px;font-weight:700;color:var(--warn);">🔁 Added to Missed & Weakness Radar — 2 clean retries to clear</div>`;
      } else if (isActiveMissed) {
        qMasteryNoteHtml = `<div style="margin-top:8px;font-size:12.5px;font-weight:700;color:var(--primary);">✓ 1/2 clean retry — stays in Missed for 1 more pass to lock in</div>`;
      } else if (qStat.misses > 0 && qStat.streak >= 2) {
        qMasteryNoteHtml = `<div style="margin-top:8px;font-size:12.5px;font-weight:700;color:var(--success);">✓ 2/2 locked in — cleared from Missed queue!</div>`;
      }
    }

    const rightControlBtn = (ui.qIdx === qs.length - 1 && setComplete && nextQuizSec)
      ? `<button class="success-btn" id="next-qsec-btn">✓ Done • ${nextQuizSec} →</button>`
      : `<button class="primary-btn" id="q-next" ${ui.qIdx === qs.length - 1 ? 'disabled' : ''}>Next →</button>`;

    return `
      <div class="selector-bar">
        <button class="dropdown-btn" id="open-quiz-picker" style="${setComplete ? 'border-color:rgba(16,185,129,0.6);' : ''}">
          <span class="dropdown-btn-label" style="${setComplete ? 'color:var(--success);' : ''}">${setComplete ? '✓ ' : ''}${activeFilterLabel} • Q ${ui.qIdx + 1}/${qs.length}</span>
          <span class="dropdown-caret">▾</span>
        </button>
        ${showResumeBtn ? `<button class="icon-btn" id="jump-quiz-open-btn" style="padding:7px 9px;font-size:12.5px;border-color:var(--primary);color:var(--primary);">▶ Next</button>` : `<span style="font-size:13px;font-weight:700;color:${setComplete ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">✓ ${rightCount}/${answeredList.length}</span>`}
        <button class="icon-btn" id="toggle-timer" style="padding:7px 9px;font-size:12.5px;">
          <span id="timer-badge">${ui.timerOn ? `⏱ ${m}:${s}` : '⏱ Off'}</span>
        </button>
      </div>

      ${qProgressHtml}

      <div class="flat-scroll-card" id="quiz-card-box">
        ${multi ? `<div style="display:flex;justify-content:flex-end;"><span class="badge" style="color:var(--primary);border-color:var(--primary);">Choose ${reqCount}</span></div>` : ''}
        <div class="quiz-q">${fmtText(q.q)}</div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${optsHtml}
        </div>
        ${multiSubmitHtml}
        ${chosen !== undefined ? `
          <div class="card-tip">
            <strong>Why:</strong> ${fmtText(q.exp)}
            ${qMasteryNoteHtml}
            <div style="margin-top:10px;">
              <button class="icon-btn" id="retry-q" style="font-size:13px;padding:6px 10px;">Reset Question</button>
            </div>
          </div>
        ` : ''}
      </div>

      <div class="quiz-controls">
        <button class="sec-btn" id="q-prev" ${ui.qIdx === 0 ? 'disabled' : ''}>← Prev</button>
        ${rightControlBtn}
      </div>
    `;
  }

  function principleMaxStep(p) {
    if (p && p.lab && Array.isArray(p.lab.steps) && p.lab.steps.length) {
      return p.lab.steps.length - 1;
    }
    return (p && p.visual && (p.visual.html || p.visual.svg)) ? 4 : 3;
  }

  function getLabStepState(pId, stepIdx, defaults) {
    if (!ui.labState) ui.labState = {};
    const key = `${pId}:${stepIdx}`;
    if (!ui.labState[key]) {
      ui.labState[key] = JSON.parse(JSON.stringify(defaults || {}));
    }
    return ui.labState[key];
  }

  function renderInteractiveLab(p, list) {
    const steps = (p.lab && Array.isArray(p.lab.steps)) ? p.lab.steps : [];
    if (!steps.length) return '';
    if (ui.pStep < 0 || ui.pStep >= steps.length) ui.pStep = 0;

    const step = steps[ui.pStep];
    const isDone = !!progress.donePrinciples[p.id];
    const activeLabs = list.filter(item => !item.archived);
    const activeLabPos = activeLabs.findIndex(item => item.id === p.id);
    const hasNextActiveLab = activeLabPos !== -1 && activeLabPos < activeLabs.length - 1;
    const selectorTitle = `${isDone ? '✓ ' : ''}🧪 ${p.shortLabel || `Lab ${p.num}`}: ${p.title}`;

    const stepDotsHtml = steps.map((_, idx) => {
      let cls = 'cdot';
      if (idx < ui.pStep) cls += ' done';
      if (idx === ui.pStep) cls += ' current';
      return `<div class="${cls}" data-pstep="${idx}"></div>`;
    }).join('');

    let stageHtml = '';
    let feedbackHtml = '';
    let stepSolved = true;

    if (step.type === 'flowCompare') {
      const st = getLabStepState(p.id, ui.pStep, { modeIdx: 0 });
      const modes = step.modes || [];
      const cur = modes[st.modeIdx] || modes[0];
      const modeBtns = modes.map((m, i) => `
        <button class="lab-mode-btn ${i === st.modeIdx ? 'active' : ''}" data-lab-mode="${i}">${escHtml(m.label)}</button>
      `).join('');
      const rightBlocks = (cur.rightBlocks || []).map(b => `
        <div class="lab-tray-pill" style="background:${b.color};">
          <span>${escHtml(b.label)}</span>
          ${b.meta ? `<span style="opacity:0.85;">${escHtml(b.meta)}</span>` : ''}
        </div>
      `).join('');
      stageHtml = `
        <div class="lab-mode-seg">${modeBtns}</div>
        <div class="lab-flow-row">
          <div class="lab-flow-node accent">
            <div style="font-size:11px;font-weight:800;color:var(--primary);text-transform:uppercase;letter-spacing:0.05em;">${escHtml(cur.leftKicker || '')}</div>
            <div style="font-size:15px;font-weight:800;">${escHtml(cur.leftTitle || '')}</div>
            <div style="font-size:12.5px;color:var(--muted);line-height:1.4;">${fmtText(cur.leftDesc || '')}</div>
          </div>
          <div class="lab-flow-pipe">
            <span class="lab-pipe-arrow">→</span>
            <span style="font-size:10.5px;font-weight:700;color:var(--muted);text-align:center;max-width:56px;line-height:1.2;">${escHtml(cur.pipeLabel || '')}</span>
          </div>
          <div class="lab-flow-node ${cur.rightTone || 'ok'}">
            <div style="font-size:11px;font-weight:800;color:${cur.rightTone === 'warn' ? 'var(--danger)' : 'var(--success)'};text-transform:uppercase;letter-spacing:0.05em;">${escHtml(cur.rightKicker || '')}</div>
            <div style="font-size:15px;font-weight:800;">${escHtml(cur.rightTitle || '')}</div>
            <div class="lab-tray-blocks">${rightBlocks}</div>
          </div>
        </div>
      `;
      if (cur.note) {
        feedbackHtml = `<div class="lab-feedback ${cur.noteTone || ''}">${fmtText(cur.note)}</div>`;
      }
    } else if (step.type === 'stackCompare') {
      const st = getLabStepState(p.id, ui.pStep, { modeIdx: 0 });
      const modes = step.modes || [];
      const cur = modes[st.modeIdx] || modes[0];
      const segs = cur.segments || [];
      const total = Math.round(segs.reduce((s, x) => s + (x.value || 0), 0) * 10) / 10;
      const limit = step.limit || 24;
      const scaleMax = step.scaleMax || Math.max(limit * 1.5, total);
      const isSafe = total <= limit;
      const limitPct = Math.min(92, Math.max(12, Math.round((limit / scaleMax) * 100)));

      const modeBtns = modes.map((m, i) => `
        <button class="lab-mode-btn ${i === st.modeIdx ? 'active' : ''}" data-lab-mode="${i}">${escHtml(m.label)}</button>
      `).join('');

      const barsHtml = segs.map(seg => {
        const w = Math.max(0, Math.min(100, (seg.value / scaleMax) * 100));
        return `<div class="lab-stack-seg" style="width:${w.toFixed(1)}%;background:${seg.color};">${w >= 12 ? `${seg.value}` : ''}</div>`;
      }).join('');

      const legendHtml = segs.filter(s => s.value > 0).map(seg => `
        <span class="lab-legend-item">
          <span class="lab-legend-dot" style="background:${seg.color};"></span>
          <span>${escHtml(seg.label)}: <strong>${seg.value} ${escHtml(step.unit || '')}</strong></span>
        </span>
      `).join('');

      stageHtml = `
        <div class="lab-mode-seg">${modeBtns}</div>
        <div class="lab-meter-head">
          <div>
            <span class="lab-meter-total" style="color:${isSafe ? 'var(--success)' : 'var(--danger)'};">${total} ${escHtml(step.unit || '')}</span>
            <span style="font-size:13.5px;color:var(--muted);font-weight:700;"> / ${limit} ${escHtml(step.unit || '')}</span>
          </div>
          <span class="lab-status-pill ${isSafe ? 'ok' : 'bad'}">${escHtml(isSafe ? (cur.safeBadge || '✓ Fits') : (cur.crashBadge || '💥 Overflow'))}</span>
        </div>
        <div class="lab-stack-wrap">
          <div class="lab-limit-line ${isSafe ? 'safe' : ''}" style="left:${limitPct}%;">
            <span class="lab-limit-tag">${escHtml(step.limitLabel || `${limit} ${step.unit || ''}`)}</span>
          </div>
          <div class="lab-stack-track ${isSafe ? 'safe' : 'crash'}">${barsHtml}</div>
        </div>
        <div class="lab-legend">${legendHtml}</div>
      `;
      if (cur.note) {
        feedbackHtml = `<div class="lab-feedback ${isSafe ? 'ok' : 'bad'}">${fmtText(cur.note)}</div>`;
      }
    } else if (step.type === 'stackLab') {
      const defStepperIdx = (step.stepper && typeof step.stepper.defaultIdx === 'number') ? step.stepper.defaultIdx : 0;
      const st = getLabStepState(p.id, ui.pStep, { stepValIdx: defStepperIdx, toggles: {}, lastMsg: '', lastTone: '' });
      const curStepVal = step.stepper ? step.stepper.values[st.stepValIdx] : 1;
      const computedSegs = (step.segments || []).map(seg => {
        let val = seg.base;
        if (seg.scaleWithStepper && step.stepper && step.stepper.baseVal) {
          val = val * (curStepVal / step.stepper.baseVal);
        }
        (step.toggles || []).forEach(tg => {
          if (st.toggles[tg.id] && tg.multipliers && tg.multipliers[seg.id] !== undefined) {
            val = val * tg.multipliers[seg.id];
          }
        });
        return { ...seg, value: Math.round(val * 10) / 10 };
      });
      const total = Math.round(computedSegs.reduce((s, x) => s + x.value, 0) * 10) / 10;
      const limit = step.limit || 24;
      const scaleMax = step.scaleMax || 44;
      const isSafe = total <= limit;
      stepSolved = isSafe;
      const limitPct = Math.min(92, Math.max(15, Math.round((limit / scaleMax) * 100)));

      const barsHtml = computedSegs.map(seg => {
        const w = Math.max(0, Math.min(100, (seg.value / scaleMax) * 100));
        return `<div class="lab-stack-seg" style="width:${w.toFixed(1)}%;background:${seg.color};">${w >= 11 ? `${seg.value}` : ''}</div>`;
      }).join('');

      const legendHtml = computedSegs.map(seg => `
        <span class="lab-legend-item">
          <span class="lab-legend-dot" style="background:${seg.color};"></span>
          <span>${escHtml(seg.label)}: <strong>${seg.value} ${escHtml(step.unit || '')}</strong></span>
        </span>
      `).join('');

      const stepperHtml = step.stepper ? `
        <div class="lab-control-row">
          <div style="min-width:0;">
            <div style="font-size:14px;font-weight:700;">${escHtml(step.stepper.label)}</div>
            ${step.stepper.hint ? `<div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(step.stepper.hint)}</div>` : ''}
          </div>
          <div class="lab-stepper">
            <button class="lab-step-btn" data-lab-stepper="-1" ${st.stepValIdx <= 0 ? 'disabled' : ''}>−</button>
            <span class="lab-step-val">${curStepVal}</span>
            <button class="lab-step-btn" data-lab-stepper="1" ${st.stepValIdx >= step.stepper.values.length - 1 ? 'disabled' : ''}>+</button>
          </div>
        </div>
      ` : '';

      const togglesHtml = (step.toggles || []).map(tg => {
        const isOn = !!st.toggles[tg.id];
        const cls = isOn ? (tg.trap ? 'trap-on' : 'on') : '';
        return `
          <button class="lab-toggle ${cls}" data-lab-toggle="${escHtml(tg.id)}">
            <div style="min-width:0;">
              <div style="font-size:14px;font-weight:700;">${escHtml(tg.label)}</div>
              ${tg.sub ? `<div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(tg.sub)}</div>` : ''}
            </div>
            <span class="lab-switch-pill" aria-hidden="true"></span>
          </button>
        `;
      }).join('');

      stageHtml = `
        <div class="lab-meter-head">
          <div>
            <span class="lab-meter-total" style="color:${isSafe ? 'var(--success)' : 'var(--danger)'};">${total} ${escHtml(step.unit || '')}</span>
            <span style="font-size:13.5px;color:var(--muted);font-weight:700;"> / ${limit} ${escHtml(step.unit || '')}</span>
          </div>
          <span class="lab-status-pill ${isSafe ? 'ok' : 'bad'}">${escHtml(isSafe ? (step.solvedBadge || '✓ Fits!') : (step.goalBadge || `Goal: ≤ ${limit} ${step.unit || ''}`))}</span>
        </div>
        <div class="lab-stack-wrap">
          <div class="lab-limit-line ${isSafe ? 'safe' : ''}" style="left:${limitPct}%;">
            <span class="lab-limit-tag">${escHtml(step.limitLabel || `${limit} ${step.unit || ''}`)}</span>
          </div>
          <div class="lab-stack-track ${isSafe ? 'safe' : 'crash'}">${barsHtml}</div>
        </div>
        <div class="lab-legend">${legendHtml}</div>
        ${stepperHtml}
        <div class="lab-toggle-list">${togglesHtml}</div>
      `;

      if (st.lastMsg && st.lastTone === 'warn') {
        feedbackHtml = `<div class="lab-feedback warn">${fmtText(st.lastMsg)}</div>`;
      } else if (isSafe) {
        feedbackHtml = `<div class="lab-feedback ok">${fmtText(step.solvedNote || 'Fits safely under the limit!')}</div>`;
      } else if (st.lastMsg) {
        feedbackHtml = `<div class="lab-feedback">${fmtText(st.lastMsg)}</div>`;
      } else if (step.idleNote) {
        feedbackHtml = `<div class="lab-feedback bad">${fmtText(step.idleNote)}</div>`;
      }
    } else if (step.type === 'shardLab') {
      const st = getLabStepState(p.id, ui.pStep, { modeIdx: 0, phaseIdx: 0 });
      const modes = step.modes || [];
      const cur = modes[st.modeIdx] || modes[0];
      const phases = cur.animPhases || null;
      const activePhase = phases ? (phases[st.phaseIdx] || phases[0]) : null;
      const limit = cur.limit || 80;
      const usedPerNode = activePhase && typeof activePhase.used === 'number' ? activePhase.used : cur.used;
      const tempAdd = activePhase ? (activePhase.temp || 0) : 0;
      const hasPerNode = !!(activePhase && Array.isArray(activePhase.nodeVals));
      const isSafe = (activePhase && typeof activePhase.safe === 'boolean')
        ? activePhase.safe
        : (typeof cur.safe === 'boolean' ? cur.safe : ((usedPerNode + tempAdd) <= limit));
      stepSolved = isSafe;

      const modeBtns = modes.map((m, i) => `
        <button class="lab-mode-btn ${i === st.modeIdx ? 'active' : ''}" data-lab-mode="${i}">${escHtml(m.label)}</button>
      `).join('');

      const nodesHtml = (cur.nodes || []).map((nodeName, nIdx) => {
        const nv = hasPerNode ? (activePhase.nodeVals[nIdx] || {}) : null;
        const u = nv && typeof nv.used === 'number' ? nv.used : usedPerNode;
        const t = nv && typeof nv.temp === 'number' ? nv.temp : tempAdd;
        const lim = nv && typeof nv.limit === 'number' ? nv.limit : limit;
        const nodeTone = nv && nv.tone ? nv.tone : (((u + t) <= lim) ? 'ok' : 'bad');
        const basePct = Math.min(100, Math.round((u / Math.max(lim, u + t, 1)) * 100));
        const tempPct = t > 0 ? Math.min(100 - basePct, Math.round((t / Math.max(lim, u + t, 1)) * 100)) : 0;
        const barColor = nodeTone === 'warn' ? 'var(--warn)' : (nodeTone === 'ok' ? 'var(--success)' : 'var(--danger)');
        const cardCls = nodeTone === 'warn' ? 'warn' : (nodeTone === 'ok' ? 'safe' : 'crash');
        const isPulsing = nv && nv.pulse !== undefined ? !!nv.pulse : !!(activePhase && activePhase.pulse);
        const valText = (nv && nv.valText) ? nv.valText : `${u + t}/${lim} ${step.unit || ''}`;
        const subText = (nv && nv.sub !== undefined)
          ? nv.sub
          : `${cur.nodeSub || ''}${cur.nodes.length > 1 && cur.shardTag ? ` • ${cur.shardTag} ${nIdx + 1}/${cur.nodes.length}` : ''}`;
        return `
          <div class="lab-chip-card ${cardCls} ${isPulsing ? 'pulse' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-size:13px;font-weight:800;">${escHtml(nodeName)}</span>
              <span style="font-size:12px;font-weight:800;color:${barColor};font-variant-numeric:tabular-nums;">${escHtml(valText)}</span>
            </div>
            <div class="lab-mini-track">
              <div class="lab-mini-fill" style="width:${basePct}%;background:${barColor};"></div>
              ${tempPct > 0 ? `<div class="lab-mini-fill" style="width:${tempPct}%;background:var(--primary);"></div>` : ''}
            </div>
            <div style="font-size:11.5px;color:var(--muted);">${escHtml(subText)}</div>
          </div>
        `;
      }).join('');

      const animBtnHtml = phases ? `
        <button class="sec-btn" id="lab-shard-step-btn" style="width:100%;padding:11px 14px;font-size:13.5px;border:1px solid var(--primary);color:var(--primary);">
          ${escHtml(activePhase.btnLabel || '▶ Step Next Phase')}
        </button>
      ` : '';

      stageHtml = `
        <div class="lab-mode-seg">${modeBtns}</div>
        <div class="lab-chip-grid ${(cur.nodes || []).length === 1 ? 'single' : ''}">
          ${nodesHtml}
        </div>
        ${animBtnHtml}
      `;
      const noteText = (activePhase && activePhase.note) ? activePhase.note : cur.note;
      const fbTone = (activePhase && activePhase.tone) ? activePhase.tone : (cur.tone || (isSafe ? 'ok' : 'bad'));
      if (noteText) {
        feedbackHtml = `<div class="lab-feedback ${fbTone}">${fmtText(noteText)}</div>`;
      }
    } else if (step.type === 'gaugeLab') {
      const st = getLabStepState(p.id, ui.pStep, { toggles: {}, lastMsg: '', lastTone: '' });
      const vals = {};
      (step.gauges || []).forEach(g => { vals[g.id] = g.base; });
      let costVal = step.baseCost || 1;
      let trapOn = false;
      (step.toggles || []).forEach(tg => {
        if (!st.toggles[tg.id]) return;
        if (tg.trap) trapOn = true;
        if (tg.deltas) {
          Object.keys(tg.deltas).forEach(gid => {
            if (vals[gid] !== undefined) vals[gid] += tg.deltas[gid];
          });
        }
        if (tg.costMult) costVal = Math.round(costVal * tg.costMult * 10) / 10;
      });
      // Apply multiplicative trap factor last so trap visibly worsens primary utilization
      (step.toggles || []).forEach(tg => {
        if (st.toggles[tg.id] && tg.multipliers) {
          Object.keys(tg.multipliers).forEach(gid => {
            if (vals[gid] !== undefined) vals[gid] = Math.round(vals[gid] * tg.multipliers[gid]);
          });
        }
      });
      Object.keys(vals).forEach(gid => {
        vals[gid] = Math.max(2, Math.min(100, Math.round(vals[gid])));
      });

      const targetVal = vals[step.targetGaugeId] || 0;
      const isSolved = targetVal >= (step.targetMin || 90) && !trapOn;
      stepSolved = isSolved;

      const gaugesHtml = (step.gauges || []).map(g => {
        const v = vals[g.id];
        let color = 'var(--primary)';
        if (g.goodHigh) {
          color = v >= 85 ? 'var(--success)' : (v >= 55 ? 'var(--warn)' : 'var(--danger)');
        } else {
          color = v >= 88 ? 'var(--danger)' : (v >= 65 ? 'var(--warn)' : 'var(--success)');
        }
        return `
          <div class="lab-gauge-row">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:13.5px;font-weight:700;">
              <span>${escHtml(g.label)}</span>
              <span style="color:${color};font-variant-numeric:tabular-nums;">${v}%</span>
            </div>
            <div class="lab-gauge-track">
              <div class="lab-gauge-fill" style="width:${v}%;background:${color};"></div>
            </div>
          </div>
        `;
      }).join('');

      const togglesHtml = (step.toggles || []).map(tg => {
        const isOn = !!st.toggles[tg.id];
        const cls = isOn ? (tg.trap ? 'trap-on' : 'on') : '';
        return `
          <button class="lab-toggle ${cls}" data-lab-toggle="${escHtml(tg.id)}">
            <div style="min-width:0;">
              <div style="font-size:14px;font-weight:700;">${escHtml(tg.label)}</div>
              ${tg.sub ? `<div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(tg.sub)}</div>` : ''}
            </div>
            <span class="lab-switch-pill" aria-hidden="true"></span>
          </button>
        `;
      }).join('');

      stageHtml = `
        <div class="lab-meter-head">
          <span class="lab-status-pill ${isSolved ? 'ok' : (trapOn ? 'warn' : 'bad')}">${escHtml(isSolved ? (step.solvedBadge || '✓ Unclogged!') : (trapOn ? (step.trapBadge || '⚠ Bottleneck Worse!') : (step.goalBadge || 'Bottlenecked')))}</span>
          <span style="font-size:13.5px;font-weight:800;color:${costVal > (step.baseCost || 1) ? 'var(--warn)' : (costVal < (step.baseCost || 1) ? 'var(--success)' : 'var(--muted)')};">Cost: ${escHtml(step.costPrefix || '$')}${costVal}${escHtml(step.costSuffix || '/hr')}</span>
        </div>
        <div class="lab-gauge-group">${gaugesHtml}</div>
        <div class="lab-toggle-list">${togglesHtml}</div>
      `;

      if (trapOn && st.lastMsg) {
        feedbackHtml = `<div class="lab-feedback warn">${fmtText(st.lastMsg)}</div>`;
      } else if (isSolved) {
        feedbackHtml = `<div class="lab-feedback ok">${fmtText(step.solvedNote || 'Target reached cleanly!')}</div>`;
      } else if (st.lastMsg) {
        feedbackHtml = `<div class="lab-feedback">${fmtText(st.lastMsg)}</div>`;
      } else if (step.idleNote) {
        feedbackHtml = `<div class="lab-feedback bad">${fmtText(step.idleNote)}</div>`;
      }
    } else if (step.type === 'tapCheck') {
      const rounds = step.rounds || [];
      const st = getLabStepState(p.id, ui.pStep, { roundIdx: 0, picks: {} });
      if (st.roundIdx >= rounds.length) st.roundIdx = 0;
      const rd = rounds[st.roundIdx];
      const picked = st.picks[st.roundIdx];
      const allAnswered = rounds.every((_, idx) => st.picks[idx] !== undefined);
      stepSolved = allAnswered;

      const rdDots = rounds.map((_, idx) => {
        const pk = st.picks[idx];
        let cls = 'cdot';
        if (pk !== undefined) cls += (pk === rounds[idx].ans ? ' done' : ' wrong');
        if (idx === st.roundIdx) cls += ' current';
        return `<div class="${cls}" data-lab-check-round="${idx}"></div>`;
      }).join('');

      const cellsHtml = (rd.readouts || []).map(r => `
        <div class="lab-readout-cell">
          <span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;">${escHtml(r.label)}</span>
          <span style="font-size:15px;font-weight:800;color:${r.tone === 'bad' ? 'var(--danger)' : (r.tone === 'ok' ? 'var(--success)' : (r.tone === 'warn' ? 'var(--warn)' : 'var(--text)'))};">${escHtml(r.value)}</span>
        </div>
      `).join('');

      const optsHtml = (rd.opts || []).map((opt, oi) => {
        let cls = 'lab-check-opt';
        let prefix = '';
        if (picked !== undefined) {
          if (oi === rd.ans) { cls += ' correct'; prefix = '✓ '; }
          else if (oi === picked) { cls += ' wrong'; prefix = '✕ '; }
          else cls += ' dim';
        }
        return `<button class="${cls}" data-lab-check-opt="${oi}">${prefix}${escHtml(opt)}</button>`;
      }).join('');

      const nextRoundBtn = (picked !== undefined && st.roundIdx < rounds.length - 1)
        ? `<button class="sec-btn" id="lab-check-next-round" style="width:100%;padding:11px;font-size:14px;border:1px solid var(--primary);color:var(--primary);">Next Check (${st.roundIdx + 2}/${rounds.length}) →</button>`
        : '';

      stageHtml = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span style="font-size:12px;font-weight:800;color:var(--muted);">CHECK ${st.roundIdx + 1} OF ${rounds.length}</span>
          <div style="width:96px;display:flex;gap:5px;">${rdDots}</div>
        </div>
        <div class="lab-readout-grid">${cellsHtml}</div>
        <div style="font-size:14.5px;font-weight:700;line-height:1.4;">${fmtText(rd.prompt)}</div>
        <div style="display:flex;flex-direction:column;gap:8px;">${optsHtml}</div>
        ${nextRoundBtn}
      `;

      if (picked !== undefined) {
        const right = picked === rd.ans;
        feedbackHtml = `<div class="lab-feedback ${right ? 'ok' : 'bad'}">${right ? '✓ ' : ''}${fmtText(rd.exp)}</div>`;
      }
    } else if (step.type === 'routerLab') {
      const scenarios = step.scenarios || [];
      const st = getLabStepState(p.id, ui.pStep, { modeIdx: 0 });
      const cur = scenarios[st.modeIdx] || scenarios[0];
      const tiles = step.tiles || [];

      const pillsHtml = scenarios.map((sc, i) => `
        <button class="lab-constraint-pill ${i === st.modeIdx ? 'active' : ''}" data-lab-mode="${i}">${escHtml(sc.label)}</button>
      `).join('');

      const tilesHtml = tiles.map(t => {
        const isWin = cur && cur.winnerId === t.id;
        const isRun = cur && cur.runnerId === t.id;
        const cls = isWin ? 'winner' : (isRun ? 'runner' : '');
        const badge = isWin
          ? `<span class="lab-router-badge" style="color:var(--success);">✓ Best Fit</span>`
          : (isRun
              ? `<span class="lab-router-badge" style="color:var(--warn);">${escHtml(cur.runnerTag || 'Works, Runner-Up')}</span>`
              : `<span class="lab-router-badge" style="color:var(--muted);">${escHtml(t.tag || '')}</span>`);
        return `
          <div class="lab-router-tile ${cls}">
            ${badge}
            <div style="font-size:14px;font-weight:800;line-height:1.25;">${escHtml(t.name)}</div>
            <div style="font-size:11.5px;color:var(--muted);line-height:1.32;">${escHtml(t.sub || '')}</div>
          </div>
        `;
      }).join('');

      const metricsHtml = (cur && Array.isArray(cur.metrics) && cur.metrics.length)
        ? `<div class="lab-mini-metrics">
            ${cur.metrics.map(m => {
              const color = m.tone === 'ok' ? 'var(--success)' : (m.tone === 'bad' ? 'var(--danger)' : (m.tone === 'warn' ? 'var(--warn)' : 'var(--primary)'));
              return `
                <div class="lab-mini-metric">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;font-size:11px;font-weight:700;color:var(--muted);">
                    <span>${escHtml(m.label)}</span>
                    <span style="color:${color};font-weight:800;">${escHtml(m.text || '')}</span>
                  </div>
                  <div class="lab-mini-track">
                    <div class="lab-mini-fill" style="width:${Math.max(6, Math.min(100, m.pct || 0))}%;background:${color};"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>`
        : '';

      stageHtml = `
        <div style="display:flex;flex-direction:column;gap:7px;">
          <div style="font-size:11.5px;font-weight:800;color:var(--muted);letter-spacing:0.05em;text-transform:uppercase;">${escHtml(step.promptLabel || 'TAP A CONSTRAINT')}</div>
          <div class="lab-pill-grid">${pillsHtml}</div>
        </div>
        <div class="lab-router-grid ${tiles.length === 3 ? 'cols-3' : ''}">${tilesHtml}</div>
        ${metricsHtml}
      `;
      if (cur && cur.note) {
        feedbackHtml = `<div class="lab-feedback ok">${fmtText(cur.note)}</div>`;
      }
    } else if (step.type === 'curveLab') {
      const defIdx = typeof step.defaultIdx === 'number' ? step.defaultIdx : 0;
      const st = getLabStepState(p.id, ui.pStep, { stepIdx: defIdx, fixed: false });
      const labels = step.xLabels || [];
      const maxI = Math.max(0, labels.length - 1);
      if (st.stepIdx > maxI) st.stepIdx = maxI;

      const serA = st.fixed && step.fixedA ? step.fixedA : (step.seriesA || []);
      const serB = st.fixed && step.fixedB ? step.fixedB : (step.seriesB || []);
      const maxY = step.maxY || 1.0;
      const padL = 26, padR = 12, padT = 14, padB = 22, w = 300, h = 136;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const toX = idx => padL + (maxI > 0 ? (idx / maxI) * plotW : 0);
      const toY = val => padT + plotH - (Math.max(0, Math.min(maxY, val)) / maxY) * plotH;

      const ptsA = serA.slice(0, st.stepIdx + 1).map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
      const ptsB = serB.slice(0, st.stepIdx + 1).map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
      const oldGhostB = (st.fixed && step.seriesB)
        ? step.seriesB.slice(0, st.stepIdx + 1).map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ')
        : '';

      const curA = serA[st.stepIdx] ?? 0;
      const curB = serB[st.stepIdx] ?? 0;
      const bestIdx = typeof step.bestIdx === 'number' ? step.bestIdx : 2;
      const bestX = toX(bestIdx);
      const isDiverged = !st.fixed && st.stepIdx > bestIdx;
      const isSweetSpot = st.fixed || st.stepIdx === bestIdx;
      stepSolved = st.fixed || st.stepIdx >= bestIdx;

      const statusText = st.fixed
        ? (step.fixedBadge || '✓ Stabilized')
        : (isDiverged ? (step.badBadge || '⚠ Diverging!') : (isSweetSpot ? (step.sweetBadge || '✓ Target Zone') : (step.earlyBadge || 'Stepping...')));
      const statusTone = st.fixed || isSweetSpot ? 'ok' : (isDiverged ? 'bad' : 'warn');

      stageHtml = `
        <div class="lab-meter-head">
          <span style="font-size:15px;font-weight:800;">${escHtml(step.xUnit || 'Step')} ${escHtml(String(labels[st.stepIdx] ?? st.stepIdx + 1))} / ${escHtml(String(labels[maxI] ?? maxI + 1))}</span>
          <span class="lab-status-pill ${statusTone}">${escHtml(statusText)}</span>
        </div>

        <svg viewBox="0 0 ${w} ${h}" class="lab-curve-svg" aria-hidden="true">
          <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1.2"/>
          <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1.2"/>
          <line x1="${bestX.toFixed(1)}" y1="${padT}" x2="${bestX.toFixed(1)}" y2="${padT + plotH}" stroke="var(--success)" stroke-width="1.4" stroke-dasharray="3 3" opacity="0.7"/>
          <text x="${bestX.toFixed(1)}" y="${padT - 3}" text-anchor="middle" fill="var(--success)" font-size="9.5" font-weight="800">${escHtml(step.bestLabel || 'Best')}</text>
          ${oldGhostB ? `<polyline points="${oldGhostB}" fill="none" stroke="#f28b82" stroke-width="1.6" stroke-dasharray="3 3" opacity="0.45"/>` : ''}
          <polyline points="${ptsA}" fill="none" stroke="#5fd68a" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
          <polyline points="${ptsB}" fill="none" stroke="${isDiverged ? '#f28b82' : '#fbbf24'}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="${toX(st.stepIdx).toFixed(1)}" cy="${toY(curA).toFixed(1)}" r="4.5" fill="#5fd68a"/>
          <circle cx="${toX(st.stepIdx).toFixed(1)}" cy="${toY(curB).toFixed(1)}" r="4.5" fill="${isDiverged ? '#f28b82' : '#fbbf24'}"/>
          <text x="${padL}" y="${h - 4}" fill="var(--muted)" font-size="10" font-weight="700">${escHtml(String(labels[0] ?? 1))}</text>
          <text x="${w - padR}" y="${h - 4}" text-anchor="end" fill="var(--muted)" font-size="10" font-weight="700">${escHtml(String(labels[maxI] ?? maxI + 1))}</text>
        </svg>

        <div class="lab-curve-stats">
          <div class="lab-readout-cell">
            <span style="font-size:10.5px;font-weight:700;color:var(--muted);">${escHtml(step.labelA || 'Series A')}</span>
            <span style="font-size:15px;font-weight:800;color:#5fd68a;">${curA.toFixed(2)}</span>
          </div>
          <div class="lab-readout-cell">
            <span style="font-size:10.5px;font-weight:700;color:var(--muted);">${escHtml(step.labelB || 'Series B')}</span>
            <span style="font-size:15px;font-weight:800;color:${isDiverged ? 'var(--danger)' : '#fbbf24'};">${curB.toFixed(2)}</span>
          </div>
          <div class="lab-readout-cell">
            <span style="font-size:10.5px;font-weight:700;color:var(--muted);">Gap</span>
            <span style="font-size:15px;font-weight:800;color:${isDiverged ? 'var(--danger)' : 'var(--text)'};">+${Math.max(0, curB - curA).toFixed(2)}</span>
          </div>
        </div>

        <div class="lab-control-row">
          <div style="min-width:0;">
            <div style="font-size:14px;font-weight:700;">${escHtml(step.stepperLabel || 'Step Forward')}</div>
            <div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(step.stepperHint || '')}</div>
          </div>
          <div class="lab-stepper">
            <button class="lab-step-btn" data-lab-curve-step="-1" ${st.stepIdx <= 0 ? 'disabled' : ''}>−</button>
            <span class="lab-step-val">${escHtml(String(labels[st.stepIdx] ?? st.stepIdx + 1))}</span>
            <button class="lab-step-btn" data-lab-curve-step="1" ${st.stepIdx >= maxI ? 'disabled' : ''}>+</button>
          </div>
        </div>

        ${step.fixLabel ? `
          <button class="lab-toggle ${st.fixed ? 'on' : ''}" id="lab-curve-fix-btn">
            <div style="min-width:0;">
              <div style="font-size:14px;font-weight:700;">${escHtml(step.fixLabel)}</div>
              ${step.fixSub ? `<div style="font-size:12px;color:var(--muted);margin-top:2px;">${escHtml(step.fixSub)}</div>` : ''}
            </div>
            <span class="lab-switch-pill" aria-hidden="true"></span>
          </button>
        ` : ''}
      `;

      const noteTxt = st.fixed
        ? (step.fixedNote || '')
        : (isDiverged ? (step.divergeNote || '') : (isSweetSpot ? (step.sweetNote || '') : (step.earlyNote || '')));
      if (noteTxt) {
        feedbackHtml = `<div class="lab-feedback ${statusTone}">${fmtText(noteTxt)}</div>`;
      }
    } else if (step.type === 'summary') {
      const rulesHtml = (step.rules || []).map((rule, idx) => `
        <div class="lab-summary-rule">
          <span style="font-size:14px;font-weight:800;color:var(--success);flex-shrink:0;">${idx + 1}.</span>
          <span>${fmtText(rule)}</span>
        </div>
      `).join('');
      stageHtml = `
        <div style="display:flex;flex-direction:column;gap:9px;">
          ${rulesHtml}
        </div>
        <button class="sec-btn" id="lab-replay-btn" style="width:100%;padding:11px;font-size:14px;">↻ Replay Lab from Step 1</button>
      `;
    }

    let termsHtml = '';
    if (Array.isArray(step.terms) && step.terms.length) {
      const tSt = getLabStepState(p.id, `${ui.pStep}:terms`, { openIdx: -1 });
      const openItem = (tSt.openIdx >= 0 && tSt.openIdx < step.terms.length) ? step.terms[tSt.openIdx] : null;
      const chips = step.terms.map((item, idx) => `
        <button class="lab-term-chip ${idx === tSt.openIdx ? 'open' : ''}" data-lab-term-idx="${idx}">
          <span>💡</span><span>${escHtml(item.term)}</span>
        </button>
      `).join('');
      termsHtml = `
        <div class="lab-terms-wrap">
          <div class="lab-terms-label">TAP ANY TERM FOR PLAIN ENGLISH</div>
          <div class="lab-term-row">${chips}</div>
          ${openItem ? `
            <div class="lab-term-card">
              <div style="font-size:13px;font-weight:800;color:var(--primary);margin-bottom:3px;">${escHtml(openItem.term)}</div>
              <div style="font-size:13px;line-height:1.48;color:var(--text);">${fmtText(openItem.plain)}</div>
            </div>
          ` : ''}
        </div>
      `;
    }

    const isLastStep = ui.pStep >= steps.length - 1;
    const ctaText = isLastStep
      ? (isDone ? (hasNextActiveLab ? '✓ Mastered • Next Lab →' : '✓ Lab Mastered') : '✓ Mark Lab Mastered')
      : (step.cta || 'Continue →');
    const ctaCls = (isLastStep || stepSolved) ? 'success-btn' : 'primary-btn';
    const ctaId = isLastStep ? 'p-got-it' : 'p-next-step';

    return `
      <div class="selector-bar">
        <button class="dropdown-btn" id="open-principle-picker">
          <span class="dropdown-btn-label">${escHtml(selectorTitle)}</span>
          <span class="dropdown-caret">▾</span>
        </button>
        <span style="font-size:12.5px;font-weight:700;color:var(--muted);white-space:nowrap;">${ui.pStep + 1}/${steps.length}</span>
      </div>

      <div class="card-dots">${stepDotsHtml}</div>

      <div class="lab-scroll" id="principle-card-box">
        <div style="display:flex;flex-direction:column;gap:5px;padding:2px 2px 0;">
          <div class="lab-kicker">${escHtml(step.kicker || `STEP ${ui.pStep + 1} OF ${steps.length}`)}</div>
          <div class="lab-title">${escHtml(step.title || '')}</div>
          ${step.sub ? `<div class="lab-sub">${fmtText(step.sub)}</div>` : ''}
        </div>

        <div class="lab-stage">
          ${stageHtml}
        </div>

        ${feedbackHtml}
        ${termsHtml}
      </div>

      <div class="lab-bottom-bar">
        <button class="sec-btn" id="p-prev" aria-label="Previous step" ${ui.pStep === 0 ? 'disabled' : ''}>←</button>
        <button class="${ctaCls}" id="${ctaId}">${escHtml(ctaText)}</button>
      </div>
    `;
  }

  function computeCutoffSim(t) {
    const metricA = Math.round(Math.max(24, Math.min(98, 108 - t * 92)));
    const metricB = Math.round(Math.max(12, Math.min(94, 8 + t * 96)));
    const countA = Math.round((100 - metricA) * 0.4);
    const countB = Math.round((100 - metricB) * 1.4);
    const cutX = Math.round(16 + ((t - 0.15) / 0.70) * 248);
    return { metricA, metricB, countA, countB, cutX };
  }

  function renderPrinciplesTab() {
    const list = DATA.principles || [];
    if (!list.length) return '';
    if (ui.pIdx >= list.length) ui.pIdx = 0;

    const p = list[ui.pIdx];
    if (p && p.lab) {
      return renderInteractiveLab(p, list);
    }

    const hasVisual = !!(p.visual && (p.visual.html || p.visual.svg));
    const maxStep = principleMaxStep(p);
    if (ui.pStep < 0 || ui.pStep > maxStep) ui.pStep = 0;

    const isDone = !!progress.donePrinciples[p.id];
    const doneTotal = list.filter(item => !!progress.donePrinciples[item.id]).length;
    const allDone = doneTotal === list.length;
    const isStepView = ui.pView !== 'full';

    const dIdx = getAllDecks().findIndex(d => d.id === p.deckId);

    const pDotsHtml = list.map((item, idx) => {
      let dCls = 'cdot';
      if (progress.donePrinciples[item.id]) dCls += ' done';
      if (idx === ui.pIdx) dCls += ' current';
      return `<div class="${dCls}" data-pdot="${idx}"></div>`;
    }).join('');

    let simHtml = '';
    if (p.interactive && p.interactive.type === 'threshold') {
      const cfg = p.interactive;
      const t = typeof ui.pThreshold === 'number' ? ui.pThreshold : 0.50;
      const sim = computeCutoffSim(t);
      simHtml = `
        <div class="principle-sim-box">
          <div class="principle-sim-head">
            <span class="principle-sim-title">${fmtText(cfg.title)}</span>
            <span id="p-thresh-val" class="principle-sim-val">${t.toFixed(2)}</span>
          </div>
          <svg viewBox="0 0 280 54" class="principle-svg" aria-hidden="true">
            <path d="M12 48 Q68 4 146 48" fill="rgba(148,163,184,0.22)" stroke="var(--muted)" stroke-width="1.8"/>
            <path d="M128 48 Q204 4 268 48" fill="rgba(16,185,129,0.24)" stroke="var(--success)" stroke-width="1.8"/>
            <line id="p-thresh-cut" x1="${sim.cutX}" y1="4" x2="${sim.cutX}" y2="52" stroke="var(--warn)" stroke-width="2.8" stroke-dasharray="4 2"/>
          </svg>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:-6px;">
            <span class="viz-sub" style="font-weight:700;">${fmtText(cfg.leftLabel)}</span>
            <span class="viz-sub viz-c-ok" style="font-weight:700;">${fmtText(cfg.rightLabel)}</span>
          </div>
          <input id="p-thresh-slider" class="principle-sim-slider" type="range" min="0.15" max="0.85" step="0.05" value="${t}" aria-label="Adjust threshold cutoff" />
          <div class="principle-sim-grid">
            <div class="principle-sim-metric">
              <span style="color:var(--muted);">${fmtText(cfg.labelA)}</span>
              <strong id="p-sim-a" style="color:var(--success);">${sim.metricA}% (${sim.countA} ${fmtText(cfg.unitA)})</strong>
            </div>
            <div class="principle-sim-metric">
              <span style="color:var(--muted);">${fmtText(cfg.labelB)}</span>
              <strong id="p-sim-b" style="color:var(--primary);">${sim.metricB}% (${sim.countB} ${fmtText(cfg.unitB)})</strong>
            </div>
          </div>
          <div class="principle-sim-rule">${fmtText(cfg.rule)}</div>
        </div>
      `;
    }

    const visualHtml = hasVisual
      ? `
        <div class="principle-visual-box">
          <div class="principle-sec-label" style="color:var(--primary);margin-bottom:0;">🗺 ${fmtText(p.visual.title || 'MENTAL MODEL')}</div>
          ${p.visual.html || p.visual.svg}
          ${simHtml}
          ${p.visual.note ? `<div class="principle-visual-note">${fmtText(p.visual.note)}</div>` : ''}
        </div>
      `
      : '';

    const groundTruthText = fmtText(p.groundTruth || p.intuition || '');
    const groundHtml = `
      <div class="principle-ground-box">
        <div class="principle-sec-label" style="color:var(--primary);">⚛️ FIRST PRINCIPLES (STRIP AWAY THE JARGON)</div>
        <div class="principle-body">${groundTruthText}</div>
      </div>
    `;

    const razorHtml = p.razor
      ? `
        <div class="principle-razor">
          <div class="principle-sec-label" style="color:var(--warn);">⚡ 5-SECOND MENTAL RAZOR</div>
          <div class="principle-razor-text">${fmtText(p.razor)}</div>
        </div>
      `
      : '';

    const pillarsInner = (p.pillars || []).map(pil => `
      <div class="principle-pillar">
        <div class="principle-pillar-title">${fmtText(pil.label)}</div>
        ${pil.viz ? pil.viz : ''}
        <div class="principle-pillar-desc">${fmtText(pil.desc)}</div>
      </div>
    `).join('');

    const buildUpHtml = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div class="principle-sec-label" style="color:var(--muted);margin-bottom:0;">🧱 BUILD IT UP FROM ZERO</div>
        ${pillarsInner}
      </div>
    `;

    const trapsInner = (p.traps || []).map(tr => `
      <div class="principle-trap-item">• ${fmtText(tr)}</div>
    `).join('');

    const trapsBoxHtml = `
      <div class="box-avoid" style="display:flex;flex-direction:column;gap:9px;">
        <div class="principle-sec-label" style="color:var(--danger);margin-bottom:0;">🪤 WHERE ANALOGY THINKING FAILS</div>
        ${trapsInner}
      </div>
    `;

    const stepLabels = hasVisual
      ? ['🗺 Visual', '1. Ground', '2. 5s Razor', '3. Build Up', '4. Traps']
      : ['1. Ground Truth', '2. 5s Razor', '3. Build Up', '4. Traps'];
    const stepPillsHtml = isStepView
      ? `<div class="p-step-bar">${stepLabels.map((lbl, idx) => `
          <button class="p-step-pill ${ui.pStep === idx ? 'active' : ''}" data-pstep="${idx}">${lbl}</button>
        `).join('')}</div>`
      : '';

    let contentBodyHtml = '';
    if (isStepView) {
      if (hasVisual) {
        if (ui.pStep === 0) contentBodyHtml = visualHtml;
        else if (ui.pStep === 1) contentBodyHtml = groundHtml;
        else if (ui.pStep === 2) contentBodyHtml = razorHtml || groundHtml;
        else if (ui.pStep === 3) contentBodyHtml = buildUpHtml;
        else contentBodyHtml = trapsBoxHtml;
      } else {
        if (ui.pStep === 0) contentBodyHtml = groundHtml;
        else if (ui.pStep === 1) contentBodyHtml = razorHtml || groundHtml;
        else if (ui.pStep === 2) contentBodyHtml = buildUpHtml;
        else contentBodyHtml = trapsBoxHtml;
      }
    } else {
      contentBodyHtml = `
        ${visualHtml}
        ${groundHtml}
        ${razorHtml}
        ${buildUpHtml}
        ${trapsBoxHtml}
      `;
    }

    const viewSwitchHtml = `
      <div class="p-view-toggle" role="group" aria-label="Principle reading view">
        <button class="p-view-btn ${isStepView ? 'active' : ''}" data-pview="step">📑 Steps</button>
        <button class="p-view-btn ${!isStepView ? 'active' : ''}" data-pview="full">📜 Full</button>
      </div>
    `;

    let bottomBarHtml = '';
    if (isStepView) {
      const prevDisabled = ui.pIdx === 0 && ui.pStep === 0;
      const centerStepBtn = ui.pStep < maxStep
        ? `<button class="primary-btn" id="p-next-step">Next Block (${ui.pStep + 2}/${maxStep + 1}) →</button>`
        : `<button class="success-btn" id="p-got-it">${isDone ? (ui.pIdx < list.length - 1 ? '✓ Done • Next →' : '✓ Understood') : '✓ Got It • Next'}</button>`;
      bottomBarHtml = `
        <div class="thumb-controls">
          <button class="sec-btn" id="p-prev" aria-label="Previous block" ${prevDisabled ? 'disabled' : ''}>←</button>
          ${centerStepBtn}
          <button class="sec-btn" id="p-next" aria-label="Next module" ${ui.pIdx === list.length - 1 ? 'disabled' : ''}>→</button>
        </div>
      `;
    } else {
      bottomBarHtml = `
        <div class="thumb-controls">
          <button class="sec-btn" id="p-prev" aria-label="Previous module" ${ui.pIdx === 0 ? 'disabled' : ''}>←</button>
          <button class="success-btn" id="p-got-it">${isDone ? (ui.pIdx < list.length - 1 ? '✓ Done • Next →' : '✓ Understood') : '✓ Got It • Next'}</button>
          <button class="sec-btn" id="p-next" aria-label="Next module" ${ui.pIdx === list.length - 1 ? 'disabled' : ''}>→</button>
        </div>
      `;
    }

    const activeLabIdx = findPrincipleTarget();
    const activeLabItem = list[activeLabIdx];
    const pRightHtml = p.archived && activeLabItem && !activeLabItem.archived
      ? `<button class="icon-btn" id="jump-active-principle-btn" style="padding:8px 10px;font-size:12.5px;border-color:var(--primary);color:var(--primary);">▶ ${escHtml(activeLabItem.shortLabel || 'Lab 1')}</button>`
      : `<span style="font-size:13px;font-weight:700;color:${allDone ? 'var(--success)' : 'var(--muted)'};white-space:nowrap;">✓ ${doneTotal}/${list.length}</span>`;

    return `
      <div class="selector-bar">
        <button class="dropdown-btn" id="open-principle-picker" style="${allDone ? 'border-color:rgba(16,185,129,0.6);' : ''}">
          <span class="dropdown-btn-label" style="${isDone ? 'color:var(--success);' : ''}">${p.archived ? '📦 ' : ''}${isDone ? '✓ ' : ''}${p.num} • ${p.title}</span>
          <span class="dropdown-caret">▾</span>
        </button>
        ${pRightHtml}
      </div>

      <div class="card-dots">${pDotsHtml}</div>

      <div class="flat-scroll-card" id="principle-card-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge" style="${isDone ? 'color:var(--success);' : ''}">${isDone ? '✓ ' : ''}Module ${p.num} • ${p.sec}</span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${viewSwitchHtml}
            ${dIdx >= 0 ? `<button class="icon-btn" data-jump-deck="${dIdx}" style="padding:5px 9px;font-size:12.5px;">🗂 Deck →</button>` : ''}
            <button class="icon-btn" data-jump-qsec="${p.sec}" style="padding:5px 9px;font-size:12.5px;">🎯 Practice →</button>
          </div>
        </div>

        <div>
          <div class="principle-title">${fmtText(p.title)}</div>
          <div class="principle-sub">${fmtText(p.subtitle)}</div>
          ${p.guideScope ? `<div class="principle-scope">${fmtText(p.guideScope)}</div>` : ''}
        </div>

        ${stepPillsHtml}
        ${contentBodyHtml}
      </div>

      ${bottomBarHtml}
    `;
  }

  function completeCurrentCardAndAdvance() {
    const cards = getActiveCards();
    const cur = cards[ui.cardIdx];
    if (!cur) return;
    if (!progress.doneCards[cur.id]) {
      progress.doneCards[cur.id] = true;
      recordStudyAction(1);
    } else {
      saveProgress(false);
    }

    if (ui.cardIdx < cards.length - 1) {
      ui.cardIdx++;
      ui.flipped = false;
      renderApp();
    } else {
      ui.flipped = false;
      renderApp();
    }
  }

  function bindEvents() {
    document.getElementById('util-menu-btn')?.addEventListener('click', () => {
      ui.showUtilMenu = !ui.showUtilMenu;
      ui.showTimeDrawer = false;
      ui.showSyncDrawer = false;
      ui.showQueueDrawer = false;
      ui.picker = null;
      renderApp();
    });

    document.getElementById('util-popover-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'util-popover-backdrop') {
        ui.showUtilMenu = false;
        renderApp();
      }
    });

    document.querySelectorAll('[data-set-font]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextScale = Number(btn.dataset.setFont);
        if (nextScale === 0 || nextScale === 1 || nextScale === 2) {
          ui.fontScale = nextScale;
          try { localStorage.setItem(LS_FONT, String(ui.fontScale)); } catch (_) {}
          applyFontScale(ui.fontScale);
          renderApp();
        }
      });
    });

    document.getElementById('util-sync-btn')?.addEventListener('click', () => {
      saveProgress(false);
      ui.showUtilMenu = false;
      ui.picker = null;
      ui.showTimeDrawer = false;
      ui.showQueueDrawer = false;
      ui.syncMsg = '';
      ui.showSyncDrawer = true;
      renderApp();
    });

    document.getElementById('util-theme-btn')?.addEventListener('click', () => {
      toggleTheme();
      renderApp();
    });

    document.getElementById('util-lock-btn')?.addEventListener('click', () => {
      ui.showUtilMenu = false;
      lockNow();
    });

    // Deep-Dive Queue Drawer bindings
    document.getElementById('queue-close-btn')?.addEventListener('click', () => {
      ui.showQueueDrawer = false;
      ui.queueStatus = '';
      ui.queueStatusKind = '';
      renderApp();
    });
    document.getElementById('queue-drawer-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'queue-drawer-backdrop') {
        ui.showQueueDrawer = false;
        ui.queueStatus = '';
        ui.queueStatusKind = '';
        renderApp();
      }
    });
    document.querySelectorAll('[data-queue-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.queueTab = btn.dataset.queueTab === 'queue' ? 'queue' : 'card';
        ui.queueStatus = '';
        ui.queueStatusKind = '';
        renderApp();
      });
    });
    document.querySelectorAll('[data-toggle-term]').forEach(btn => {
      btn.addEventListener('click', () => {
        const decks = getAllDecks();
        const curDeck = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx]) ? decks[ui.deckIdx] : null;
        const cards = getActiveCards();
        const curCard = cards[ui.cardIdx] || null;
        toggleQueuedTerm(btn.dataset.toggleTerm, curCard, curDeck);
        renderApp();
      });
    });
    document.getElementById('custom-term-input')?.addEventListener('input', e => {
      ui.queueCustomInput = e.target.value;
    });
    document.getElementById('custom-term-form')?.addEventListener('submit', e => {
      e.preventDefault();
      const inputEl = document.getElementById('custom-term-input');
      const val = (inputEl ? inputEl.value : ui.queueCustomInput || '').trim();
      if (!val) return;
      const decks = getAllDecks();
      const curDeck = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx]) ? decks[ui.deckIdx] : null;
      const cards = getActiveCards();
      const curCard = cards[ui.cardIdx] || null;
      const added = addQueuedTerm(val, curCard, curDeck);
      ui.queueCustomInput = '';
      ui.queueStatus = added ? `✓ Added "${val}" to queue.` : `"${val}" is already in your queue.`;
      ui.queueStatusKind = added ? 'ok' : '';
      renderApp();
    });
    document.getElementById('switch-to-queue-tab-btn')?.addEventListener('click', () => {
      ui.queueTab = 'queue';
      ui.queueStatus = '';
      ui.queueStatusKind = '';
      renderApp();
    });
    document.querySelectorAll('[data-remove-term]').forEach(btn => {
      btn.addEventListener('click', () => {
        removeQueuedTerm(btn.dataset.removeTerm);
        renderApp();
      });
    });
    document.getElementById('clear-queue-btn')?.addEventListener('click', () => {
      clearTermQueue();
      ui.queueStatus = '';
      ui.queueStatusKind = '';
      renderApp();
    });
    document.getElementById('copy-queue-chat-btn')?.addEventListener('click', async () => {
      const anchorDeck = resolveQueueAnchorDeck();
      const text = buildChatCopyText(anchorDeck);
      try {
        await navigator.clipboard.writeText(text);
        ui.queueStatus = '✓ Copied! Paste into chat to generate your next decks.';
        ui.queueStatusKind = 'ok';
      } catch (_) {
        window.prompt('Copy this prompt and paste it in chat:', text);
      }
      renderApp();
    });

    const openDrawer = () => {
      saveProgress(false);
      ui.picker = null;
      ui.showSyncDrawer = false;
      ui.showQueueDrawer = false;
      ui.showUtilMenu = false;
      ui.drawerTab = 'log';
      ui.showTimeDrawer = true;
      renderApp();
    };
    document.getElementById('streak-open-btn')?.addEventListener('click', openDrawer);

    document.getElementById('drawer-close-btn')?.addEventListener('click', () => {
      ui.showTimeDrawer = false;
      renderApp();
    });

    document.getElementById('time-drawer-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'time-drawer-backdrop') {
        ui.showTimeDrawer = false;
        renderApp();
      }
    });

    document.querySelectorAll('[data-drawer-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.drawerTab = btn.dataset.drawerTab === 'log' ? 'log' : 'radar';
        renderApp();
      });
    });

    document.getElementById('diag-drill-weakest-btn')?.addEventListener('click', () => {
      ui.showTimeDrawer = false;
      ui.tab = 'quiz';
      ui.quizFilter = 'WEAKEST';
      ui.quizSessionTouched = {};
      buildWeakestQuizQueue();
      ui.secLeft = 120;
      startQuizTimerIfNeeded();
      renderApp();
    });

    document.getElementById('diag-smart-duel-btn')?.addEventListener('click', () => {
      ui.showTimeDrawer = false;
      ui.tab = 'duel';
      ui.duelSub = 'duel';
      ui.duelFilter = 'ROUND10';
      dealChillRound(false);
      renderApp();
    });

    document.querySelectorAll('[data-diag-sec]').forEach(btn => {
      btn.addEventListener('click', () => {
        const baseSec = btn.dataset.diagSec;
        const matchingSets = getQuizSets().filter(s => s === baseSec || s.startsWith(baseSec + ' •'));
        let chosenSet = matchingSets[0] || baseSec;
        for (let i = 0; i < matchingSets.length; i++) {
          const candidate = matchingSets[i];
          const hasOpen = DATA.questions.some(q => (q.set || q.sec) === candidate && (progress.answers[q.id] === undefined || !!progress.missedQs[q.id]));
          if (hasOpen) {
            chosenSet = candidate;
            break;
          }
        }
        ui.showTimeDrawer = false;
        ui.tab = 'quiz';
        ui.quizFilter = chosenSet;
        ui.quizSessionTouched = {};
        const qs = getActiveQuestions();
        const firstOpen = qs.findIndex(item => progress.answers[item.id] === undefined || !!progress.missedQs[item.id]);
        ui.qIdx = firstOpen !== -1 ? firstOpen : 0;
        ui.secLeft = 120;
        startQuizTimerIfNeeded();
        renderApp();
      });
    });

    // Cross-Device Sync Drawer handlers
    document.getElementById('sync-open-btn')?.addEventListener('click', () => {
      saveProgress(false);
      ui.picker = null;
      ui.showTimeDrawer = false;
      ui.syncMsg = '';
      ui.showSyncDrawer = true;
      renderApp();
    });

    document.getElementById('sync-close-btn')?.addEventListener('click', () => {
      ui.showSyncDrawer = false;
      ui.showPasteBox = false;
      renderApp();
    });

    document.getElementById('sync-drawer-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'sync-drawer-backdrop') {
        ui.showSyncDrawer = false;
        ui.showPasteBox = false;
        renderApp();
      }
    });

    document.getElementById('sync-now-btn')?.addEventListener('click', () => {
      ui.syncMsg = '';
      syncWithCloud({ silent: false });
    });

    document.getElementById('hard-refresh-btn')?.addEventListener('click', forceAppRefresh);

    document.getElementById('copy-manual-sync-btn')?.addEventListener('click', async () => {
      if (!SESSION_PASS) return;
      try {
        const encSnap = await encryptWithPasscode(progress, SESSION_PASS, 100000);
        const snapCode = 'SYNC1:' + toUrlCode(JSON.stringify(encSnap));
        await navigator.clipboard.writeText(snapCode);
        ui.syncMsg = '✓ Encrypted Sync Code copied! Tap "Paste Sync Code" on your other device.';
        renderApp();
      } catch (_) {
        ui.syncMsg = 'Could not copy Sync Code to clipboard.';
        renderApp();
      }
    });

    document.getElementById('toggle-paste-sync-btn')?.addEventListener('click', () => {
      ui.showPasteBox = !ui.showPasteBox;
      ui.syncMsg = '';
      renderApp();
    });

    document.getElementById('apply-manual-sync-btn')?.addEventListener('click', async () => {
      const inp = document.getElementById('manual-sync-input');
      const raw = (inp ? inp.value : '').trim();
      if (!raw || !SESSION_PASS) return;
      try {
        const clean = raw.startsWith('SYNC1:') ? raw.slice(6).trim() : raw;
        const encObj = JSON.parse(fromUrlCode(clean));
        const remoteProg = await decryptJsonWithPasscode(encObj, SESSION_PASS);
        progress = mergeProgress(progress, remoteProg);
        saveProgress(true);
        jumpToResumeTarget();
        ui.showPasteBox = false;
        ui.syncStatus = 'ok';
        ui.syncMsg = '✓ Progress merged across devices!';
        renderApp();
      } catch (_) {
        ui.syncStatus = 'err';
        ui.syncMsg = 'Invalid Sync Code — copy a fresh code from your other device.';
        renderApp();
      }
    });

    // Picker open / close / select handlers
    document.getElementById('open-deck-picker')?.addEventListener('click', () => {
      ui.picker = 'deck';
      renderApp();
    });
    document.getElementById('open-duel-picker')?.addEventListener('click', () => {
      ui.picker = 'duel';
      renderApp();
    });
    document.getElementById('open-quiz-picker')?.addEventListener('click', () => {
      ui.picker = 'quiz';
      renderApp();
    });
    document.getElementById('open-trig-picker')?.addEventListener('click', () => {
      ui.picker = 'trig';
      renderApp();
    });
    document.getElementById('open-principle-picker')?.addEventListener('click', () => {
      ui.picker = 'principle';
      renderApp();
    });

    document.getElementById('reshuffle-chill-btn')?.addEventListener('click', () => {
      ui.duelFilter = 'ROUND10';
      const all = (DATA && Array.isArray(DATA.duels)) ? DATA.duels : [];
      const hasRem = all.some(d => !progress.doneDuels[d.id] || !!progress.trickyDuels[d.id]);
      dealChillRound(!hasRem);
      ui.picker = null;
      renderApp();
    });

    document.getElementById('picker-close-btn')?.addEventListener('click', () => {
      ui.picker = null;
      renderApp();
    });
    document.getElementById('picker-backdrop')?.addEventListener('click', e => {
      if (e.target.id === 'picker-backdrop') {
        ui.picker = null;
        renderApp();
      }
    });

    document.getElementById('toggle-archived-decks')?.addEventListener('click', () => {
      ui.showArchivedDecks = !ui.showArchivedDecks;
      renderApp();
      if (ui.showArchivedDecks) {
        requestAnimationFrame(() => {
          document.getElementById('toggle-archived-decks')?.scrollIntoView({ block: 'start' });
        });
      }
    });

    document.querySelectorAll('[data-pick-deck]').forEach(btn => {
      btn.addEventListener('click', () => {
        const decks = getAllDecks();
        ui.deckIdx = btn.dataset.pickDeck === 'flagged' ? 'flagged' : Number(btn.dataset.pickDeck);
        if (typeof ui.deckIdx === 'number' && decks[ui.deckIdx]) {
          const firstOpen = decks[ui.deckIdx].cards.findIndex(c => !progress.doneCards[c.id]);
          ui.cardIdx = firstOpen !== -1 ? firstOpen : 0;
        } else {
          ui.cardIdx = 0;
        }
        ui.flipped = false;
        ui.selectedText = '';
        ui.picker = null;
        renderApp();
      });
    });

    document.querySelectorAll('[data-del-custom-deck]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const did = btn.dataset.delCustomDeck;
        if (did && window.confirm('Remove this custom deep-dive deck?')) {
          deleteCustomDeck(did);
        }
      });
    });

    document.querySelectorAll('[data-pick-duelfilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextFilter = btn.dataset.pickDuelfilter;
        ui.duelFilter = nextFilter;
        if (nextFilter === 'ROUND10') {
          dealChillRound(false);
        } else {
          ui.duelRefreshPass = false;
          ui.duelSessionPicks = {};
          ui.duelRoundDone = false;
          const list = getActiveDuels();
          const firstOpen = list.findIndex(d => !progress.doneDuels[d.id]);
          ui.duelIdx = firstOpen !== -1 ? firstOpen : 0;
        }
        ui.picker = null;
        renderApp();
      });
    });

    document.querySelectorAll('[data-pick-qfilter]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.quizFilter = btn.dataset.pickQfilter;
        ui.quizSessionTouched = {};
        if (ui.quizFilter === 'WEAKEST') {
          buildWeakestQuizQueue();
        } else {
          const qs = getActiveQuestions();
          const firstUnanswered = qs.findIndex(item => progress.answers[item.id] === undefined);
          ui.qIdx = firstUnanswered !== -1 ? firstUnanswered : 0;
        }
        ui.secLeft = 120;
        ui.picker = null;
        startQuizTimerIfNeeded();
        renderApp();
      });
    });

    document.querySelectorAll('[data-pick-qidx]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.qIdx = Number(btn.dataset.pickQidx);
        ui.secLeft = 120;
        ui.picker = null;
        startQuizTimerIfNeeded();
        renderApp();
      });
    });

    document.querySelectorAll('[data-pick-trigsec]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.trigFilter = btn.dataset.pickTrigsec;
        ui.picker = null;
        renderApp();
      });
    });

    document.getElementById('toggle-archived-principles')?.addEventListener('click', () => {
      ui.showArchivedPrinciples = !ui.showArchivedPrinciples;
      renderApp();
      if (ui.showArchivedPrinciples) {
        requestAnimationFrame(() => {
          document.getElementById('toggle-archived-principles')?.scrollIntoView({ block: 'start' });
        });
      }
    });

    document.querySelectorAll('[data-pick-principle]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.pIdx = Number(btn.dataset.pickPrinciple);
        ui.pStep = 0;
        ui.picker = null;
        renderApp();
        requestAnimationFrame(() => {
          const box = document.getElementById('principle-card-box');
          if (box) box.scrollTop = 0;
        });
      });
    });

    const markVisibleRulesDone = () => {
      const now = Date.now();
      let newlyDone = 0;
      DATA.triggers.forEach((t, idx) => {
        if (ui.trigFilter === 'ALL' || t.sec === ui.trigFilter) {
          const rid = t.id || ('r_' + idx);
          if (!progress.doneRules[rid]) {
            progress.doneRules[rid] = true;
            progress.ruleMeta[rid] = now;
            newlyDone++;
          }
        }
      });
      if (newlyDone > 0) recordStudyAction(newlyDone);
      else saveProgress(true);
      ui.picker = null;
      renderApp();
    };

    document.getElementById('mark-rules-btn')?.addEventListener('click', markVisibleRulesDone);

    document.getElementById('mark-deck-btn')?.addEventListener('click', () => {
      const cards = getActiveCards();
      let newlyDone = 0;
      cards.forEach(c => {
        if (!progress.doneCards[c.id]) {
          progress.doneCards[c.id] = true;
          newlyDone++;
        }
      });
      if (newlyDone > 0) recordStudyAction(newlyDone);
      else saveProgress(true);
      ui.picker = null;
      renderApp();
    });

    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.tab = btn.dataset.tab;
        ui.picker = null;
        ui.secLeft = 120;
        startQuizTimerIfNeeded();
        renderApp();
      });
    });

    if (ui.tab === 'cards') {
      document.getElementById('open-queue-btn')?.addEventListener('click', () => {
        ui.picker = null;
        ui.showUtilMenu = false;
        ui.queueStatus = '';
        ui.queueStatusKind = '';
        ui.queueTab = (progress.termQueue && progress.termQueue.length > 0) ? 'queue' : 'card';
        ui.showQueueDrawer = true;
        renderApp();
      });

      document.getElementById('card-dig-deeper-btn')?.addEventListener('click', e => {
        e.stopPropagation();
        ui.picker = null;
        ui.showUtilMenu = false;
        ui.queueStatus = '';
        ui.queueStatusKind = '';
        ui.queueTab = 'card';
        ui.showQueueDrawer = true;
        renderApp();
      });

      document.getElementById('queue-selected-btn')?.addEventListener('click', e => {
        e.stopPropagation();
        const term = ui.selectedText;
        if (!term) return;
        const decks = getAllDecks();
        const curDeck = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx]) ? decks[ui.deckIdx] : null;
        const cards = getActiveCards();
        const curCard = cards[ui.cardIdx] || null;
        addQueuedTerm(term, curCard, curDeck);
        ui.selectedText = '';
        try { window.getSelection()?.removeAllRanges(); } catch (_) {}
        renderApp();
      });

      document.querySelectorAll('[data-dot]').forEach(dot => {
        dot.addEventListener('click', () => {
          ui.cardIdx = Number(dot.dataset.dot);
          ui.flipped = false;
          ui.selectedText = '';
          renderApp();
        });
      });

      document.getElementById('jump-current-btn')?.addEventListener('click', () => {
        ui.selectedText = '';
        jumpToResumeTarget();
        renderApp();
      });

      document.getElementById('next-deck-btn')?.addEventListener('click', () => {
        const decks = getAllDecks();
        if (typeof ui.deckIdx === 'number' && ui.deckIdx < decks.length - 1 && !decks[ui.deckIdx + 1].archived) {
          ui.deckIdx++;
          const firstOpen = decks[ui.deckIdx].cards.findIndex(c => !progress.doneCards[c.id]);
          ui.cardIdx = firstOpen !== -1 ? firstOpen : 0;
          ui.flipped = false;
          ui.selectedText = '';
          renderApp();
        }
      });

      document.getElementById('flag-card-btn')?.addEventListener('click', e => {
        e.stopPropagation();
        const cards = getActiveCards();
        const cur = cards[ui.cardIdx];
        if (!cur) return;
        if (progress.flaggedCards[cur.id]) delete progress.flaggedCards[cur.id];
        else progress.flaggedCards[cur.id] = true;
        progress.cardMeta[cur.id] = Date.now();
        saveProgress(true);
        renderApp();
      });

      document.getElementById('flashcard-box')?.addEventListener('click', () => {
        const sel = window.getSelection ? window.getSelection().toString().trim() : '';
        if (sel.length > 0) return;
        ui.selectedText = '';
        ui.flipped = !ui.flipped;
        renderApp();
      });

      document.getElementById('card-flip')?.addEventListener('click', () => {
        ui.selectedText = '';
        ui.flipped = true;
        renderApp();
      });

      document.getElementById('card-got-it')?.addEventListener('click', () => {
        ui.selectedText = '';
        completeCurrentCardAndAdvance();
      });

      document.getElementById('card-prev')?.addEventListener('click', () => {
        if (ui.cardIdx > 0) { ui.cardIdx--; ui.flipped = false; ui.selectedText = ''; renderApp(); }
      });

      document.getElementById('card-next')?.addEventListener('click', () => {
        const cards = getActiveCards();
        if (ui.cardIdx < cards.length - 1) { ui.cardIdx++; ui.flipped = false; ui.selectedText = ''; renderApp(); }
      });
    }

    if (ui.tab === 'duel' || ui.tab === 'triggers') {
      document.getElementById('toggle-duel-rules-btn')?.addEventListener('click', () => {
        ui.duelSub = ui.duelSub === 'rules' ? 'duel' : 'rules';
        renderApp();
      });

      if (ui.duelSub === 'rules') {
        const input = document.getElementById('trig-search');
        if (input) {
          input.addEventListener('input', e => {
            const pos = e.target.selectionStart;
            ui.trigSearch = e.target.value;
            renderApp();
            const nextInput = document.getElementById('trig-search');
            if (nextInput) {
              nextInput.focus();
              nextInput.setSelectionRange(pos, pos);
            }
          });
        }

        document.querySelectorAll('[data-toggle-rule]').forEach(btn => {
          btn.addEventListener('click', () => {
            const rid = btn.dataset.toggleRule;
            if (progress.doneRules[rid]) delete progress.doneRules[rid];
            else progress.doneRules[rid] = true;
            progress.ruleMeta[rid] = Date.now();
            if (progress.doneRules[rid]) recordStudyAction(1);
            else saveProgress(true);
            renderApp();
          });
        });

        document.getElementById('mark-rules-inline-btn')?.addEventListener('click', markVisibleRulesDone);

        document.getElementById('next-trigsec-btn')?.addEventListener('click', () => {
          const secs = ['Sec 1', 'Sec 2', 'Sec 3', 'Sec 4', 'Sec 5', 'Sec 6'];
          const pos = secs.indexOf(ui.trigFilter);
          if (pos >= 0 && pos < secs.length - 1) {
            ui.trigFilter = secs[pos + 1];
            renderApp();
          }
        });
      } else {
        document.querySelectorAll('[data-dueldot]').forEach(dot => {
          dot.addEventListener('click', () => {
            ui.duelIdx = Number(dot.dataset.dueldot);
            ui.duelRoundDone = false;
            renderApp();
          });
        });

        document.querySelectorAll('[data-duel-pick]').forEach(btn => {
          btn.addEventListener('click', () => {
            const list = getActiveDuels();
            const cur = list[ui.duelIdx];
            if (!cur || ui.duelSessionPicks[cur.id] !== undefined) return;
            const picked = Number(btn.dataset.duelPick);
            const isCorrect = picked === cur.ans;
            const wasTricky = !!progress.trickyDuels[cur.id];
            const st = recordItemAttempt('d', cur.id, isCorrect);
            ui.duelSessionPicks[cur.id] = picked;
            progress.duelMeta[cur.id] = Date.now();
            if (isCorrect) {
              if (wasTricky && st.streak < 2) {
                progress.trickyDuels[cur.id] = true;
                delete progress.doneDuels[cur.id];
              } else {
                progress.doneDuels[cur.id] = true;
                delete progress.trickyDuels[cur.id];
              }
              ui.duelCombo = (ui.duelCombo || 0) + 1;
              try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
            } else {
              progress.trickyDuels[cur.id] = true;
              delete progress.doneDuels[cur.id];
              ui.duelCombo = 0;
              try { if (navigator.vibrate) navigator.vibrate([16, 40, 16]); } catch (_) {}
            }
            recordStudyAction(1);
            renderApp();
            requestAnimationFrame(() => {
              const stage = document.querySelector('.duel-stage');
              if (stage && stage.scrollHeight > stage.clientHeight) {
                stage.scrollTo({ top: stage.scrollHeight, behavior: 'smooth' });
              }
            });
          });
        });

        document.getElementById('duel-prev')?.addEventListener('click', () => {
          if (ui.duelIdx > 0) {
            ui.duelIdx--;
            renderApp();
          }
        });

        const stepNextDuel = () => {
          const list = getActiveDuels();
          if (ui.duelIdx < list.length - 1) {
            ui.duelIdx++;
            renderApp();
          }
        };
        document.getElementById('duel-next')?.addEventListener('click', stepNextDuel);
        document.getElementById('duel-next-main')?.addEventListener('click', stepNextDuel);

        const advanceAnsweredDuel = () => {
          const list = getActiveDuels();
          const cur = list[ui.duelIdx];
          if (!cur || ui.duelSessionPicks[cur.id] === undefined) return;
          if (ui.duelFilter === 'ROUND10' && ui.duelIdx === list.length - 1) {
            ui.duelRoundDone = true;
            renderApp();
          } else if (ui.duelIdx < list.length - 1) {
            ui.duelIdx++;
            renderApp();
          } else {
            ui.duelFilter = 'ROUND10';
            dealChillRound(false);
            renderApp();
          }
        };
        document.getElementById('duel-feedback-box')?.addEventListener('click', advanceAnsweredDuel);

        document.getElementById('duel-finish-round')?.addEventListener('click', () => {
          ui.duelRoundDone = true;
          renderApp();
        });

        document.getElementById('duel-new-round-btn')?.addEventListener('click', () => {
          ui.duelFilter = 'ROUND10';
          dealChillRound(false);
          renderApp();
        });

        document.getElementById('duel-refresh-pass-btn')?.addEventListener('click', () => {
          ui.duelFilter = 'ROUND10';
          dealChillRound(true);
          renderApp();
        });

        document.getElementById('duel-go-tricky-btn')?.addEventListener('click', () => {
          ui.duelFilter = 'TRICKY';
          ui.duelRefreshPass = false;
          ui.duelSessionPicks = {};
          ui.duelRoundDone = false;
          ui.duelIdx = 0;
          renderApp();
        });
      }
    }

    if (ui.tab === 'quiz') {
      document.querySelectorAll('[data-qdot]').forEach(dot => {
        dot.addEventListener('click', () => {
          ui.qIdx = Number(dot.dataset.qdot);
          ui.secLeft = 120;
          startQuizTimerIfNeeded();
          renderApp();
        });
      });

      document.getElementById('toggle-timer')?.addEventListener('click', () => {
        ui.timerOn = !ui.timerOn;
        ui.secLeft = 120;
        startQuizTimerIfNeeded();
        renderApp();
      });

      const finalizeQuizAnswer = (cur, pickedVal) => {
        const isCorrect = isQuizAnswerCorrect(cur, pickedVal);
        const wasMissed = !!progress.missedQs[cur.id];
        const st = recordItemAttempt('q', cur.id, isCorrect);
        progress.answers[cur.id] = pickedVal;
        if (ui.quizPendingMulti) delete ui.quizPendingMulti[cur.id];
        if (!ui.quizSessionTouched) ui.quizSessionTouched = {};
        ui.quizSessionTouched[cur.id] = true;
        if (!isCorrect) {
          progress.missedQs[cur.id] = true;
        } else if (wasMissed && st.streak < 2) {
          progress.missedQs[cur.id] = true;
        } else {
          delete progress.missedQs[cur.id];
        }
        progress.qMeta[cur.id] = Date.now();
        recordStudyAction(1);
        clearInterval(ui.timerHandle);
        renderApp();
        requestAnimationFrame(() => {
          const box = document.getElementById('quiz-card-box');
          if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
        });
      };

      document.querySelectorAll('[data-opt]').forEach(btn => {
        btn.addEventListener('click', () => {
          const qs = getActiveQuestions();
          const cur = qs[ui.qIdx];
          if (!cur || progress.answers[cur.id] !== undefined) return;
          const picked = Number(btn.dataset.opt);
          if (isMultiSelectQ(cur)) {
            if (!ui.quizPendingMulti) ui.quizPendingMulti = {};
            const list = Array.isArray(ui.quizPendingMulti[cur.id]) ? ui.quizPendingMulti[cur.id].slice() : [];
            const pos = list.indexOf(picked);
            if (pos !== -1) {
              list.splice(pos, 1);
            } else if (list.length < cur.ans.length) {
              list.push(picked);
            }
            ui.quizPendingMulti[cur.id] = list;
            renderApp();
            return;
          }
          finalizeQuizAnswer(cur, picked);
        });
      });

      document.getElementById('submit-multi-q')?.addEventListener('click', () => {
        const qs = getActiveQuestions();
        const cur = qs[ui.qIdx];
        if (!cur || !isMultiSelectQ(cur) || progress.answers[cur.id] !== undefined) return;
        const list = (ui.quizPendingMulti && Array.isArray(ui.quizPendingMulti[cur.id])) ? ui.quizPendingMulti[cur.id] : [];
        if (list.length !== cur.ans.length) return;
        finalizeQuizAnswer(cur, [...list].sort((a, b) => a - b));
      });

      document.getElementById('retry-q')?.addEventListener('click', () => {
        const qs = getActiveQuestions();
        const cur = qs[ui.qIdx];
        if (!cur) return;
        delete progress.answers[cur.id];
        if (ui.quizPendingMulti) delete ui.quizPendingMulti[cur.id];
        progress.qMeta[cur.id] = Date.now();
        saveProgress(true);
        ui.secLeft = 120;
        startQuizTimerIfNeeded();
        renderApp();
      });

      document.getElementById('q-prev')?.addEventListener('click', () => {
        if (ui.qIdx > 0) {
          ui.qIdx--;
          ui.secLeft = 120;
          startQuizTimerIfNeeded();
          renderApp();
        }
      });

      document.getElementById('q-next')?.addEventListener('click', () => {
        const qs = getActiveQuestions();
        if (ui.qIdx < qs.length - 1) {
          ui.qIdx++;
          ui.secLeft = 120;
          startQuizTimerIfNeeded();
          renderApp();
        }
      });

      document.getElementById('jump-quiz-open-btn')?.addEventListener('click', () => {
        const curQs = getActiveQuestions();
        const openInCur = curQs.findIndex(item => progress.answers[item.id] === undefined);
        if (openInCur !== -1) {
          ui.qIdx = openInCur;
        } else {
          const qt = findQuizResumeTarget();
          ui.quizFilter = qt.quizFilter;
          ui.qIdx = qt.qIdx;
        }
        ui.secLeft = 120;
        startQuizTimerIfNeeded();
        renderApp();
      });

      document.getElementById('next-qsec-btn')?.addEventListener('click', () => {
        const sets = getQuizSets();
        const pos = sets.indexOf(ui.quizFilter);
        if (pos >= 0 && pos < sets.length - 1) {
          ui.quizFilter = sets[pos + 1];
          const qs = getActiveQuestions();
          const firstUnanswered = qs.findIndex(item => progress.answers[item.id] === undefined);
          ui.qIdx = firstUnanswered !== -1 ? firstUnanswered : 0;
          ui.secLeft = 120;
          startQuizTimerIfNeeded();
          renderApp();
        }
      });
    }

    if (ui.tab === 'principles') {
      const scrollPrincipleTop = () => {
        requestAnimationFrame(() => {
          const box = document.getElementById('principle-card-box');
          if (box) box.scrollTop = 0;
        });
      };

      document.querySelectorAll('[data-pdot]').forEach(dot => {
        dot.addEventListener('click', () => {
          ui.pIdx = Number(dot.dataset.pdot);
          ui.pStep = 0;
          renderApp();
          scrollPrincipleTop();
        });
      });

      document.querySelectorAll('[data-pview]').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.pview;
          if (mode === 'step' || mode === 'full') {
            ui.pView = mode;
            renderApp();
            scrollPrincipleTop();
          }
        });
      });

      document.querySelectorAll('[data-pstep]').forEach(btn => {
        btn.addEventListener('click', () => {
          ui.pStep = Number(btn.dataset.pstep);
          renderApp();
          scrollPrincipleTop();
        });
      });

      document.querySelectorAll('[data-jump-deck]').forEach(btn => {
        btn.addEventListener('click', () => {
          const decks = getAllDecks();
          ui.deckIdx = Number(btn.dataset.jumpDeck);
          const firstOpen = decks[ui.deckIdx]
            ? decks[ui.deckIdx].cards.findIndex(c => !progress.doneCards[c.id])
            : 0;
          ui.cardIdx = firstOpen !== -1 ? firstOpen : 0;
          ui.flipped = false;
          ui.selectedText = '';
          ui.tab = 'cards';
          renderApp();
        });
      });

      document.querySelectorAll('[data-jump-qsec]').forEach(btn => {
        btn.addEventListener('click', () => {
          const baseSec = btn.dataset.jumpQsec;
          const matchingSets = getQuizSets().filter(s => s === baseSec || s.startsWith(baseSec + ' •'));
          let chosenSet = matchingSets[0] || baseSec;
          for (let i = 0; i < matchingSets.length; i++) {
            const candidate = matchingSets[i];
            const hasOpen = DATA.questions.some(q => (q.set || q.sec) === candidate && progress.answers[q.id] === undefined);
            if (hasOpen) {
              chosenSet = candidate;
              break;
            }
          }
          ui.quizFilter = chosenSet;
          const qs = getActiveQuestions();
          const firstUnanswered = qs.findIndex(item => progress.answers[item.id] === undefined);
          ui.qIdx = firstUnanswered !== -1 ? firstUnanswered : 0;
          ui.secLeft = 120;
          ui.tab = 'quiz';
          startQuizTimerIfNeeded();
          renderApp();
        });
      });

      const threshSlider = document.getElementById('p-thresh-slider');
      if (threshSlider) {
        threshSlider.addEventListener('input', e => {
          const list = DATA.principles || [];
          const cur = list[ui.pIdx];
          const cfg = cur && cur.interactive;
          const t = Number(e.target.value);
          ui.pThreshold = t;
          const sim = computeCutoffSim(t);
          const valEl = document.getElementById('p-thresh-val');
          const cutEl = document.getElementById('p-thresh-cut');
          const elA = document.getElementById('p-sim-a');
          const elB = document.getElementById('p-sim-b');
          if (valEl) valEl.textContent = t.toFixed(2);
          if (cutEl) {
            cutEl.setAttribute('x1', String(sim.cutX));
            cutEl.setAttribute('x2', String(sim.cutX));
          }
          if (elA && cfg) elA.textContent = `${sim.metricA}% (${sim.countA} ${cfg.unitA})`;
          if (elB && cfg) elB.textContent = `${sim.metricB}% (${sim.countB} ${cfg.unitB})`;
        });
      }

      document.getElementById('jump-active-principle-btn')?.addEventListener('click', () => {
        ui.pIdx = findPrincipleTarget();
        ui.pStep = 0;
        renderApp();
        scrollPrincipleTop();
      });

      // Interactive Lab controls
      const curList = DATA.principles || [];
      const curP = curList[ui.pIdx];
      if (curP && curP.lab && Array.isArray(curP.lab.steps)) {
        const curStepObj = curP.lab.steps[ui.pStep];
        const key = `${curP.id}:${ui.pStep}`;
        const preserveScrollAndRender = () => {
          const box = document.getElementById('principle-card-box');
          const stTop = box ? box.scrollTop : 0;
          renderApp();
          requestAnimationFrame(() => {
            const b2 = document.getElementById('principle-card-box');
            if (b2) b2.scrollTop = stTop;
          });
        };

        document.querySelectorAll('[data-lab-mode]').forEach(btn => {
          btn.addEventListener('click', () => {
            const st = getLabStepState(curP.id, ui.pStep, { modeIdx: 0, phaseIdx: 0 });
            st.modeIdx = Number(btn.dataset.labMode);
            st.phaseIdx = 0;
            preserveScrollAndRender();
          });
        });

        document.querySelectorAll('[data-lab-stepper]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!curStepObj || !curStepObj.stepper) return;
            const delta = Number(btn.dataset.labStepper);
            const st = getLabStepState(curP.id, ui.pStep, { stepValIdx: curStepObj.stepper.defaultIdx || 0, toggles: {}, lastMsg: '', lastTone: '' });
            const nextIdx = Math.max(0, Math.min(curStepObj.stepper.values.length - 1, st.stepValIdx + delta));
            if (nextIdx !== st.stepValIdx) {
              st.stepValIdx = nextIdx;
              st.lastMsg = curStepObj.stepper.changeMsg || '';
              st.lastTone = '';
              preserveScrollAndRender();
            }
          });
        });

        document.querySelectorAll('[data-lab-toggle]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!curStepObj) return;
            const tid = btn.dataset.labToggle;
            const tg = (curStepObj.toggles || []).find(x => x.id === tid);
            const defIdx = (curStepObj.stepper && typeof curStepObj.stepper.defaultIdx === 'number') ? curStepObj.stepper.defaultIdx : 0;
            const st = getLabStepState(curP.id, ui.pStep, { stepValIdx: defIdx, toggles: {}, lastMsg: '', lastTone: '' });
            st.toggles[tid] = !st.toggles[tid];
            if (st.toggles[tid] && tg) {
              st.lastMsg = tg.trap ? (tg.trapMsg || '') : (tg.onMsg || '');
              st.lastTone = tg.trap ? 'warn' : '';
            } else {
              st.lastMsg = '';
              st.lastTone = '';
            }
            preserveScrollAndRender();
          });
        });

        document.getElementById('lab-shard-step-btn')?.addEventListener('click', () => {
          if (!curStepObj || !curStepObj.modes) return;
          const st = getLabStepState(curP.id, ui.pStep, { modeIdx: 0, phaseIdx: 0 });
          const mode = curStepObj.modes[st.modeIdx];
          if (mode && Array.isArray(mode.animPhases) && mode.animPhases.length) {
            st.phaseIdx = (st.phaseIdx + 1) % mode.animPhases.length;
            preserveScrollAndRender();
          }
        });

        document.querySelectorAll('[data-lab-check-opt]').forEach(btn => {
          btn.addEventListener('click', () => {
            const st = getLabStepState(curP.id, ui.pStep, { roundIdx: 0, picks: {} });
            st.picks[st.roundIdx] = Number(btn.dataset.labCheckOpt);
            preserveScrollAndRender();
          });
        });

        document.querySelectorAll('[data-lab-check-round]').forEach(dot => {
          dot.addEventListener('click', () => {
            const st = getLabStepState(curP.id, ui.pStep, { roundIdx: 0, picks: {} });
            st.roundIdx = Number(dot.dataset.labCheckRound);
            preserveScrollAndRender();
          });
        });

        document.getElementById('lab-check-next-round')?.addEventListener('click', () => {
          if (!curStepObj || !curStepObj.rounds) return;
          const st = getLabStepState(curP.id, ui.pStep, { roundIdx: 0, picks: {} });
          if (st.roundIdx < curStepObj.rounds.length - 1) {
            st.roundIdx++;
            preserveScrollAndRender();
          }
        });

        document.querySelectorAll('[data-lab-curve-step]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!curStepObj || !Array.isArray(curStepObj.xLabels)) return;
            const delta = Number(btn.dataset.labCurveStep);
            const maxI = Math.max(0, curStepObj.xLabels.length - 1);
            const defIdx = typeof curStepObj.defaultIdx === 'number' ? curStepObj.defaultIdx : 0;
            const st = getLabStepState(curP.id, ui.pStep, { stepIdx: defIdx, fixed: false });
            const nextIdx = Math.max(0, Math.min(maxI, st.stepIdx + delta));
            if (nextIdx !== st.stepIdx) {
              st.stepIdx = nextIdx;
              preserveScrollAndRender();
            }
          });
        });

        document.getElementById('lab-curve-fix-btn')?.addEventListener('click', () => {
          if (!curStepObj || !Array.isArray(curStepObj.xLabels)) return;
          const maxI = Math.max(0, curStepObj.xLabels.length - 1);
          const defIdx = typeof curStepObj.defaultIdx === 'number' ? curStepObj.defaultIdx : 0;
          const bestIdx = typeof curStepObj.bestIdx === 'number' ? curStepObj.bestIdx : 2;
          const st = getLabStepState(curP.id, ui.pStep, { stepIdx: defIdx, fixed: false });
          st.fixed = !st.fixed;
          if (st.fixed && st.stepIdx <= bestIdx) {
            st.stepIdx = Math.min(maxI, bestIdx + 4);
          }
          preserveScrollAndRender();
        });

        document.querySelectorAll('[data-lab-term-idx]').forEach(btn => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.labTermIdx);
            const tSt = getLabStepState(curP.id, `${ui.pStep}:terms`, { openIdx: -1 });
            const opening = tSt.openIdx !== idx;
            tSt.openIdx = opening ? idx : -1;
            preserveScrollAndRender();
            if (opening) {
              requestAnimationFrame(() => {
                document.querySelector('.lab-term-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              });
            }
          });
        });

        document.getElementById('lab-replay-btn')?.addEventListener('click', () => {
          Object.keys(ui.labState || {}).forEach(k => {
            if (k.startsWith(`${curP.id}:`)) delete ui.labState[k];
          });
          ui.pStep = 0;
          renderApp();
          scrollPrincipleTop();
        });
      }

      document.getElementById('p-next-step')?.addEventListener('click', () => {
        const list = DATA.principles || [];
        const maxStep = principleMaxStep(list[ui.pIdx]);
        if (ui.pStep < maxStep) {
          ui.pStep++;
          renderApp();
          scrollPrincipleTop();
        }
      });

      document.getElementById('p-prev')?.addEventListener('click', () => {
        const list = DATA.principles || [];
        const cur = list[ui.pIdx];
        if (cur && cur.lab) {
          if (ui.pStep > 0) {
            ui.pStep--;
            renderApp();
            scrollPrincipleTop();
          }
          return;
        }
        if (ui.pView !== 'full' && ui.pStep > 0) {
          ui.pStep--;
          renderApp();
          scrollPrincipleTop();
        } else if (ui.pIdx > 0) {
          ui.pIdx--;
          ui.pStep = ui.pView !== 'full' ? principleMaxStep(list[ui.pIdx]) : 0;
          renderApp();
          scrollPrincipleTop();
        }
      });

      document.getElementById('p-next')?.addEventListener('click', () => {
        const list = DATA.principles || [];
        if (ui.pIdx < list.length - 1) {
          ui.pIdx++;
          ui.pStep = 0;
          renderApp();
          scrollPrincipleTop();
        }
      });

      document.getElementById('p-got-it')?.addEventListener('click', () => {
        const list = DATA.principles || [];
        const cur = list[ui.pIdx];
        if (!cur) return;
        if (!progress.donePrinciples[cur.id]) {
          progress.donePrinciples[cur.id] = true;
          progress.principleMeta[cur.id] = Date.now();
          recordStudyAction(1);
        } else {
          saveProgress(false);
        }
        if (cur.lab) {
          const nextActive = list.findIndex((item, idx) => idx > ui.pIdx && !item.archived);
          if (nextActive !== -1) {
            ui.pIdx = nextActive;
            ui.pStep = 0;
          }
        } else if (ui.pIdx < list.length - 1) {
          ui.pIdx++;
          ui.pStep = 0;
        }
        renderApp();
        scrollPrincipleTop();
      });
    }
  }

  // Pull-down-to-refresh (standalone PWA) + Horizontal swipe navigation
  let sx = 0, sy = 0;
  let ptrPossible = false, ptrScroller = null, ptrStartX = 0, ptrStartY = 0, ptrDist = 0;

  function getPtrIndicator() {
    let el = document.getElementById('ptr-indicator');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ptr-indicator';
      el.className = 'ptr-indicator';
      el.textContent = '↓ Pull down to refresh';
      document.body.appendChild(el);
    }
    return el;
  }

  function resetPtrIndicator() {
    const el = document.getElementById('ptr-indicator');
    if (!el) return;
    el.style.opacity = '0';
    el.style.transform = 'translate(-50%, -70px)';
    el.classList.remove('ready');
  }

  document.addEventListener('touchstart', e => {
    sx = e.changedTouches[0].screenX;
    sy = e.changedTouches[0].screenY;

    if (
      !swReloading &&
      !ui.showTimeDrawer &&
      !ui.showSyncDrawer &&
      !ui.showQueueDrawer &&
      !ui.showUtilMenu &&
      !ui.picker &&
      e.touches.length === 1 &&
      e.target.tagName !== 'INPUT' &&
      e.target.tagName !== 'TEXTAREA' &&
      e.touches[0].clientY < window.innerHeight * 0.55
    ) {
      const scroller = e.target.closest
        ? e.target.closest('.scroll-pane, .flat-scroll-card, .duel-stage, .flashcard, .quiz-card, .lock-wrap')
        : null;
      if (!scroller || scroller.scrollTop <= 2) {
        ptrPossible = true;
        ptrScroller = scroller;
        ptrStartX = e.touches[0].clientX;
        ptrStartY = e.touches[0].clientY;
        ptrDist = 0;
        return;
      }
    }
    ptrPossible = false;
    ptrDist = 0;
  }, { passive: true });

  document.addEventListener('touchmove', e => {
    if (!ptrPossible || swReloading || !e.touches.length) return;
    if (ptrScroller && ptrScroller.scrollTop > 2) {
      ptrPossible = false;
      ptrDist = 0;
      resetPtrIndicator();
      return;
    }
    const dx = e.touches[0].clientX - ptrStartX;
    const dy = e.touches[0].clientY - ptrStartY;
    if (dy < -6 || Math.abs(dx) > Math.abs(dy)) {
      ptrPossible = false;
      ptrDist = 0;
      resetPtrIndicator();
      return;
    }
    if (dy > 22 && dy > Math.abs(dx) * 1.6) {
      ptrDist = dy;
      const el = getPtrIndicator();
      const offset = Math.min((dy - 22) * 0.5, 48);
      el.style.opacity = String(Math.min(1, (dy - 22) / 45));
      el.style.transform = `translate(-50%, ${offset}px)`;
      if (dy >= 88) {
        el.textContent = '↻ Release to update';
        el.classList.add('ready');
      } else {
        el.textContent = '↓ Pull down to refresh';
        el.classList.remove('ready');
      }
    }
  }, { passive: true });

  document.addEventListener('touchcancel', () => {
    if (ptrPossible || ptrDist > 0) {
      ptrPossible = false;
      ptrDist = 0;
      resetPtrIndicator();
    }
  }, { passive: true });

  document.addEventListener('touchend', e => {
    if (ptrPossible && ptrDist >= 88) {
      ptrPossible = false;
      ptrDist = 0;
      const el = getPtrIndicator();
      el.style.opacity = '1';
      el.style.transform = 'translate(-50%, 14px)';
      el.textContent = '↻ Updating...';
      el.classList.add('ready');
      forceAppRefresh();
      return;
    }
    if (ptrPossible || ptrDist > 0) {
      ptrPossible = false;
      ptrDist = 0;
      resetPtrIndicator();
    }

    if (!DATA || ui.showTimeDrawer || ui.showSyncDrawer || ui.showQueueDrawer || ui.showUtilMenu || ui.picker) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (window.getSelection && window.getSelection().toString().trim().length > 0) return;
    const dx = e.changedTouches[0].screenX - sx;
    const dy = e.changedTouches[0].screenY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (ui.tab === 'cards') {
        const cards = getActiveCards();
        if (dx < 0 && ui.cardIdx < cards.length - 1) { ui.cardIdx++; ui.flipped = false; ui.selectedText = ''; renderApp(); }
        else if (dx > 0 && ui.cardIdx > 0) { ui.cardIdx--; ui.flipped = false; ui.selectedText = ''; renderApp(); }
      } else if ((ui.tab === 'duel' || ui.tab === 'triggers') && ui.duelSub === 'duel' && !ui.duelRoundDone) {
        const list = getActiveDuels();
        if (dx < 0 && ui.duelIdx < list.length - 1) { ui.duelIdx++; renderApp(); }
        else if (dx > 0 && ui.duelIdx > 0) { ui.duelIdx--; renderApp(); }
      } else if (ui.tab === 'quiz') {
        const qs = getActiveQuestions();
        if (dx < 0 && ui.qIdx < qs.length - 1) { ui.qIdx++; ui.secLeft = 120; startQuizTimerIfNeeded(); renderApp(); }
        else if (dx > 0 && ui.qIdx > 0) { ui.qIdx--; ui.secLeft = 120; startQuizTimerIfNeeded(); renderApp(); }
      } else if (ui.tab === 'principles') {
        const list = DATA.principles || [];
        const cur = list[ui.pIdx];
        const maxStep = principleMaxStep(cur);
        if (cur && cur.lab) {
          if (dx < 0 && ui.pStep < maxStep) {
            ui.pStep++;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          } else if (dx > 0 && ui.pStep > 0) {
            ui.pStep--;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          }
          return;
        }
        if (dx < 0) {
          if (ui.pView !== 'full' && ui.pStep < maxStep) {
            ui.pStep++;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          } else if (ui.pIdx < list.length - 1) {
            ui.pIdx++;
            ui.pStep = 0;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          }
        } else if (dx > 0) {
          if (ui.pView !== 'full' && ui.pStep > 0) {
            ui.pStep--;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          } else if (ui.pIdx > 0) {
            ui.pIdx--;
            ui.pStep = ui.pView !== 'full' ? principleMaxStep(list[ui.pIdx]) : 0;
            renderApp();
            const box = document.getElementById('principle-card-box');
            if (box) box.scrollTop = 0;
          }
        }
      }
    }
  }, { passive: true });

  // Live non-destructive text-highlight bar on Cards tab
  let selChangeTimer = null;
  function updateSelectionSlot() {
    const slot = document.getElementById('sel-queue-slot');
    if (!slot || !DATA || ui.tab !== 'cards' || ui.showQueueDrawer || ui.showTimeDrawer || ui.showSyncDrawer || ui.picker) {
      ui.selectedText = '';
      if (slot) slot.innerHTML = '';
      return;
    }
    const sel = window.getSelection ? window.getSelection() : null;
    const raw = sel ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    const cardBox = document.getElementById('flashcard-box');
    const anchorInCard = !!(sel && sel.anchorNode && cardBox && cardBox.contains(sel.anchorNode));
    if (anchorInCard && raw.length >= 2 && raw.length <= 64) {
      ui.selectedText = raw;
      const preview = raw.slice(0, 34) + (raw.length > 34 ? '…' : '');
      const already = isTermQueued(raw);
      slot.innerHTML = `
        <div class="sel-queue-bar" id="sel-queue-bar">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Highlight: "${escHtml(preview)}"</span>
          <button id="queue-selected-btn">${already ? '✓ Queued' : '+ Queue'}</button>
        </div>
      `;
      const btn = document.getElementById('queue-selected-btn');
      if (btn) {
        btn.addEventListener('mousedown', ev => ev.preventDefault());
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          const decks = getAllDecks();
          const curDeck = (typeof ui.deckIdx === 'number' && decks[ui.deckIdx]) ? decks[ui.deckIdx] : null;
          const cards = getActiveCards();
          const curCard = cards[ui.cardIdx] || null;
          addQueuedTerm(raw, curCard, curDeck);
          ui.selectedText = '';
          try { window.getSelection()?.removeAllRanges(); } catch (_) {}
          renderApp();
        });
      }
    } else if (ui.selectedText) {
      ui.selectedText = '';
      slot.innerHTML = '';
    }
  }

  document.addEventListener('selectionchange', () => {
    if (!DATA || ui.tab !== 'cards') return;
    clearTimeout(selChangeTimer);
    selChangeTimer = setTimeout(updateSelectionSlot, 120);
  });

  document.addEventListener('keydown', e => {
    if (!DATA || ui.showTimeDrawer || ui.showSyncDrawer || ui.showQueueDrawer || ui.showUtilMenu || ui.picker) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if ((ui.tab === 'duel' || ui.tab === 'triggers') && ui.duelSub === 'duel') {
      const k = e.key.toLowerCase();
      if (k === '1' || k === 'a') {
        const btnA = document.querySelector('[data-duel-pick="0"]');
        if (btnA) { e.preventDefault(); btnA.click(); }
      } else if (k === '2' || k === 'b') {
        const btnB = document.querySelector('[data-duel-pick="1"]');
        if (btnB) { e.preventDefault(); btnB.click(); }
      } else if (e.key === 'ArrowLeft') {
        const prevBtn = document.getElementById('duel-prev');
        if (prevBtn && !prevBtn.disabled) { e.preventDefault(); prevBtn.click(); }
      } else if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
        const advBtn =
          document.getElementById('duel-next-main') ||
          document.getElementById('duel-finish-round') ||
          (ui.duelRoundDone ? document.getElementById('duel-new-round-btn') : null) ||
          (e.key === 'ArrowRight' ? document.getElementById('duel-next') : null);
        if (advBtn && !advBtn.disabled) { e.preventDefault(); advBtn.click(); }
      }
    }
  });

  // Auto-unlock if saved on device
  (async () => {
    const saved = localStorage.getItem(LS_KEY);
    if (saved) {
      try {
        DATA = await unlockWithPasscode(saved);
        jumpToResumeTarget(true);
        ui.didInitialResume = true;
        startQuizTimerIfNeeded();
        renderApp();
        initSyncAfterUnlock();
        return;
      } catch (err) {
        if (err && err.isAuthError) {
          localStorage.removeItem(LS_KEY);
          renderLock('Saved access key did not match. Please re-enter it.');
          return;
        }
        renderLock('Could not load data (check connection and refresh, or enter your key below).');
        return;
      }
    }
    renderLock();
  })();
})();
