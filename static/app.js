// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Niklas Herlyn
/* Daily v0.1 — Sharp, keyboard-first frontend (zero presets, signed +/- graph, TabPFN + Liquid ODE, DE/EN) */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const t = (key, vars) => (window.DailyI18n ? window.DailyI18n.t(key, vars) : key);
const getLocale = () => (window.DailyI18n ? window.DailyI18n.getLocale() : "de-DE");
const dimName = (d) => (window.DailyI18n ? window.DailyI18n.dimName(d) : d ? d.name : "");
const dimLow = (d) => (window.DailyI18n ? window.DailyI18n.dimLow(d) : d ? d.low_label || "" : "");
const dimHigh = (d) => (window.DailyI18n ? window.DailyI18n.dimHigh(d) : d ? d.high_label || "" : "");
const DEFAULT_DIM_COLORS = {
  stimmung: "#368470",
  "mental-fit": "#3d6b7d",
  stress: "#c85a44",
  anspannung: "#b4783c",
  antrieb: "#6e68a8",
  kraempfe: "#a85d73",
};
const CORE_EVERYDAY_DIMS = new Set(["stimmung", "mental-fit", "stress", "anspannung", "antrieb"]);
const dimColor = (d) => (d && d.color && /^#[0-9a-fA-F]{6}$/.test(d.color) ? d.color : DEFAULT_DIM_COLORS[d && d.id] || "#3d6b7d");

function parseMoodGroups(settingsObj) {
  const raw = settingsObj && settingsObj.mood_groups;
  if (raw) {
    try {
      const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(arr)) {
        return arr
          .filter((g) => g && g.id && g.name && Array.isArray(g.dim_ids))
          .map((g) => ({ id: String(g.id), name: String(g.name), dim_ids: g.dim_ids.map(String) }));
      }
    } catch {}
  }
  return [];
}

function moodGroupLabel(g) {
  if (!g) return "";
  if (g.id === "alltag" && g.name === "Alltag") return t("mg_default_alltag");
  if (g.id === "zyklus" && g.name === "Zyklus") return t("mg_default_zyklus");
  return g.name;
}

function dimScaleMax(dim) {
  const v = Math.round(Number((dim && dim.scale_max) || 5));
  return Number.isFinite(v) ? Math.max(2, Math.min(10, v)) : 5;
}

// Anti-muddy composite mood color: pick the 1-2 most salient rated axes (normalized cleanly across 1..N scales!)
// and build a crisp two-tone orb + whisper-soft row wash instead of averaging 5 colors into brown!
function computeMoodComposite(ratings, dimsById) {
  const entries = Object.entries(ratings || {})
    .filter(([, v]) => v != null && !Number.isNaN(Number(v)))
    .map(([did, v]) => {
      const dim = dimsById[did] || { id: did, sort_order: 99, scale_max: 5 };
      const val = Number(v);
      const sMax = dimScaleMax(dim);
      const norm = Math.max(0, Math.min(1, (val - 1) / Math.max(1, sMax - 1)));
      return {
        did,
        val,
        norm,
        salience: Math.max(0, norm - 0.125) * 4,
        color: dimColor(dim),
        order: Number(dim.sort_order ?? 99),
      };
    });
  if (!entries.length) {
    return { c1: "var(--ai)", c2: "var(--ai)", orbBg: "var(--ai)", orbOpacity: 0.7 };
  }
  entries.sort((a, b) => b.salience - a.salience || b.norm - a.norm || a.order - b.order);
  const salient = entries.filter((x) => x.salience > 0.05);
  if (!salient.length) {
    // All rated axes are low (1/5): show calm muted tint of the first rated axis
    const c = entries[0].color;
    return { c1: c, c2: c, orbBg: c, orbOpacity: 0.5 };
  }
  if (salient.length === 1 || salient[0].color === salient[1].color) {
    const c = salient[0].color;
    return { c1: c, c2: c, orbBg: c, orbOpacity: 0.94 };
  }
  const a = salient[0];
  const b = salient[1];
  const ratio = a.salience / (a.salience + b.salience);
  const splitLo = Math.max(12, Math.min(72, Math.round(ratio * 100 - 15)));
  const splitHi = Math.max(28, Math.min(88, Math.round(ratio * 100 + 15)));
  return {
    c1: a.color,
    c2: b.color,
    orbBg: `linear-gradient(135deg, ${a.color} 0%, ${a.color} ${splitLo}%, ${b.color} ${splitHi}%, ${b.color} 100%)`,
    orbOpacity: 0.96,
  };
}
const windowLabel = (w) => t(`win_short_${w || "any"}`);
const weekdayShort = (idx) => t(`wd_${idx}`);
const PERIOD_ORDER = ["day", "24h", "week", "month"];
const periodShort = (p) =>
  p === "24h" ? t("per_badge_24h") : p === "week" ? t("per_badge_week") : p === "month" ? t("per_badge_month") : "";
const periodCompact = (p) =>
  p === "24h"
    ? "/24h"
    : p === "week"
    ? t("per_week_short").replace(/\s+/g, "")
    : p === "month"
    ? t("per_month_short").replace(/\s+/g, "")
    : t("per_compact_day");
const periodTinyLabel = (p) => t(`per_lbl_${p || "day"}`);
const periodSub = (p) => t(`per_sub_${p || "day"}`);

function habitTargetsMap(h) {
  if (!h || h.kind === "measure") return {};
  const out = {};
  const raw = h.targets && typeof h.targets === "object" ? h.targets : null;
  if (raw) {
    for (const p of PERIOD_ORDER) {
      if (raw[p] != null && raw[p] !== "") {
        const num = Number(raw[p]);
        if (Number.isFinite(num) && num >= 0) out[p] = num;
      }
    }
  }
  if (!Object.keys(out).length && h.target != null && h.target !== "") {
    const per = PERIOD_ORDER.includes(h.target_period) ? h.target_period : "day";
    const num = Number(h.target);
    if (Number.isFinite(num) && num >= 0) out[per] = num;
  }
  return out;
}

function habitTargetKeys(h) {
  const m = habitTargetsMap(h);
  return PERIOD_ORDER.filter((p) => m[p] !== undefined);
}

const state = {
  tab: "today",
  day: localDateISO(new Date()),
  lastKnownToday: localDateISO(new Date()),
  loadTodaySeq: 0,
  todayData: null,
  habits: [],
  archivedHabits: [],
  stateDims: [],
  archivedDims: [],
  edges: [],
  patterns: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem("daily_patterns_cache") || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  })(),
  patternsDay: null,
  patternsFetchedAt: 0,
  patternsPromise: null,
  tasks: [],
  taskFilterHabitId: null,
  addingPrereqForTaskId: null,
  editingTaskId: null,
  showAllTasks: false,
  settings: {},
  tags: [],
  filterKind: localStorage.getItem("daily_today_focus") === "1" ? "focus" : "all",
  filterQuery: "",
  sortMode: localStorage.getItem("daily_sort_mode") === "manual" ? "manual" : "smart",
  showDormantToday: false,
  showInactiveMatrix: false,
  showEmptyRhythms: false,
  lastMatrixData: null,
  toggledFocus: [],
  cardPeriodView: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem("daily_card_period_view") || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  })(),
  selectedStateCurveId: null,
  lastStateCurves: [],
  lastTimelineMeta: null,
  selectedChartTag: null,
  selectedChartHabitId: null,
  chartView: null, // continuous pan/zoom viewport { startHr, endHr } relative to today 00:00
  matrixEndDay: null, // null = latest 7 days ending today; or "YYYY-MM-DD" when paging back
  stateZoom: localStorage.getItem("daily_state_zoom") || "d14",
  showTabpfnLine: localStorage.getItem("daily_show_tabpfn") !== "0",
  showOdeLine: localStorage.getItem("daily_show_ode") !== "0",
  showRhythmObs: localStorage.getItem("daily_rhythm_show_obs") !== "0",
  showRhythmAi: localStorage.getItem("daily_rhythm_show_ai") !== "0",
  lastRhythmsData: null,
  retroWindowMin: 180,
  retroAmounts: {},
  moodRatings: {},
  moodCauses: new Set(),
  moodGroups: [],
  activeMoodGroup: "alltag",
  mgDraftDims: new Set(),
  editingDimId: null,
  editingSnapId: null,
  editingEvent: null,
  logEventsById: {},
  logSnapsById: {},
  expandedLogEventId: null,
  selectedMatrixHabitId: null,
  analysisBoard: null,
  analysisBoardPromise: null,
  logRange: null, // null = rolling window or single day (state.day); or { start: "YYYY-MM-DD", end: "YYYY-MM-DD" }
  logRangeData: null,
  logWindowHours: 24, // default: rolling last 24 hours when viewing today (24 | 168 | 720 | 0)
  logWindowKey: null,
  logWindowData: null,
  logWindowSeq: 0,
  autoLogKey: null, // "YYYY-MM-DD..YYYY-MM-DD" cached 30d history when pinning or searching
  autoLogData: null,
  autoLogSeq: 0,
  routeFilterQuery: "",
  openRouteClusters: new Set(),
  routeClustersAllOpen: null, // null = auto (open if <= 8 edges, else collapsed), true/false = explicit toggle
  closedHabitGroups: new Set(),
};

// ---- Cross-Device Auth, Server Base URL & Offline-First Queue ----
function getDeviceId() {
  let id = localStorage.getItem("daily_device_id");
  if (!id) {
    id = "dev-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem("daily_device_id", id);
  }
  return id;
}

function makeUuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "ev-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function getServerBase() {
  const custom = (localStorage.getItem("daily_server_url") || "").trim().replace(/\/+$/, "");
  if (custom) return custom;
  if (window.location.protocol === "capacitor:" || window.location.protocol === "file:") {
    return "http://127.0.0.1:8090";
  }
  return "";
}

function getSyncToken() {
  return (localStorage.getItem("daily_sync_token") || "").trim();
}

function capturePairingParams() {
  try {
    const u = new URL(window.location.href);
    const tok = u.searchParams.get("token");
    const srv = u.searchParams.get("server");
    let changed = false;
    if (tok) {
      localStorage.setItem("daily_sync_token", tok.trim());
      u.searchParams.delete("token");
      changed = true;
    }
    if (srv) {
      localStorage.setItem("daily_server_url", srv.trim().replace(/\/+$/, ""));
      u.searchParams.delete("server");
      changed = true;
    }
    if (changed && window.history && window.history.replaceState) {
      window.history.replaceState({}, "", u.pathname + u.search + u.hash);
    }
  } catch {}
}

function loadOfflineQueue() {
  try {
    return JSON.parse(localStorage.getItem("daily_offline_queue") || "[]");
  } catch {
    return [];
  }
}

function saveOfflineQueue(q) {
  localStorage.setItem("daily_offline_queue", JSON.stringify(q));
  updateSyncPill();
}

function loadOfflineSnapshots() {
  try {
    return JSON.parse(localStorage.getItem("daily_offline_snapshots") || "[]");
  } catch {
    return [];
  }
}

function saveOfflineSnapshots(q) {
  localStorage.setItem("daily_offline_snapshots", JSON.stringify(q));
  updateSyncPill();
}

function updateSyncPill() {
  const pill = $("#sync-pill");
  if (!pill) return;
  const total = loadOfflineQueue().length + loadOfflineSnapshots().length;
  if (!navigator.onLine) {
    pill.textContent = total ? `Offline · ${total}` : "Offline";
    pill.classList.remove("hidden");
  } else if (total) {
    pill.textContent = `Sync (${total})`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
}

async function flushOfflineQueue(silent = true) {
  const qEv = loadOfflineQueue();
  const qSn = loadOfflineSnapshots();
  const total = qEv.length + qSn.length;
  if (!total) {
    updateSyncPill();
    return 0;
  }
  try {
    const res = await api("/api/sync", {
      method: "POST",
      body: JSON.stringify({
        device_id: getDeviceId(),
        mutations: { events: qEv, snapshots: qSn },
      }),
    });
    saveOfflineQueue([]);
    saveOfflineSnapshots([]);
    const nApplied = (res.applied.events || 0) + (res.applied.snapshots || 0);
    if (!silent) toast(t("sync_done_n", { n: nApplied || total }));
    return total;
  } catch (err) {
    updateSyncPill();
    if (!silent) toast(t("sync_deferred", { msg: err.message }));
    return 0;
  }
}

function localDateISO(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function localTimeHHMM(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatEventTimeRange(ev) {
  const iso = String(ev && ev.occurred_at ? ev.occurred_at : "");
  const endHHMM = iso.slice(11, 16) || "—";
  const win = Number(ev && ev.window_minutes ? ev.window_minutes : 0);
  if (!win || win <= 0 || (ev && ev.source === "retro")) return endHHMM;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return endHHMM;
  const endDt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const startDt = new Date(endDt.getTime() - win * 60000);
  return `${localTimeHHMM(startDt)}–${endHHMM}`;
}

function shiftDate(iso, deltaDays) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return localDateISO(dt);
}

function fmtNum(v) {
  const n = Number(v || 0);
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}

function habitTapStep(h) {
  const s = Number(h && h.tap_step);
  return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) / 1000 : 1;
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let toastTimer = null;
function toast(msg, opts = {}) {
  const el = $("#toast");
  el.innerHTML = "";
  const span = document.createElement("span");
  span.textContent = msg;
  el.appendChild(span);

  if (opts.undoEventId) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-undo";
    btn.textContent = t("undo");
    btn.addEventListener("click", async () => {
      el.classList.add("hidden");
      try {
        await api(`/api/events/${opts.undoEventId}`, { method: "DELETE" });
        toast(t("undone"));
        if (state.tab === "today") await loadToday();
        if (state.tab === "analysis") await loadAnalysis();
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
    });
    el.appendChild(btn);
  }

  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  const dur = opts.durationMs || (opts.undoEventId ? 5000 : 2600);
  toastTimer = setTimeout(() => el.classList.add("hidden"), dur);
}

function isStandaloneBrowserMode() {
  return !!(window.DailyLocalEngine && window.DailyLocalEngine.isStaticHost());
}

let e2eeDebounceTimer = null;
function scheduleBrowserE2EESync() {
  if (!isStandaloneBrowserMode() || !window.DailyE2EE) return;
  const cfg = window.DailyE2EE.loadCfg();
  if (!cfg.enabled || !cfg.key_b64u) return;
  clearTimeout(e2eeDebounceTimer);
  e2eeDebounceTimer = setTimeout(async () => {
    try {
      await window.DailyE2EE.syncBrowserVault();
    } catch {}
  }, 2500);
}

async function api(url, opts = {}) {
  if (isStandaloneBrowserMode()) {
    const res = window.DailyLocalEngine.request(url, opts);
    const m = (opts.method || "GET").toUpperCase();
    if (m !== "GET") scheduleBrowserE2EESync();
    return res;
  }
  const fullUrl = url.startsWith("http") ? url : `${getServerBase()}${url}`;
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  const tok = getSyncToken();
  if (tok) headers["X-Daily-Token"] = tok;
  const res = await fetch(fullUrl, {
    cache: "no-store",
    ...opts,
    headers,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = j.detail || detail;
    } catch {}
    throw new Error(detail);
  }
  return res.json();
}

// ---- Theme ----
function initTheme() {
  if (localStorage.getItem("daily_theme") === "dark") {
    document.body.classList.add("dark");
  }
  $("#btn-theme").addEventListener("click", () => {
    document.body.classList.toggle("dark");
    localStorage.setItem("daily_theme", document.body.classList.contains("dark") ? "dark" : "light");
    if (routingGraph) routingGraph.refreshTheme();
  });
}

// ---- Tabs ----
function setTab(tab, opts = {}) {
  state.tab = tab;
  $$("[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${tab}`));
  try { window.scrollTo({ top: 0, behavior: "instant" }); } catch { window.scrollTo(0, 0); }
  if (tab === "today") loadToday();
  if (tab === "setup") {
    const prePop = Boolean(opts.editId && (state.habits || []).some((h) => h.id === opts.editId));
    if (prePop) {
      populateHabitForm(opts.editId, { instant: true });
      prefillRoutingFromTodayFocus(opts.editId);
    }
    loadSetup(opts.editId || null, { skipScroll: prePop });
  }
  if (tab === "analysis") {
    loadAnalysis();
    requestAnimationFrame(() => scrollWeekMatrixToLatest($("#week-matrix")));
  }
}

function formatDayHeadline(iso) {
  const todayIso = localDateISO(new Date());
  const yestIso = shiftDate(todayIso, -1);
  const tomIso = shiftDate(todayIso, 1);
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const formatted = dt.toLocaleDateString(getLocale(), { weekday: "short", day: "numeric", month: "short" });
  if (iso === todayIso) return `${t("today")} · ${formatted}`;
  if (iso === yestIso) return `${t("yesterday")} · ${formatted}`;
  if (iso === tomIso) return `${t("tomorrow")} · ${formatted}`;
  return formatted;
}

// ---- TODAY VIEW ----
function syncSortUI() {
  $$("#today-sort-switch [data-sort]").forEach((b) => {
    b.classList.toggle("active", b.dataset.sort === state.sortMode);
  });
}

function loadPatterns(force = false) {
  const dayKey = state.day;
  if (!force && state.patternsPromise && state.patternsDay === dayKey) return state.patternsPromise;
  if (!force && state.patternsDay === dayKey && Date.now() - state.patternsFetchedAt < 60000) {
    return Promise.resolve(state.patterns || []);
  }
  state.patternsDay = dayKey;
  const p = api(`/api/patterns?day=${encodeURIComponent(dayKey)}`)
    .then((res) => {
      const next = Array.isArray(res && res.patterns) ? res.patterns : [];
      const prevSig = JSON.stringify(state.patterns || []);
      const nextSig = JSON.stringify(next);
      state.patterns = next;
      state.patternsFetchedAt = Date.now();
      try {
        localStorage.setItem("daily_patterns_cache", nextSig);
      } catch {}
      if (state.patternsPromise === p) state.patternsPromise = null;
      if (prevSig !== nextSig) {
        if (state.tab === "today" && state.todayData) renderToday(state.todayData);
        if (state.tab === "setup") renderRoutingGraph(0.2);
      }
      return next;
    })
    .catch(() => {
      if (state.patternsPromise === p) state.patternsPromise = null;
      return state.patterns || [];
    });
  state.patternsPromise = p;
  return p;
}

function syncClockDayRollover() {
  const realToday = localDateISO(new Date());
  if (realToday === state.lastKnownToday) return false;
  const wasOnToday = state.day === state.lastKnownToday || state.logWindowHours > 0;
  state.lastKnownToday = realToday;
  if (wasOnToday && state.day !== realToday) {
    state.day = realToday;
    state.logWindowKey = null;
    state.logWindowData = null;
    state.autoLogKey = null;
    state.autoLogData = null;
    return true;
  }
  return false;
}

async function loadToday() {
  syncClockDayRollover();
  const seq = ++state.loadTodaySeq;
  $("#day-picker").value = state.day;
  const lbl = $("#day-title-label");
  if (lbl) lbl.textContent = formatDayHeadline(state.day);
  const goBtn = $("#btn-go-today");
  if (goBtn) goBtn.classList.toggle("hidden", state.day === localDateISO(new Date()));
  syncSortUI();
  try {
    await flushOfflineQueue(true);
    const [data, meta, tkRes] = await Promise.all([
      api(`/api/today?day=${encodeURIComponent(state.day)}`),
      api("/api/habits"),
      api("/api/tasks").catch(() => ({ tasks: state.tasks || [] })),
    ]);
    if (seq !== state.loadTodaySeq) return;
    state.todayData = data;
    state.autoLogKey = null;
    state.autoLogData = null;
    state.logWindowKey = null;
    state.logWindowData = null;
    state.habits = data.habits;
    state.edges = data.active_edges || meta.edges || [];
    state.tasks = (tkRes && tkRes.tasks) || [];
    state.settings = meta.settings || {};
    state.moodGroups = parseMoodGroups(state.settings);
    const savedMg = String(state.settings.active_mood_group || "alltag");
    state.activeMoodGroup = savedMg === "all" || state.moodGroups.some((g) => g.id === savedMg) ? savedMg : (state.moodGroups[0] ? state.moodGroups[0].id : "all");
    state.tags = meta.tags || [];
    localStorage.setItem(`daily_today_cache_${state.day}`, JSON.stringify(data));
    syncNudgeModeUI(state.settings.nudge_mode || "observed");
    renderToday(data);
    loadPatterns();
    if (!qcColorDirty) syncQuickCreateColor();
    if (state.logRange) {
      await loadLogRange(state.logRange.start, state.logRange.end);
    } else if (state.logWindowHours > 0 && state.day === localDateISO(new Date())) {
      await ensureRollingLogWindow(true);
    }
  } catch (err) {
    if (seq !== state.loadTodaySeq) return;
    const cached = localStorage.getItem(`daily_today_cache_${state.day}`);
    if (cached) {
      const data = JSON.parse(cached);
      state.todayData = data;
      state.habits = data.habits || [];
      renderToday(data);
      updateSyncPill();
    } else {
      toast(t("conn_prefix", { msg: err.message }));
    }
  }
}

function kindBadgeText(h) {
  const tMap = habitTargetsMap(h);
  const tKeys = PERIOD_ORDER.filter((p) => tMap[p] !== undefined);
  const per = periodShort(h.target_period || "day");
  if (h.kind === "measure") {
    return h.unit ? `Ø · ${h.unit}` : t("kind_measure");
  }
  if (h.kind === "min") {
    if (tKeys.length > 1) {
      const unitSfx = h.unit && h.unit !== "x" ? ` ${h.unit}` : "";
      return `↑ ≥ ${tKeys.map((p) => `${fmtNum(tMap[p])}${periodCompact(p)}`).join(" · ")}${unitSfx}`;
    }
    if (tKeys.length === 1) {
      const k = tKeys[0];
      return `↑ ≥ ${fmtNum(tMap[k])} ${h.unit}${periodShort(k)}`;
    }
    return h.unit && h.unit !== "x" ? `${t("badge_min_open")} · ${h.unit}${per}` : `${t("badge_min_open")}${per}`;
  }
  if (h.kind === "max") {
    if (tKeys.length > 1) {
      const unitSfx = h.unit && h.unit !== "x" ? ` ${h.unit}` : "";
      return `↓ ≤ ${tKeys.map((p) => `${fmtNum(tMap[p])}${periodCompact(p)}`).join(" · ")}${unitSfx}`;
    }
    if (tKeys.length === 1) {
      const k = tKeys[0];
      return `↓ ≤ ${fmtNum(tMap[k])} ${h.unit}${periodShort(k)}`;
    }
    return h.unit && h.unit !== "x" ? `${t("badge_max_open")} · ${h.unit}${per}` : `${t("badge_max_open")}${per}`;
  }
  return h.unit && h.unit !== "x" ? h.unit : t("kind_neutral");
}

function kindBadgeClass(h) {
  if (h.kind === "measure") return "kind-measure";
  const hasGoal = h.active_target != null || h.target != null || habitTargetKeys(h).length > 0;
  if (hasGoal && h.kind !== "neutral") return h.status || "neutral";
  if (h.kind === "min") return "kind-min";
  if (h.kind === "max") return "kind-max";
  return "neutral";
}

function resolveCardPeriodView(h) {
  const tMap = habitTargetsMap(h);
  const tKeys = PERIOD_ORDER.filter((p) => tMap[p] !== undefined);
  const isMultiTarget = tKeys.length > 1 && (h.kind === "min" || h.kind === "max");
  const savedPer = isMultiTarget ? state.cardPeriodView[h.id] : null;
  const activePer =
    savedPer && tKeys.includes(savedPer)
      ? savedPer
      : h.active_target_period || h.target_period || "day";
  const activeTarget = isMultiTarget
    ? tMap[activePer]
    : h.active_target != null
      ? h.active_target
      : h.target;
  const pEffs = h.period_effectives || {};
  const wStats = h.window_statuses || {};
  const periodEffective = isMultiTarget
    ? pEffs[activePer] != null
      ? pEffs[activePer]
      : activePer === "day"
        ? h.effective
        : 0
    : activePer !== "day" && h.period_effective != null
      ? h.period_effective
      : h.effective;
  const activeStatus = isMultiTarget && wStats[activePer] ? wStats[activePer] : h.status;
  const viewH = isMultiTarget
    ? {
        ...h,
        active_target_period: activePer,
        active_target: activeTarget,
        period_effective: periodEffective,
        status: activeStatus,
      }
    : h;
  return { tMap, tKeys, isMultiTarget, activePer, activeTarget, periodEffective, activeStatus, viewH };
}

function renderTodayKindBadgeHtml(h, view) {
  if (!view.isMultiTarget) {
    return `<span class="badge ${esc(kindBadgeClass(view.viewH))}">${esc(kindBadgeText(h))}</span>`;
  }
  const arrowPrefix = h.kind === "max" ? "↓ ≤ " : "↑ ≥ ";
  const unitSfx = h.unit && h.unit !== "x" ? ` ${esc(h.unit)}` : "";
  const segs = view.tKeys
    .map((p) => {
      const isAct = p === view.activePer;
      return `<span class="badge-per${isAct ? " is-active" : ""}">${esc(`${fmtNum(view.tMap[p])}${periodCompact(p)}`)}</span>`;
    })
    .join(" · ");
  return `<button type="button" class="badge badge-switchable ${esc(kindBadgeClass(view.viewH))}" data-cycle-period="${esc(h.id)}" title="${esc(t("badge_cycle_period_title"))}">${arrowPrefix}${segs}${unitSfx}</button>`;
}

function barPercentAndColor(h) {
  const activeTarget = h.active_target != null ? h.active_target : h.target;
  if (activeTarget == null || h.kind === "neutral" || h.kind === "measure") return null;
  const t = Number(activeTarget);
  const eff = Math.max(0, Number(h.period_effective ?? h.effective));
  if (h.kind === "min") {
    const pct = t > 0 ? Math.min(100, (eff / t) * 100) : 100;
    return { pct, color: eff >= t ? "var(--pos)" : h.color };
  }
  if (t <= 0) {
    return { pct: eff > 0 ? 100 : 0, color: eff > 0 ? "var(--neg)" : "var(--pos)" };
  }
  const pct = Math.min(100, (eff / t) * 100);
  const color = eff > t ? "var(--neg)" : eff >= t * 0.8 ? "var(--warn)" : "var(--pos)";
  return { pct, color };
}

function clearRouteHighlight() {
  $$("#habit-grid .habit-card").forEach((c) => {
    c.classList.remove("route-dim", "route-focus", "route-glow-pos", "route-glow-neg");
  });
}

function applyRouteHighlight(focusId) {
  const rollups = state.edges.filter((e) => e.relation_type === "rollup");
  const related = new Map(); // neighborId -> sign (+1 or -1)
  for (const e of rollups) {
    if (e.source_id === focusId) related.set(e.target_id, e.weight >= 0 ? 1 : -1);
    if (e.target_id === focusId) related.set(e.source_id, e.weight >= 0 ? 1 : -1);
  }
  if (!related.size) return;

  $$("#habit-grid .habit-card").forEach((card) => {
    const cid = card.dataset.id;
    if (cid === focusId) {
      card.classList.add("route-focus");
    } else if (related.has(cid)) {
      card.classList.add(related.get(cid) > 0 ? "route-glow-pos" : "route-glow-neg");
    } else {
      card.classList.add("route-dim");
    }
  });
}

function getConnectedNeighbors(focusId) {
  const rollups = state.edges.filter((e) => e.relation_type === "rollup");
  const out = [];
  const seen = new Set();
  for (const e of rollups) {
    if (e.target_id === focusId && !seen.has(`in:${e.source_id}`)) {
      seen.add(`in:${e.source_id}`);
      out.push({ id: e.source_id, weight: Number(e.weight), dir: "in", isAi: !!e.is_ai });
    }
    if (e.source_id === focusId && !seen.has(`out:${e.target_id}`)) {
      seen.add(`out:${e.target_id}`);
      out.push({ id: e.target_id, weight: Number(e.weight), dir: "out", isAi: !!e.is_ai });
    }
  }
  return out;
}

function formatDurationMin(totalMin) {
  const m = Math.max(1, Math.round(Number(totalMin) || 0));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

function elapsedMinutesSince(iso) {
  if (!iso) return 0;
  const ms = Date.now() - new Date(iso).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60000)) : 1;
}

function habitKindById(habitId) {
  if (!habitId) return "neutral";
  const hit =
    (state.todayData && (state.todayData.habits || []).find((x) => x.id === habitId)) ||
    (state.habits || []).find((x) => x.id === habitId) ||
    (state.archivedHabits || []).find((x) => x.id === habitId);
  return (hit && hit.kind) || "neutral";
}

// Goal-aligned valence for routing edges & contributions:
//   - "min" (Mehr): + helps (green), - hurts (red)
//   - "max" (Weniger): - helps (green, lowers the limit!), + hurts (red, drives limit up!)
//   - "neutral" / "measure": descriptive without good/bad traffic light (teal/accent)
function edgeValenceChipClass(weight, targetKind, isAi = false) {
  if (isAi) return "ai-chip";
  const w = Number(weight || 0);
  if (Math.abs(w) < 1e-9) return "neu-chip";
  if (targetKind === "max") return w < 0 ? "pos-chip" : "neg-chip";
  if (targetKind === "min") return w > 0 ? "pos-chip" : "neg-chip";
  return "neu-chip";
}

function renderHabitCardHtml(h, opts = {}) {
  const view = resolveCardPeriodView(h);
  const bar = barPercentAndColor(view.viewH);
  const neighbors = getConnectedNeighbors(h.id);
  const hasLinks = neighbors.length > 0;
  const isToggled = state.toggledFocus.includes(h.id);
  const isActive = !!(h.active_since && String(h.active_since).trim());
  const activeMins = isActive ? elapsedMinutesSince(h.active_since) : 0;
  const activeDurTxt = isActive ? formatDurationMin(activeMins) : "";
  const hasBlockMode = !!(h.block_minutes && Number(h.block_minutes) > 0) || isActive;
  const activeIdSet = new Set((state.habits || []).map((x) => x.id));

  const aiPrefix = `${t("mode_ai")} `;
  const sortedContribs = [...(h.contributors || [])].sort(
    (a, b) => Math.abs(Number(b.delta || 0)) - Math.abs(Number(a.delta || 0))
  );
  const sortedRoutes = [...(h.routes_to || [])].sort(
    (a, b) => Math.abs(Number(b.weight || 0)) - Math.abs(Number(a.weight || 0))
  );
  const isExpandedAnchor = !!(opts.asAnchor && isToggled);
  const hasBothDirs = sortedContribs.length > 0 && sortedRoutes.length > 0;
  const maxIn = isExpandedAnchor ? sortedContribs.length : hasBothDirs ? 2 : 3;
  const maxOut = isExpandedAnchor ? sortedRoutes.length : hasBothDirs ? 2 : 3;

  const shownContribs = sortedContribs.slice(0, maxIn);
  const hiddenContribs = sortedContribs.slice(maxIn);
  const contribMoreHtml = hiddenContribs.length
    ? `<span class="chip more-chip" title="${esc(
        `${t("flow_in_lbl")}: ` +
          hiddenContribs
            .map((c) => `${c.delta >= 0 ? "+" : ""}${fmtNum(c.delta)} ${c.from_name}`)
            .join(" · ")
      )}">+${hiddenContribs.length}</span>`
    : "";
  const contribHtml = shownContribs.length
    ? shownContribs
        .map((c) => {
          const cls = edgeValenceChipClass(c.delta, h.kind, c.is_ai);
          const pfx = c.is_ai ? aiPrefix : "";
          const viaList = Array.isArray(c.via) && c.via.length ? c.via : [];
          const viaHtml = viaList.length
            ? ` <span class="chip-via">· ${esc(t("flow_via", { name: viaList.join(", ") }))}</span>`
            : "";
          const signVal = `${c.delta >= 0 ? "+" : ""}${fmtNum(c.delta)}`;
          const labelHtml = `${pfx}${signVal} ${esc(c.from_name)}${viaHtml}`;
          const tip = `${t("flow_in_lbl")}: ${signVal} ${c.from_name} · ${t("chip_pull_title", { name: c.from_name })}`;
          if (c.from_id && activeIdSet.has(c.from_id)) {
            return `<button type="button" class="chip chip-jump ${cls}" data-jump-habit="${esc(c.from_id)}" title="${esc(tip)}">${labelHtml}</button>`;
          }
          return `<span class="chip ${cls}" title="${esc(`${t("flow_in_lbl")}: ${signVal} ${c.from_name}`)}">${labelHtml}</span>`;
        })
        .join("") + contribMoreHtml
    : "";

  const shownRoutes = sortedRoutes.slice(0, maxOut);
  const hiddenRoutes = sortedRoutes.slice(maxOut);
  const routesMoreHtml = hiddenRoutes.length
    ? `<span class="chip route-out-chip more-chip" title="${esc(
        `${t("flow_out_lbl")}: ` +
          hiddenRoutes
            .map((r) => `${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)} ${r.target_name}`)
            .join(" · ")
      )}"><span class="chip-dir" aria-hidden="true">→</span>+${hiddenRoutes.length}</span>`
    : "";
  const routesHtml = shownRoutes.length
    ? shownRoutes
        .map((r) => {
          const cls = edgeValenceChipClass(r.weight, habitKindById(r.target_id), r.is_ai);
          const pfx = r.is_ai ? aiPrefix : "";
          const pullTip = t("chip_pull_title", { name: r.target_name });
          const signW = `${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)}`;
          const tipTxt =
            r.is_ai && r.prior_weight != null
              ? `${t("flow_out_lbl")}: Prior ${r.prior_weight >= 0 ? "+" : ""}${fmtNum(r.prior_weight)} → ${t("mode_ai")} ${signW} ${r.target_name} · ${pullTip}`
              : `${t("flow_out_lbl")}: ${signW} ${r.target_name} · ${pullTip}`;
          const labelHtml = `<span class="chip-dir" aria-hidden="true">→</span>${pfx}${signW} ${esc(r.target_name)}`;
          if (r.target_id && activeIdSet.has(r.target_id)) {
            return `<button type="button" class="chip route-out-chip chip-jump ${cls}" data-jump-habit="${esc(r.target_id)}" title="${esc(tipTxt)}">${labelHtml}</button>`;
          }
          return `<span class="chip route-out-chip ${cls}" title="${esc(tipTxt)}">${labelHtml}</span>`;
        })
        .join("") + routesMoreHtml
    : "";

  const routeTargetIds = new Set(sortedRoutes.map((r) => r.target_id));
  const allHabitPatterns = (state.patterns || []).filter(
    (p) => p && p.source_id === h.id && activeIdSet.has(p.target_id) && !routeTargetIds.has(p.target_id)
  );
  const maxPat = isExpandedAnchor ? allHabitPatterns.length : hasBothDirs ? 1 : 2;
  const shownPatterns = allHabitPatterns.slice(0, maxPat);
  const hiddenPatterns = allHabitPatterns.slice(maxPat);
  const patternsMoreHtml = hiddenPatterns.length
    ? `<span class="chip pattern-chip more-chip" title="${esc(
        `${t("flow_pattern_lbl")}: ` +
          hiddenPatterns
            .map((p) => {
              const w = Number(p.delta != null ? p.delta : p.weight || 0);
              return `${w >= 0 ? "↗" : "↘"} ${p.target_name || ""}`;
            })
            .join(" · ")
      )}">~+${hiddenPatterns.length}</span>`
    : "";
  const patternsHtml = shownPatterns.length
    ? shownPatterns
        .map((p) => {
          const w = Number(p.delta != null ? p.delta : p.weight || 0);
          const arrow = w >= 0 ? "↗" : "↘";
          const tKind = habitKindById(p.target_id);
          const patCls =
            (tKind === "max" && w > 0) || (tKind === "min" && w < 0)
              ? "pat-warn"
              : (tKind === "min" && w > 0) || (tKind === "max" && w < 0)
                ? "pat-good"
                : "";
          const winPart =
            p.ai_window && p.ai_window !== "any" ? ` (${windowLabel(p.ai_window)})` : "";
          const tip = t("flow_pattern_tip", {
            src: h.name,
            win: winPart,
            delta: `${w >= 0 ? "+" : ""}${fmtNum(w)}`,
            dst: p.target_name || "",
          });
          return `<button type="button" class="chip pattern-chip chip-jump ${patCls}" data-jump-habit="${esc(p.target_id)}" title="${esc(tip)}">${arrow} ${esc(p.target_name)}</button>`;
        })
        .join("") + patternsMoreHtml
    : "";

  const outStreamHtml = `${routesHtml}${patternsHtml}`;
  const flowRowsHtml =
    contribHtml && outStreamHtml
      ? `${contribHtml}<span class="hc-flow-sep" aria-hidden="true"></span>${outStreamHtml}`
      : `${contribHtml}${outStreamHtml}`;
  const isMeasure = h.kind === "measure";
  const hasTodayMeasure = isMeasure && (h.event_count || 0) > 0;
  const { tMap, tKeys, isMultiTarget, activePer, activeTarget, periodEffective } = view;
  const heroVal = isMultiTarget || activePer !== "day" ? periodEffective : h.effective;
  const heroDisplay = isMeasure ? (hasTodayMeasure ? fmtNum(h.effective) : "—") : fmtNum(heroVal);
  const measureUnitSuffix = h.unit ? ` ${h.unit}` : "";
  const buildMultiSubLine = () => {
    const pEffs = h.period_effectives || {};
    const wStats = h.window_statuses || {};
    const parts = tKeys
      .filter((p) => p !== activePer)
      .map((p) => {
        const val = pEffs[p] != null ? pEffs[p] : p === "day" ? h.effective : 0;
        const st = wStats[p];
        const mark = st === "met" ? " ✓" : st === "exceeded" || st === "warning" ? " !" : "";
        return `${periodTinyLabel(p)}: ${fmtNum(val)}/${fmtNum(tMap[p])}${mark}`;
      });
    if (parts.length === 1 && !tKeys.includes("day") && activePer !== "day") {
      parts.push(t("card_multi_today", { today: fmtNum(h.effective) }));
    }
    return parts.join(" · ");
  };
  const subLine = isMeasure
    ? hasTodayMeasure
      ? h.event_count > 1
        ? t("card_measure_today_avg", { n: h.event_count })
        : t("card_measure_today_one")
      : h.last_value != null
      ? t("card_measure_last", { v: `${fmtNum(h.last_value)}${measureUnitSuffix}` })
      : t("card_measure_empty")
    : isMultiTarget
    ? buildMultiSubLine()
    : activePer !== "day"
    ? t("card_period_sub", { per: periodSub(activePer), today: fmtNum(h.effective) })
    : h.routed !== 0
    ? t("card_direct_routed", { d: fmtNum(h.direct), r: `${h.routed > 0 ? "+" : ""}${fmtNum(h.routed)}` })
    : t("card_times_today", { n: h.event_count });
  const denomHtml = isMeasure
    ? hasTodayMeasure && h.unit
      ? `<span class="hc-denom">${esc(h.unit)}</span>`
      : ""
    : activeTarget != null && h.kind !== "neutral"
    ? `<span class="hc-denom">/ ${fmtNum(activeTarget)}${periodShort(activePer)}</span>`
    : h.unit && h.unit !== "x"
    ? `<span class="hc-denom">${esc(h.unit)}</span>`
    : "";

  const relTag = opts.relBadge || "";
  const caret =
    hasLinks || isToggled
      ? `<span class="toggle-caret" title="${esc(t("card_caret_title"))}">${isToggled ? "▾" : "▸"}</span>`
      : "";
  const extraCls = [
    "is-clickable",
    opts.asAnchor && isToggled ? "is-toggled" : "",
    isActive ? "is-active" : "",
    isMeasure ? "is-measure" : "",
    opts.softDim ? "card-soft-dim" : "",
    opts.doneDim && !opts.softDim ? "card-done-dim" : "",
    opts.synergy ? "card-synergy" : "",
    opts.relGlow || "",
  ]
    .filter(Boolean)
    .join(" ");

  const activePillHtml = isActive
    ? `<span class="active-chip" data-active-since="${esc(h.active_since)}" data-active-id="${esc(h.id)}" title="${esc(t("session_edit_start_title"))}"><span class="active-dot"></span><span data-active-txt="1">${esc(t("active_badge", { dur: activeDurTxt }))}</span></span>`
    : "";
  const openHabitTaskCount = (state.tasks || []).filter((tk) => tk.habit_id === h.id && !tk.done_at && !tk.is_blocked).length;
  const taskPillHtml = openHabitTaskCount > 0
    ? `<button type="button" class="chip task-chip" data-focus-tasks-habit="${esc(h.id)}" title="${esc(t("tasks_title"))}">${esc(openHabitTaskCount === 1 ? t("tk_badge_one") : t("tk_badge_many", { n: openHabitTaskCount }))}</button>`
    : "";

  const sessionBtnHtml =
    hasBlockMode && !isMeasure
      ? isActive
        ? `<button class="btn sm btn-session-on" data-act="toggle-active" data-id="${esc(h.id)}" data-active-btn="${esc(h.active_since)}" title="${esc(t("btn_stop_title", { since: String(h.active_since).slice(11, 16) }))}">■ ${esc(activeDurTxt)}</button>`
        : `<button class="btn sm btn-session" data-act="toggle-active" data-id="${esc(h.id)}" title="${esc(t("btn_start_title", { m: h.block_minutes || 30 }))}">${esc(t("btn_start_session"))}</button>`
      : "";

  const primaryActionHtml = isMeasure
    ? `<form class="hc-measure-form" data-measure-form="${esc(h.id)}">
         <input type="text" inputmode="decimal" class="hc-measure-inp mono" data-measure-input="${esc(h.id)}" value="${h.last_value != null ? esc(String(h.last_value)) : ""}" placeholder="${esc(h.unit ? `${t("measure_input_ph")} ${h.unit}` : t("measure_input_ph"))}" aria-label="${esc(h.name)}" />
         <button type="submit" class="btn sm btn-tap hc-measure-ok">${esc(t("measure_ok_btn"))}</button>
       </form>`
    : `${sessionBtnHtml}
      <button class="btn sm btn-tap" data-act="tap" data-id="${esc(h.id)}">+${fmtNum(habitTapStep(h))}</button>`;

  return `
  <div class="habit-card status-${esc(view.viewH.status)} ${extraCls}" style="--card-accent:${esc(h.color)}" data-id="${esc(h.id)}" data-has-links="${hasLinks ? "1" : "0"}">
    <div class="hc-top">
      <span class="hc-name">${esc(h.name)}${caret}</span>
      <div class="row-inline hc-badges">${activePillHtml}${taskPillHtml}${relTag}${renderTodayKindBadgeHtml(h, view)}</div>
    </div>
    <div class="hc-metrics">
      <span class="hc-val-wrap"><span class="hc-big${isMeasure && !hasTodayMeasure ? " is-empty" : ""}">${heroDisplay}</span>${denomHtml}</span>
      <span class="hc-sub">${esc(subLine)}</span>
    </div>
    ${
      bar
        ? `<div class="bar-track"><div class="bar-fill" style="width:${bar.pct}%;background:${bar.color}"></div></div>`
        : ""
    }
    ${flowRowsHtml ? `<div class="hc-routes">${flowRowsHtml}</div>` : ""}
    <div class="hc-actions">
      ${primaryActionHtml}
      <button class="btn sm btn-subtle" data-act="custom" data-id="${esc(h.id)}" title="${esc(t("card_custom_title"))}">${esc(t("card_custom_btn"))}</button>
      <button class="btn sm btn-subtle icon-btn" data-act="edit" data-id="${esc(h.id)}" title="${esc(t("card_edit_title"))}">⇄</button>
    </div>
  </div>`;
}

function buildDailyLogoSvg(progress = 1) {
  const p = Math.max(0.38, Math.min(1, Number(progress)));
  const mt = 1 - p;
  // Cubic Bezier M 52 134 C 74 126, 104 102, 138 58
  const bx = (mt ** 3) * 52 + 3 * (mt ** 2) * p * 74 + 3 * mt * (p ** 2) * 104 + (p ** 3) * 138;
  const by = (mt ** 3) * 134 + 3 * (mt ** 2) * p * 126 + 3 * mt * (p ** 2) * 102 + (p ** 3) * 58;
  const x = bx.toFixed(1);
  const y = by.toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192" fill="none">` +
    `<path d="M 159.05 121.47 A 68 68 0 1 1 93.63 28.04" stroke="#7c928c" stroke-opacity="0.62" stroke-width="10" stroke-linecap="round"/>` +
    `<path d="M 52 134 C 74 126 104 102 138 58" stroke="#3d8672" stroke-opacity="0.88" stroke-width="12" stroke-linecap="round"/>` +
    `<circle cx="52" cy="134" r="16.5" fill="#d65644" fill-opacity="0.22"/>` +
    `<circle cx="52" cy="134" r="10.2" fill="#d65644"/>` +
    `<circle cx="${x}" cy="${y}" r="28" fill="#368470" fill-opacity="0.24"/>` +
    `<circle cx="${x}" cy="${y}" r="17.5" fill="#368470"/>` +
    `</svg>`;
}

function updateBrandMark(dayData) {
  try {
    const events = (dayData && dayData.events) || [];
    const posCount = events.filter((ev) => Number(ev.amount) > 0).length;
    const progress = posCount <= 0 ? 0.42 : Math.min(1, 0.42 + 0.58 * (1 - Math.exp(-posCount / 1.8)));
    const svg = buildDailyLogoSvg(progress);
    const slot = $("#brand-logo");
    if (slot) slot.innerHTML = svg;
    const fav = $("#dynamic-favicon");
    if (fav) fav.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  } catch {}
}

function renderNoteWithTags(raw) {
  return esc(raw || "").replace(/(^|\s)(#[a-zA-Z0-9äöüÄÖÜß_-]{2,24})/g, '$1<span class="tag-pill">$2</span>');
}

function extractHashTags(raw) {
  const out = [];
  const seen = new Set();
  const re = /(?:^|\s)#([a-zA-Z0-9äöüÄÖÜß_-]{2,24})/g;
  let m;
  while ((m = re.exec(String(raw || ""))) !== null) {
    const low = m[1].toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(low);
    }
  }
  return out;
}

function getMergedKnownTags() {
  const byTag = new Map();
  for (const tg of state.tags || []) {
    if (!tg || !tg.tag) continue;
    const low = String(tg.tag).toLowerCase();
    byTag.set(low, {
      tag: low,
      days: Number(tg.days || 0),
      ai_active: !!tg.ai_active,
      last_day: tg.last_day || "",
      from_tasks: !!tg.from_tasks,
    });
  }
  for (const tk of state.tasks || []) {
    if (!tk || tk.deleted_at || !tk.title) continue;
    const dIso = String(tk.done_at || tk.updated_at || tk.created_at || "").slice(0, 10);
    for (const low of extractHashTags(tk.title)) {
      if (!byTag.has(low)) {
        byTag.set(low, {
          tag: low,
          days: tk.done_at && !tk.habit_id ? 1 : 0,
          ai_active: false,
          last_day: dIso,
          from_tasks: !tk.done_at,
        });
      }
    }
  }
  return Array.from(byTag.values()).sort(
    (a, b) =>
      b.days - a.days ||
      String(b.last_day || "").localeCompare(String(a.last_day || "")) ||
      a.tag.localeCompare(b.tag)
  );
}

function noteHasTag(text, tag) {
  const escaped = String(tag || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\s)#${escaped}(?=\\s|$|[.,;:!?])`, "i").test(String(text || ""));
}

function toggleTagInInput(inputEl, tag) {
  if (!inputEl || !tag) return;
  const val = String(inputEl.value || "");
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|\\s)#${escaped}(?=\\s|$|[.,;:!?])`, "gi");
  if (re.test(val)) {
    inputEl.value = val.replace(re, "$1").replace(/\s{2,}/g, " ").trim();
  } else {
    const trimmed = val.trim();
    inputEl.value = trimmed ? `${trimmed} #${tag}` : `#${tag}`;
  }
  inputEl.focus();
}

function renderTagSuggestChips(containerSel, inputSel) {
  const box = $(containerSel);
  const inp = $(inputSel);
  if (!box || !inp) return;
  const tags = getMergedKnownTags();
  if (!tags.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  const curVal = inp.value || "";
  box.innerHTML = tags
    .slice(0, 10)
    .map((tg) => {
      const sel = noteHasTag(curVal, tg.tag);
      const isTaskOnly = tg.days <= 0;
      const tip = isTaskOnly
        ? t("tag_from_task_tip", { tag: tg.tag })
        : tg.ai_active
        ? t("tag_ai_active_tip", { tag: tg.tag, n: tg.days })
        : t("tag_ai_pending_tip", { tag: tg.tag, n: tg.days });
      const metaBadge = isTaskOnly ? t("tag_task_meta") : `${tg.days}${t("day_short")}`;
      return `<button type="button" class="tag-suggest-chip ${tg.ai_active ? "is-ai" : ""} ${sel ? "selected" : ""}" data-tag-pick="${esc(tg.tag)}" data-tag-input="${esc(inputSel)}" data-tag-box="${esc(containerSel)}" title="${esc(tip)}">#${esc(tg.tag)} <span class="tag-days">${esc(metaBadge)}</span></button>`;
    })
    .join("");
}

// Reusable inline `#tag` autocomplete for natural writing flow (Todos, Mood, Retro, Custom Log, Event Edit)
let _hashAcEl = null;
let _hashAcCtx = null;

function ensureHashAcPopup() {
  if (_hashAcEl) return _hashAcEl;
  const el = document.createElement("div");
  el.id = "hash-tag-ac";
  el.className = "ac-list hash-ac-list hidden";
  el.setAttribute("role", "listbox");
  document.body.appendChild(el);
  el.addEventListener("mousedown", (e) => {
    const item = e.target.closest(".ac-item[data-hash-val]");
    if (!item || !_hashAcCtx) return;
    e.preventDefault();
    applyHashTagCompletion(item.dataset.hashVal);
  });
  _hashAcEl = el;
  return el;
}

function hideHashAcPopup() {
  if (_hashAcEl) {
    _hashAcEl.classList.add("hidden");
    _hashAcEl.innerHTML = "";
  }
  _hashAcCtx = null;
}

function detectActiveHashToken(inputEl) {
  if (!inputEl) return null;
  const val = String(inputEl.value || "");
  const caret = typeof inputEl.selectionStart === "number" ? inputEl.selectionStart : val.length;
  const before = val.slice(0, caret);
  const m = before.match(/(^|\s)#([a-zA-Z0-9äöüÄÖÜß_-]{0,24})$/);
  if (!m) return null;
  const hashStart = caret - m[2].length - 1;
  return { start: hashStart, end: caret, query: m[2] };
}

function applyHashTagCompletion(tag) {
  if (!_hashAcCtx || !tag) return;
  const { inputEl, start, end, boxSel, inpSel } = _hashAcCtx;
  const val = String(inputEl.value || "");
  const after = val.slice(end);
  const needSpace = !after || !/^\s/.test(after);
  const insertion = `#${tag}${needSpace ? " " : ""}`;
  inputEl.value = val.slice(0, start) + insertion + after;
  const nextPos = start + insertion.length;
  inputEl.focus();
  try { inputEl.setSelectionRange(nextPos, nextPos); } catch {}
  hideHashAcPopup();
  if (boxSel && inpSel) renderTagSuggestChips(boxSel, inpSel);
}

function updateHashAcForInput(inputEl, boxSel, inpSel) {
  const tok = detectActiveHashToken(inputEl);
  if (!tok) {
    if (_hashAcCtx && _hashAcCtx.inputEl === inputEl) hideHashAcPopup();
    return;
  }
  const qLow = tok.query.toLowerCase();
  const known = getMergedKnownTags();
  const matches = known
    .filter((tg) => !qLow || tg.tag.includes(qLow))
    .sort((a, b) => {
      const aPfx = qLow && a.tag.startsWith(qLow) ? 0 : 1;
      const bPfx = qLow && b.tag.startsWith(qLow) ? 0 : 1;
      if (aPfx !== bPfx) return aPfx - bPfx;
      return b.days - a.days || a.tag.localeCompare(b.tag);
    })
    .slice(0, 7)
    .map((tg) => ({
      tag: tg.tag,
      isNew: false,
      meta: tg.days > 0 ? `${tg.days}${t("day_short")}` : t("tag_task_meta"),
      aiActive: tg.ai_active,
    }));

  const hasExact = matches.some((m) => m.tag === qLow);
  if (qLow.length >= 2 && !hasExact) {
    matches.push({ tag: qLow, isNew: true, meta: t("tag_new_meta"), aiActive: false });
  }
  if (!matches.length) {
    hideHashAcPopup();
    return;
  }

  const pop = ensureHashAcPopup();
  const activeIdx = matches.length ? 0 : -1;
  _hashAcCtx = { inputEl, start: tok.start, end: tok.end, boxSel, inpSel, items: matches, activeIdx };
  pop.innerHTML = matches
    .map(
      (it, i) => `
      <button type="button" class="ac-item${i === activeIdx ? " is-active" : ""}${it.isNew ? " is-new-tag" : ""}" data-hash-val="${esc(it.tag)}">
        <span class="ac-label mono">${it.isNew ? "+" : ""}#${esc(it.tag)}</span>
        <span class="ac-meta mono">${esc(it.meta)}</span>
      </button>`
    )
    .join("");
  const rect = inputEl.getBoundingClientRect();
  const popW = Math.min(Math.max(210, Math.round(rect.width)), window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - popW - 8));
  const spaceBelow = window.innerHeight - rect.bottom;
  pop.style.width = `${popW}px`;
  pop.style.left = `${Math.round(left)}px`;
  if (spaceBelow >= 170 || spaceBelow >= rect.top) {
    pop.style.top = `${Math.round(rect.bottom + 4)}px`;
    pop.style.bottom = "auto";
  } else {
    pop.style.top = "auto";
    pop.style.bottom = `${Math.round(window.innerHeight - rect.top + 4)}px`;
  }
  pop.classList.remove("hidden");
}

function attachHashTagAutocomplete(inputEl, boxSel, inpSel) {
  if (!inputEl || inputEl.dataset.hashAcBound === "1") return;
  inputEl.dataset.hashAcBound = "1";
  inputEl.addEventListener("input", () => updateHashAcForInput(inputEl, boxSel, inpSel));
  inputEl.addEventListener("click", () => updateHashAcForInput(inputEl, boxSel, inpSel));
  inputEl.addEventListener("blur", () => {
    setTimeout(() => {
      if (_hashAcCtx && _hashAcCtx.inputEl === inputEl) hideHashAcPopup();
    }, 120);
  });
  inputEl.addEventListener("keydown", (e) => {
    if (!_hashAcCtx || _hashAcCtx.inputEl !== inputEl || !_hashAcEl || _hashAcEl.classList.contains("hidden")) return;
    const items = _hashAcCtx.items || [];
    if (!items.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      _hashAcCtx.activeIdx = (_hashAcCtx.activeIdx + 1) % items.length;
      $$("#hash-tag-ac .ac-item").forEach((el, idx) => el.classList.toggle("is-active", idx === _hashAcCtx.activeIdx));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      _hashAcCtx.activeIdx = _hashAcCtx.activeIdx <= 0 ? items.length - 1 : _hashAcCtx.activeIdx - 1;
      $$("#hash-tag-ac .ac-item").forEach((el, idx) => el.classList.toggle("is-active", idx === _hashAcCtx.activeIdx));
    } else if (e.key === "Enter" || e.key === "Tab") {
      const chosen = items[_hashAcCtx.activeIdx >= 0 ? _hashAcCtx.activeIdx : 0];
      if (chosen) {
        e.preventDefault();
        e.stopPropagation();
        applyHashTagCompletion(chosen.tag);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      hideHashAcPopup();
    }
  });
}

function evaluateSelectionFit(habitId, selectedIds, byId) {
  let posHits = 0;
  let negHits = 0;
  let netWeight = 0;
  const rels = [];
  for (const anchorId of selectedIds) {
    if (anchorId === habitId) continue;
    const anchor = byId[anchorId];
    if (!anchor) continue;
    const conns = getConnectedNeighbors(anchorId).filter((r) => r.id === habitId);
    for (const r of conns) {
      // For a "Weniger" (max) anchor, negative edges reduce it (helpful!); for "Mehr"/Neutral, positive edges help!
      const effectiveW = anchor.kind === "max" ? -Number(r.weight || 0) : Number(r.weight || 0);
      if (effectiveW > 0) posHits += 1;
      else if (effectiveW < 0) negHits += 1;
      netWeight += effectiveW;
      rels.push({ ...r, anchorId, anchorName: anchor.name, effectiveW });
    }
  }
  return { posHits, negHits, netWeight, rels };
}

function isHabitDormantNow(h, selectedIds, connectedToSelected, affinityById = null) {
  if (h.active_since) return false;
  if (Number(h.direct || 0) !== 0 || Number(h.routed || 0) !== 0) return false;
  if (selectedIds.includes(h.id) || connectedToSelected.has(h.id)) return false;
  if (affinityById && affinityById[h.id]) return false;
  if (Number(h.days_since_created ?? 0) < 7) return false;
  const tKeys = habitTargetKeys(h);
  if (tKeys.includes("day") || tKeys.includes("24h")) return false;
  const med = h.median_interval_days != null ? Number(h.median_interval_days) : null;
  const sinceLast = h.days_since_last != null ? Number(h.days_since_last) : null;
  // Rare multi-week / multi-month cadence (e.g. Psilocybin every 3-6 months): fold right away until ~72% of cycle elapsed!
  if (med != null && med >= 14 && sinceLast != null && sinceLast < 0.72 * med) return true;
  // Single or sporadic event inactive for >14 days and not yet due
  if (sinceLast != null && sinceLast > 14 && (med == null || sinceLast < 0.72 * med)) return true;
  // Never used and >14 days old without a target
  if ((h.total_events || 0) === 0 && Number(h.days_since_created ?? 0) >= 14 && tKeys.length === 0) return true;
  return false;
}

function isHabitCadenceDue(h) {
  const med = h.median_interval_days != null ? Number(h.median_interval_days) : null;
  const sinceLast = h.days_since_last != null ? Number(h.days_since_last) : null;
  if (med == null || med < 3 || sinceLast == null) return false;
  if (Number(h.direct || 0) > 0 || h.status === "met") return false;
  return sinceLast / med >= 0.72;
}

function isHabitInFocusNow(h, _incomingTargets, selectedIds, connectedToSelected, affinityById = null) {
  if (h.active_since) return true;
  if (selectedIds.includes(h.id) || connectedToSelected.has(h.id)) return true;
  if (affinityById && affinityById[h.id]) return true;
  if (h.kind === "max" && (h.status === "warning" || h.status === "exceeded")) return true;
  const hasTarget = habitTargetKeys(h).length > 0;
  if (h.kind === "min" && hasTarget && h.status !== "met") return true;
  if (h.kind === "measure" && (h.event_count || 0) === 0) return true;
  if (isHabitCadenceDue(h)) return true;
  return false;
}

function isLoggedInCurrentPeakWindow(h) {
  if (!h || !h.last_used_at) return false;
  const todayIso = localDateISO(new Date());
  if (state.day !== todayIso) return false;
  if (String(h.last_used_at).slice(0, 10) !== todayIso) return false;
  const lastMs = new Date(h.last_used_at).getTime();
  if (!Number.isFinite(lastMs)) return false;
  const ageMs = Date.now() - lastMs;
  return ageMs >= -60000 && ageMs <= 3 * 3600000;
}

function computeSmartScore(h, ctx) {
  let score = 0;
  // Tier 1: Running timer & acute limit alerts + active cluster selection synergy
  if (h.active_since) score += 2000;
  const fit = ctx.fitById[h.id];
  if (fit && ctx.selectedIds.length) {
    score += fit.posHits * 220 - fit.negHits * 240 + fit.netWeight * 30;
  }
  const aff = ctx.affinityById && ctx.selectedIds.length ? ctx.affinityById[h.id] : null;
  if (aff) {
    score += 130 + Math.min(110, Math.round(Number(aff.score || 0) * 160));
  }
  const isLimitAlert = h.kind === "max" && (h.status === "warning" || h.status === "exceeded");
  if (h.kind === "max" && h.status === "exceeded") score += 180;
  else if (h.kind === "max" && h.status === "warning") score += 140;

  // Tier 2: Open goals, unmeasured readings, and overdue cadence (fine-sorted by current time-of-day peak)
  const hrFit = Number(h.hour_fit || 0);
  const isGoalMet = h.kind === "min" && h.status === "met";
  const isMeasuredToday = h.kind === "measure" && (h.event_count || 0) > 0;
  const hasAnyTarget = habitTargetKeys(h).length > 0;
  const activePer = h.active_target_period || h.target_period || "day";
  const isOpenTargetGoal = h.kind === "min" && hasAnyTarget && !isGoalMet;
  const peakDoneNow = !isOpenTargetGoal && !isGoalMet && h.kind !== "max" && h.kind !== "measure" && isLoggedInCurrentPeakWindow(h);

  if (isOpenTargetGoal) {
    score += activePer === "day" || activePer === "24h" ? 110 : 85;
    if (h.status === "in_progress") score += 12;
  }
  if (h.kind === "measure") {
    if (!isMeasuredToday) score += 95 + 42 * hrFit;
    else score -= 65; // Already measured today -> rests calmly near the bottom
  }
  const med = h.median_interval_days != null ? Number(h.median_interval_days) : null;
  const sinceLast = h.days_since_last != null ? Number(h.days_since_last) : null;
  if (med != null && med >= 2 && sinceLast != null && Number(h.direct || 0) === 0 && (h.event_count || 0) === 0) {
    const dueRatio = sinceLast / med;
    if (dueRatio >= 0.72) score += 90 * Math.min(1.6, dueRatio);
  }

  // Tier 3: Open activities, timer-ready blocks & time-of-day peak fit (suppressed once goal/peak is already checked off)
  if (h.kind === "min" && h.target == null) {
    score += 30;
  }
  if (h.block_minutes && Number(h.block_minutes) > 0 && h.kind !== "max" && h.kind !== "measure" && !isGoalMet) {
    score += 22;
  }
  if (h.kind !== "measure" && !isGoalMet) {
    if (h.kind === "max") {
      score += 16 * hrFit;
    } else if (peakDoneNow) {
      // Peak just checked off -> step calmly beneath still-open peaks until the next time window
      score -= 24;
    } else {
      score += 42 * hrFit;
    }
  }
  if (ctx.todayNeighborSet.has(h.id) && !isGoalMet && !isMeasuredToday && !peakDoneNow) score += 18;

  // Tier 4: Calmly settle completed goals & healthy (non-alert) Less/Weniger limits below active work
  if (h.kind === "max" && !isLimitAlert) score -= 55;
  if (isGoalMet) score -= 80;
  return score;
}

function renderToday(data) {
  updateBrandMark(data);
  const grid = $("#habit-grid");
  const clustersBox = $("#focus-clusters");
  const dormantBox = $("#dormant-habits-wrap");
  const empty = $("#empty-state");
  const filterBar = $("#today-filter-bar");
  const clearFocusBtn = $("#btn-clear-focus");

  const byId = {};
  data.habits.forEach((h) => { byId[h.id] = h; });
  // Prune any toggled IDs that no longer exist
  state.toggledFocus = state.toggledFocus.filter((id) => !!byId[id]);

  if (data.habits.length >= 2 || (state.tasks || []).some((tk) => !tk.done_at)) {
    filterBar.classList.remove("hidden");
  } else {
    filterBar.classList.add("hidden");
  }

  if (state.toggledFocus.length) {
    clearFocusBtn.classList.remove("hidden");
    $("#focus-count").textContent = String(state.toggledFocus.length);
  } else {
    clearFocusBtn.classList.add("hidden");
  }

  $$("#today-kind-pills [data-fkind]").forEach((p) => p.classList.toggle("active", p.dataset.fkind === state.filterKind));

  const q = state.filterQuery.trim().toLowerCase();
  const kindPillsWrap = $("#today-kind-pills");
  if (kindPillsWrap) kindPillsWrap.classList.toggle("is-search-override", Boolean(q));
  const visible = data.habits.filter((h) => {
    if (!q && state.filterKind !== "all" && state.filterKind !== "focus" && h.kind !== state.filterKind) return false;
    if (q && !h.name.toLowerCase().includes(q) && !String(h.group_name || "").toLowerCase().includes(q)) return false;
    return true;
  });

  // Precompute smart context (selection fit + neighbors of today's logged events)
  const selectedIds = state.toggledFocus;
  const connectedToSelected = new Set();
  const fitById = {};
  for (const h of data.habits) {
    const fit = evaluateSelectionFit(h.id, selectedIds, byId);
    fitById[h.id] = fit;
    if (fit.rels.length) connectedToSelected.add(h.id);
  }
  // Empirical follow-up / co-occurrence affinities for pinned card(s) (lifts matching cards below explicit routing!)
  const affinityById = {};
  const affMap = data.affinities || {};
  for (const anchorId of selectedIds) {
    const anchorName = (byId[anchorId] && byId[anchorId].name) || anchorId;
    for (const m of affMap[anchorId] || []) {
      if (!m || !m.id || selectedIds.includes(m.id) || connectedToSelected.has(m.id) || !byId[m.id]) continue;
      const prev = affinityById[m.id];
      const sc = Number(m.score || 0);
      if (!prev) {
        affinityById[m.id] = { ...m, score: sc, anchorName, hits: 1 };
      } else {
        prev.score = Math.round((prev.score + sc) * 1000) / 1000;
        prev.hits += 1;
        if (m.kind === "after" && prev.kind !== "after") {
          prev.kind = "after";
          prev.count = m.count;
          prev.rate = m.rate;
          prev.anchorName = anchorName;
        }
      }
    }
  }
  const todayNeighborSet = new Set();
  for (const h of data.habits) {
    if (Number(h.direct || 0) > 0) {
      getConnectedNeighbors(h.id).forEach((r) => {
        if (Number(r.weight || 0) > 0) todayNeighborSet.add(r.id);
      });
    }
  }
  const smartCtx = { selectedIds, fitById, affinityById, todayNeighborSet };
  const isSmart = state.sortMode === "smart";

  if (isSmart) {
    visible.sort((a, b) => {
      const diff = computeSmartScore(b, smartCtx) - computeSmartScore(a, smartCtx);
      if (Math.abs(diff) > 0.01) return diff;
      return (a.sort_order ?? 0) - (b.sort_order ?? 0);
    });
  }

  const cardRenderOpts = (h, extra = {}) => {
    const fit = fitById[h.id] || { posHits: 0, negHits: 0, netWeight: 0, rels: [] };
    const isConflict = selectedIds.length > 0 && fit.negHits > 0 && fit.posHits === 0;
    const isLimitAlert = h.kind === "max" && (h.status === "warning" || h.status === "exceeded");
    const isMaxDim = !q && isSmart && h.kind === "max" && !isLimitAlert && !h.active_since && !selectedIds.includes(h.id);
    const isDoneDim =
      !q &&
      isSmart &&
      !h.active_since &&
      !selectedIds.includes(h.id) &&
      ((h.kind === "min" && h.status === "met") || (h.kind === "measure" && (h.event_count || 0) > 0));
    const isSynergy = selectedIds.length >= 2 && fit.posHits >= 2 && fit.negHits === 0;
    let relBadge = extra.relBadge || "";
    const aff = selectedIds.length > 0 ? affinityById[h.id] : null;
    if (!relBadge && isSmart && aff) {
      const pct = Math.round(Number(aff.rate || 0) * 100);
      const tipKey = aff.kind === "after" ? "affinity_after_tip" : "affinity_together_tip";
      const lblKey = aff.kind === "after" ? "affinity_after" : "affinity_together";
      relBadge = `<span class="chip neu-chip" title="${esc(t(tipKey, { n: aff.count, name: aff.anchorName, pct }))}">${esc(t(lblKey))}</span>`;
    } else if (!relBadge && isSmart && isHabitCadenceDue(h)) {
      relBadge = `<span class="chip pos-chip">${esc(t("due_badge", { d: Math.round(Number(h.median_interval_days)) }))}</span>`;
    }
    return {
      ...extra,
      relBadge,
      softDim: extra.softDim !== undefined ? extra.softDim : isConflict || isMaxDim,
      doneDim: extra.doneDim !== undefined ? extra.doneDim : isDoneDim,
      synergy: extra.synergy !== undefined ? extra.synergy : isSynergy,
    };
  };

  if (!data.habits.length) {
    empty.classList.remove("hidden");
    clustersBox.classList.add("hidden");
    clustersBox.innerHTML = "";
    grid.innerHTML = "";
    if (dormantBox) {
      dormantBox.classList.add("hidden");
      dormantBox.innerHTML = "";
    }
  } else {
    empty.classList.add("hidden");

    // Helper: in "Eigene Reihenfolge", render crisp full-width group dividers with a quiet live daily sum whenever > 0
    const renderGroupedGridItems = (items, getHabit, renderItem) => {
      if (!items.length) return "";
      const hasAnyGroup = !isSmart && items.some((it) => {
        const h = getHabit(it);
        return h && String(h.group_name || "").trim() !== "";
      });
      if (!hasAnyGroup) return items.map(renderItem).join("");
      const namedBuckets = new Map();
      const ungrouped = [];
      for (const it of items) {
        const h = getHabit(it);
        const g = h ? String(h.group_name || "").trim() : "";
        if (!g) {
          ungrouped.push(it);
        } else {
          if (!namedBuckets.has(g)) namedBuckets.set(g, []);
          namedBuckets.get(g).push(it);
        }
      }
      const out = [];
      for (const [g, arr] of namedBuckets.entries()) {
        const countable = (data.habits || []).filter(
          (h) => String(h.group_name || "").trim() === g && h.kind !== "measure"
        );
        const groupSum = Math.round(countable.reduce((acc, h) => acc + Math.max(0, Number(h.direct || 0)), 0) * 100) / 100;
        const sumBadge =
          groupSum > 0
            ? `<span class="today-group-sum">${esc(t("card_multi_today", { today: fmtNum(groupSum) }))}</span>`
            : "";
        out.push(
          `<div class="today-group-divider" data-today-group="${esc(g)}"><span class="today-group-title">${esc(g)}</span>${sumBadge}<span class="today-group-line" aria-hidden="true"></span></div>`
        );
        arr.forEach((it) => out.push(renderItem(it)));
      }
      if (ungrouped.length) {
        out.push(
          `<div class="today-group-divider" data-today-group=""><span class="today-group-title">${esc(t("habit_group_ungrouped"))}</span><span class="today-group-line" aria-hidden="true"></span></div>`
        );
        ungrouped.forEach((it) => out.push(renderItem(it)));
      }
      return out.join("");
    };

    // 1. Render toggled focus cluster(s) — unified multi-select synergy compass when >= 2 cards selected!
    const shownInClusters = new Set();
    if (selectedIds.length >= 2) {
      clustersBox.classList.remove("hidden");
      selectedIds.forEach((id) => shownInClusters.add(id));
      const anchorsHtml = selectedIds
        .map((id) => (byId[id] ? renderHabitCardHtml(byId[id], { asAnchor: true }) : ""))
        .join("");
      const candidateIds = Array.from(connectedToSelected).filter((id) => !shownInClusters.has(id) && !!byId[id]);
      candidateIds.forEach((id) => shownInClusters.add(id));
      if (!isSmart) {
        candidateIds.sort((aId, bId) => (byId[aId].sort_order ?? 0) - (byId[bId].sort_order ?? 0));
      } else {
        candidateIds.sort((aId, bId) => {
          const fa = fitById[aId], fb = fitById[bId];
          if (fb.posHits !== fa.posHits) return fb.posHits - fa.posHits;
          if (fa.negHits !== fb.negHits) return fa.negHits - fb.negHits;
          return computeSmartScore(byId[bId], smartCtx) - computeSmartScore(byId[aId], smartCtx);
        });
      }
      const childrenHtml = candidateIds.length
        ? renderGroupedGridItems(candidateIds, (cid) => byId[cid], (cid) => {
            const child = byId[cid];
            const fit = fitById[cid];
            const badges = [];
            if (fit.posHits >= 2 && fit.negHits === 0) {
              badges.push(`<span class="chip pos-chip">${esc(t("synergy_badge", { k: fit.posHits, n: selectedIds.length }))}</span>`);
            } else {
              fit.rels.slice(0, 2).forEach((r) => {
                const cls = r.isAi ? "ai-chip" : r.effectiveW >= 0 ? "pos-chip" : "neg-chip";
                const arrowTxt =
                  r.dir === "in"
                    ? `${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)} → ${r.anchorName}`
                    : `${r.anchorName} → ${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)}`;
                badges.push(`<span class="chip ${cls}">${r.isAi ? `${t("mode_ai")} ` : ""}${esc(arrowTxt)}</span>`);
              });
            }
            return renderHabitCardHtml(child, cardRenderOpts(child, { relBadge: badges.join("") }));
          })
        : `<div class="muted sm-text">${esc(t("no_connected"))}</div>`;

      clustersBox.innerHTML = candidateIds.length
        ? `
      <div class="focus-cluster">
        <div class="focus-anchors-row">${anchorsHtml}</div>
        <div class="focus-children">
          <div class="focus-children-head">
            <span>${esc(t("multi_connected_head", { n: candidateIds.length }))}</span>
          </div>
          <div class="focus-children-grid">${childrenHtml}</div>
        </div>
      </div>`
        : `
      <div class="focus-cluster focus-cluster-solo">
        <div class="focus-anchors-row">${anchorsHtml}</div>
      </div>`;
    } else if (selectedIds.length === 1) {
      const anchorId = selectedIds[0];
      const anchor = byId[anchorId];
      if (anchor) {
        clustersBox.classList.remove("hidden");
        shownInClusters.add(anchorId);
        const rels = getConnectedNeighbors(anchorId).filter((r) => !!byId[r.id]);
        rels.forEach((r) => shownInClusters.add(r.id));
        if (!isSmart) {
          rels.sort((a, b) => (byId[a.id].sort_order ?? 0) - (byId[b.id].sort_order ?? 0));
        } else {
          rels.sort((a, b) => {
            const wa = anchor.kind === "max" ? -a.weight : a.weight;
            const wb = anchor.kind === "max" ? -b.weight : b.weight;
            if ((wb > 0) !== (wa > 0)) return wb > 0 ? 1 : -1;
            return computeSmartScore(byId[b.id], smartCtx) - computeSmartScore(byId[a.id], smartCtx);
          });
        }
        const renderFocusRelCard = (r) => {
          const child = byId[r.id];
          const effW = anchor.kind === "max" ? -r.weight : r.weight;
          const cls = r.isAi ? "ai-chip" : effW >= 0 ? "pos-chip" : "neg-chip";
          const arrowTxt =
            r.dir === "in"
              ? `${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)} → ${anchor.name}`
              : `${anchor.name} → ${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)}`;
          const badge = `<span class="chip ${cls}">${r.isAi ? `${t("mode_ai")} ` : ""}${esc(arrowTxt)}</span>`;
          return renderHabitCardHtml(child, cardRenderOpts(child, { relBadge: badge }));
        };
        const inRels = rels.filter((r) => r.dir === "in");
        const outRels = rels.filter((r) => r.dir === "out");
        const sections = [];
        if (inRels.length) {
          sections.push(`
          <div class="focus-dir-group">
            <div class="focus-children-head">
              <span>${esc(t("connected_in_head", { name: anchor.name, n: inRels.length }))}</span>
            </div>
            <div class="focus-children-grid">${renderGroupedGridItems(inRels, (r) => byId[r.id], renderFocusRelCard)}</div>
          </div>`);
        }
        if (outRels.length) {
          sections.push(`
          <div class="focus-dir-group">
            <div class="focus-children-head">
              <span>${esc(t("connected_out_head", { name: anchor.name, n: outRels.length }))}</span>
            </div>
            <div class="focus-children-grid">${renderGroupedGridItems(outRels, (r) => byId[r.id], renderFocusRelCard)}</div>
          </div>`);
        }
        const childrenBodyHtml = sections.length
          ? sections.join("")
          : `<div class="muted sm-text">${esc(t("no_connected"))}</div>`;

        clustersBox.innerHTML = sections.length
          ? `
        <div class="focus-cluster">
          <div class="focus-anchor-wrap">${renderHabitCardHtml(anchor, { asAnchor: true })}</div>
          <div class="focus-children">${childrenBodyHtml}</div>
        </div>`
          : `
        <div class="focus-cluster focus-cluster-solo">
          <div class="focus-anchor-wrap">${renderHabitCardHtml(anchor, { asAnchor: true })}</div>
        </div>`;
      }
    } else {
      clustersBox.classList.add("hidden");
      clustersBox.innerHTML = "";
    }

    // 2. Render remaining habits in regular grid (+ fold non-focus cards in "Fokus" or rare/dormant cards in "Jetzt"!)
    const rest = selectedIds.length
      ? visible.filter((h) => !shownInClusters.has(h.id))
      : visible;

    let activeRest = rest;
    let dormantRest = [];
    const isFocusFilter = state.filterKind === "focus" && !q;
    if (isFocusFilter) {
      const incomingTargets = new Set(
        (state.edges || []).filter((e) => e.relation_type === "rollup").map((e) => e.target_id)
      );
      activeRest = [];
      for (const h of rest) {
        if (isHabitInFocusNow(h, incomingTargets, selectedIds, connectedToSelected, affinityById)) activeRest.push(h);
        else dormantRest.push(h);
      }
      if (!activeRest.length && !shownInClusters.size && dormantRest.length) {
        activeRest = dormantRest;
        dormantRest = [];
      }
    } else if (isSmart && !q && state.filterKind === "all") {
      activeRest = [];
      for (const h of rest) {
        if (isHabitDormantNow(h, selectedIds, connectedToSelected, affinityById)) dormantRest.push(h);
        else activeRest.push(h);
      }
      if (!activeRest.length && !shownInClusters.size && dormantRest.length) {
        activeRest = dormantRest;
        dormantRest = [];
      }
    }

    if (!visible.length) {
      grid.innerHTML = `<div class="muted sm-text" style="padding:12px 2px;">${esc(t("no_filter_match"))}</div>`;
    } else {
      grid.innerHTML = renderGroupedGridItems(activeRest, (h) => h, (h) => renderHabitCardHtml(h, cardRenderOpts(h)));
    }

    if (dormantBox) {
      if (dormantRest.length) {
        dormantBox.classList.remove("hidden");
        const showKey = isFocusFilter ? "focus_show_rest" : "dormant_show";
        const hideKey = isFocusFilter ? "focus_hide_rest" : "dormant_hide";
        const btnLbl = state.showDormantToday
          ? t(hideKey, { n: dormantRest.length })
          : t(showKey, { n: dormantRest.length });
        const expandedHtml = state.showDormantToday
          ? `<div class="habit-grid">${renderGroupedGridItems(dormantRest, (h) => h, (h) => renderHabitCardHtml(h, cardRenderOpts(h, { softDim: true })))}</div>`
          : "";
        dormantBox.innerHTML = `
          <div class="dormant-toggle-row">
            <button type="button" class="btn ghost sm" data-toggle-dormant="1">${esc(btnLbl)}</button>
          </div>
          ${expandedHtml}`;
      } else {
        dormantBox.classList.add("hidden");
        dormantBox.innerHTML = "";
      }
    }
  }

  // Habit-coupled one-off notes ("Offene Zettel")
  renderTasksPanel();

  // Day log (events + Momentaufnahmen interleaved chronologically — auto-expands to 30d when pinning or searching!)
  renderActiveLogTimeline(data);
}

function formatTaskDueBadge(dueIso) {
  if (!dueIso) return "";
  const todayIso = localDateISO(new Date());
  const d0 = new Date(`${todayIso}T00:00:00`);
  const d1 = new Date(`${dueIso}T00:00:00`);
  const daysLeft = Math.round((d1.getTime() - d0.getTime()) / 86400000);
  if (!Number.isFinite(daysLeft)) return "";
  let lbl = "";
  let cls = "tk-due-pill";
  if (daysLeft < 0) {
    lbl = t("tk_due_over", { n: Math.abs(daysLeft) });
    cls += " is-urgent";
  } else if (daysLeft === 0) {
    lbl = t("tk_due_today");
    cls += " is-urgent";
  } else if (daysLeft === 1) {
    lbl = t("tk_due_tomorrow");
    cls += " is-soon";
  } else if (daysLeft <= 3) {
    lbl = t("tk_due_in", { n: daysLeft });
    cls += " is-soon";
  } else {
    lbl = fmtShortDay(dueIso);
  }
  return `<span class="${cls} mono">${esc(lbl)}</span>`;
}

function syncTaskQuickFormChrome() {
  const isEditing = Boolean(state.editingTaskId);
  const form = $("#task-quick-form");
  if (form) form.classList.toggle("is-editing", isEditing);
  const titleInp = $("#tk-title");
  if (titleInp) titleInp.placeholder = isEditing ? t("tk_edit_ph") : t("tk_title_ph");
  const subBtn = $("#tk-submit-btn");
  if (subBtn) subBtn.textContent = isEditing ? t("tk_save_btn") : t("tk_add_btn");
  const cancelBtn = $("#tk-edit-cancel");
  if (cancelBtn) cancelBtn.classList.toggle("hidden", !isEditing);
}

function resetTaskQuickForm() {
  state.editingTaskId = null;
  const titleInp = $("#tk-title");
  if (titleInp) titleInp.value = "";
  const habSel = $("#tk-habit");
  if (habSel) {
    const defaultHab = state.taskFilterHabitId && state.taskFilterHabitId !== "__none__" ? state.taskFilterHabitId : "";
    habSel.value = (state.habits || []).some((h) => h.id === defaultHab) ? defaultHab : "";
  }
  const prioBtn = $("#tk-prio-btn");
  if (prioBtn) {
    prioBtn.dataset.active = "0";
    prioBtn.classList.remove("active");
  }
  const dueInp = $("#tk-due");
  if (dueInp) dueInp.value = "";
  const blkSel = $("#tk-blocker");
  if (blkSel) blkSel.value = "";
  syncTaskQuickFormChrome();
}

function selectTaskForEdit(tid) {
  if (state.editingTaskId === tid) {
    resetTaskQuickForm();
    renderTasksPanel();
    return;
  }
  const tk = (state.tasks || []).find((x) => x.id === tid && !x.done_at);
  if (!tk) return;
  state.editingTaskId = tk.id;
  state.addingPrereqForTaskId = null;
  renderTasksPanel();
  const titleInp = $("#tk-title");
  if (titleInp) titleInp.value = tk.title || "";
  const habSel = $("#tk-habit");
  if (habSel) habSel.value = tk.habit_id || "";
  const prioBtn = $("#tk-prio-btn");
  if (prioBtn) {
    const on = tk.priority ? "1" : "0";
    prioBtn.dataset.active = on;
    prioBtn.classList.toggle("active", on === "1");
  }
  const dueInp = $("#tk-due");
  if (dueInp) dueInp.value = tk.due_date || "";
  const blkSel = $("#tk-blocker");
  if (blkSel) blkSel.value = tk.blocked_by_task_id || "";
  syncTaskQuickFormChrome();
  if (titleInp) {
    titleInp.focus();
    titleInp.setSelectionRange(titleInp.value.length, titleInp.value.length);
  }
  const form = $("#task-quick-form");
  if (form && typeof form.scrollIntoView === "function") {
    form.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function renderTasksPanel() {
  const panel = $("#tasks-panel");
  if (!panel) return;
  const allTasks = state.tasks || [];
  const openTasks = allTasks.filter((tk) => !tk.done_at);

  if (state.editingTaskId && !openTasks.some((tk) => tk.id === state.editingTaskId)) {
    resetTaskQuickForm();
  }

  // Populate habit dropdown & blocker dropdown
  const habSel = $("#tk-habit");
  if (habSel) {
    const prevHab = state.editingTaskId
      ? habSel.value || ""
      : state.taskFilterHabitId && state.taskFilterHabitId !== "__none__"
      ? state.taskFilterHabitId
      : habSel.value || "";
    const newHabLbl = state.lang === "en" ? "+ Create new habit…" : "+ Neues Habit anlegen…";
    habSel.innerHTML =
      `<option value="">${esc(t("tk_no_habit"))}</option>` +
      (state.habits || []).map((h) => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join("") +
      `<option value="__new__">${esc(newHabLbl)}</option>`;
    if (prevHab && (state.habits || []).some((h) => h.id === prevHab)) habSel.value = prevHab;
  }
  const blkSel = $("#tk-blocker");
  if (blkSel) {
    const prevBlk = blkSel.value || "";
    const blockerCandidates = openTasks.filter((tk) => tk.id !== state.editingTaskId);
    if (blockerCandidates.length) {
      blkSel.classList.remove("hidden");
      blkSel.innerHTML =
        `<option value="">${esc(t("tk_no_blocker"))}</option>` +
        blockerCandidates.map((tk) => `<option value="${esc(tk.id)}">${esc(tk.title.slice(0, 44))}</option>`).join("");
      if (prevBlk && blockerCandidates.some((tk) => tk.id === prevBlk)) blkSel.value = prevBlk;
    } else {
      blkSel.classList.add("hidden");
      blkSel.value = "";
    }
  }
  syncTaskQuickFormChrome();

  const q = String(state.filterQuery || "").trim().toLowerCase();

  // Quick 1-tap Habit filter pills right inside Offene Zettel (only shown when tasks span multiple buckets or >= 3 open!)
  const pillsWrap = $("#tasks-habit-pills");
  if (pillsWrap) {
    pillsWrap.classList.toggle("is-search-override", Boolean(q));
    const countsByBucket = new Map();
    for (const tk of openTasks) {
      const k = tk.habit_id || "__none__";
      countsByBucket.set(k, (countsByBucket.get(k) || 0) + 1);
    }
    if (openTasks.length >= 2 && countsByBucket.size >= 2) {
      pillsWrap.classList.remove("hidden");
      const allActive = !state.taskFilterHabitId;
      const pillHtmls = [
        `<button type="button" class="pill tk-pill ${allActive ? "active" : ""}" data-tk-pill="">Alle <span class="mono">${openTasks.length}</span></button>`,
      ];
      for (const [k, cnt] of countsByBucket.entries()) {
        if (k === "__none__") {
          pillHtmls.push(`<button type="button" class="pill tk-pill ${state.taskFilterHabitId === "__none__" ? "active" : ""}" data-tk-pill="__none__">${esc(t("tk_no_habit"))} <span class="mono">${cnt}</span></button>`);
        } else {
          const h = (state.habits || []).find((x) => x.id === k);
          if (!h) continue;
          pillHtmls.push(`<button type="button" class="pill tk-pill ${state.taskFilterHabitId === k ? "active" : ""}" data-tk-pill="${esc(k)}"><span class="tk-dot" style="background:${esc(h.color)}"></span>${esc(h.name)} <span class="mono">${cnt}</span></button>`);
        }
      }
      pillsWrap.innerHTML = pillHtmls.join("");
    } else {
      pillsWrap.classList.add("hidden");
      pillsWrap.innerHTML = "";
    }
  }

  // Optional habit filter chip
  const fChip = $("#tasks-filter-chip");
  const filterIsNone = state.taskFilterHabitId === "__none__";
  const filterHab = !filterIsNone && state.taskFilterHabitId ? (state.habits || []).find((h) => h.id === state.taskFilterHabitId) : null;
  if (fChip) {
    fChip.classList.toggle("is-search-override", Boolean(q));
    if (filterHab) {
      fChip.classList.remove("hidden");
      fChip.innerHTML = `<span class="tk-dot" style="background:${esc(filterHab.color)}"></span>${esc(filterHab.name)} <button type="button" class="tk-chip-x" id="btn-clear-task-filter" title="${esc(t("tk_filter_clear"))}">×</button>`;
    } else if (filterIsNone) {
      fChip.classList.remove("hidden");
      fChip.innerHTML = `${esc(t("tk_no_habit"))} <button type="button" class="tk-chip-x" id="btn-clear-task-filter" title="${esc(t("tk_filter_clear"))}">×</button>`;
    } else {
      fChip.classList.add("hidden");
      fChip.innerHTML = "";
    }
  }

  const habGroupById = {};
  for (const h of state.habits || []) {
    if (h && h.id && h.group_name) habGroupById[h.id] = String(h.group_name).toLowerCase();
  }
  const matchesTaskQuery = (tk) => {
    if (!q) return true;
    return (
      String(tk.title || "").toLowerCase().includes(q) ||
      String(tk.habit_name || "").toLowerCase().includes(q) ||
      String(habGroupById[tk.habit_id] || "").includes(q) ||
      String(tk.notes || "").toLowerCase().includes(q) ||
      String(tk.blocker_title || "").toLowerCase().includes(q)
    );
  };

  const scopedBase = q
    ? allTasks
    : filterIsNone
    ? allTasks.filter((tk) => !tk.habit_id)
    : filterHab
    ? allTasks.filter((tk) => tk.habit_id === filterHab.id)
    : allTasks;
  const scoped = q ? scopedBase.filter(matchesTaskQuery) : scopedBase;
  const actionable = scoped.filter((tk) => !tk.done_at && !tk.is_blocked);
  const blocked = scoped.filter((tk) => !tk.done_at && tk.is_blocked);
  const cutoffMs = Date.now() - 7 * 86400000;
  const recentDone = scoped
    .filter((tk) => tk.done_at && new Date(tk.done_at).getTime() >= cutoffMs)
    .sort((a, b) => String(b.done_at).localeCompare(String(a.done_at)))
    .slice(0, 12);

  const countEl = $("#tasks-count");
  if (countEl) {
    const openN = actionable.length + blocked.length;
    countEl.textContent = openN ? `(${actionable.length}${blocked.length ? ` + ${blocked.length}` : ""})` : "";
  }

  const MAX_COMPACT = 5;
  const visibleActionable = state.showAllTasks || Boolean(q) || actionable.length <= MAX_COMPACT ? actionable : actionable.slice(0, MAX_COMPACT);
  const hiddenMoreN = actionable.length - visibleActionable.length;

  const actList = $("#tasks-actionable-list");
  if (actList) {
    if (!actionable.length && !blocked.length) {
      actList.innerHTML = `<div class="muted sm-text tk-empty">${esc(q ? t("tasks_no_match") : t("tasks_empty"))}</div>`;
    } else if (!actionable.length) {
      actList.innerHTML = "";
    } else {
      actList.innerHTML = visibleActionable
        .map((tk) => {
          const habPill = tk.habit_name
            ? `<button type="button" class="tk-hab-pill" data-tk-filter-hab="${esc(tk.habit_id)}" style="--tk-col:${esc(tk.habit_color || "var(--accent)")}"><span class="tk-dot" style="background:${esc(tk.habit_color || "var(--accent)")}"></span>${esc(tk.habit_name)}</button>`
            : "";
          const prioBadge = tk.priority ? `<span class="tk-prio-tag mono">↑</span>` : "";
          const dueBadge = formatTaskDueBadge(tk.due_date);
          const blocksBadge = tk.blocks_count ? `<span class="tk-blocks-pill mono" title="${esc(t("tk_blocks_n", { n: tk.blocks_count }))}">↳ ${esc(t("tk_blocks_n", { n: tk.blocks_count }))}</span>` : "";
          const prereqOpen = state.addingPrereqForTaskId === tk.id;
          const isEditing = state.editingTaskId === tk.id;
          const prereqFormHtml = prereqOpen
            ? `<form class="tk-prereq-form" data-tk-prereq-form="${esc(tk.id)}">
                 <input type="text" class="tk-prereq-inp" placeholder="${esc(t("tk_add_prereq_ph"))}" required />
                 <button type="submit" class="btn primary sm">+</button>
                 <button type="button" class="btn ghost sm" data-tk-prereq-cancel="1">×</button>
               </form>`
            : "";
          return `
            <div class="task-row ${tk.priority ? "is-priority" : ""} ${isEditing ? "is-editing" : ""}" data-task-id="${esc(tk.id)}" data-tk-editable="1">
              <div class="task-row-main">
                <button type="button" class="tk-check" data-tk-complete="${esc(tk.id)}" aria-label="Abhaken" title="Abhaken${tk.habit_name ? ` (+1 ${esc(tk.habit_name)})` : ""}"></button>
                <span class="tk-title" data-tk-select="${esc(tk.id)}" role="button" tabindex="0" title="${esc(t("tk_select_edit_title"))}">${renderNoteWithTags(tk.title)}</span>
                <div class="tk-meta">${prioBadge}${dueBadge}${blocksBadge}${habPill}</div>
                <div class="tk-actions">
                  <button type="button" class="tk-act-btn" data-tk-prereq-toggle="${esc(tk.id)}" title="${esc(t("tk_add_prereq_btn"))}">↳</button>
                  <button type="button" class="tk-act-btn ${tk.priority ? "is-on" : ""}" data-tk-toggle-prio="${esc(tk.id)}" title="${esc(t("tk_prio_title"))}">↑</button>
                  <button type="button" class="tk-act-btn is-del" data-tk-del="${esc(tk.id)}" title="Entfernen">×</button>
                </div>
              </div>
              ${prereqFormHtml}
            </div>`;
        })
        .join("");
    }
  }

  const moreWrap = $("#tasks-more-wrap");
  if (moreWrap) {
    if (hiddenMoreN > 0 || (state.showAllTasks && actionable.length > MAX_COMPACT)) {
      moreWrap.classList.remove("hidden");
      moreWrap.innerHTML = `<button type="button" class="btn ghost sm" data-tk-toggle-more="1">${hiddenMoreN > 0 ? `+ ${hiddenMoreN} weitere Zettel anzeigen` : "Kompakt anzeigen"}</button>`;
    } else {
      moreWrap.classList.add("hidden");
      moreWrap.innerHTML = "";
    }
  }

  const blkDet = $("#tasks-blocked-details");
  const blkCnt = $("#tasks-blocked-count");
  const blkList = $("#tasks-blocked-list");
  if (blkDet && blkList) {
    if (blocked.length) {
      blkDet.classList.remove("hidden");
      if (q) blkDet.open = true;
      if (blkCnt) blkCnt.textContent = `(${blocked.length})`;
      blkList.innerHTML = blocked
        .map((tk) => {
          const habPill = tk.habit_name
            ? `<button type="button" class="tk-hab-pill" data-tk-filter-hab="${esc(tk.habit_id)}" style="--tk-col:${esc(tk.habit_color || "var(--accent)")}"><span class="tk-dot" style="background:${esc(tk.habit_color || "var(--accent)")}"></span>${esc(tk.habit_name)}</button>`
            : "";
          const dueBadge = formatTaskDueBadge(tk.due_date);
          const isEditing = state.editingTaskId === tk.id;
          return `
            <div class="task-row is-blocked ${isEditing ? "is-editing" : ""}" data-task-id="${esc(tk.id)}" data-tk-editable="1">
              <div class="task-row-main">
                <span class="tk-lock" aria-hidden="true">◷</span>
                <span class="tk-title" data-tk-select="${esc(tk.id)}" role="button" tabindex="0" title="${esc(t("tk_select_edit_title"))}">${renderNoteWithTags(tk.title)}</span>
                <span class="tk-wait-tag muted sm-text">${esc(t("tk_wait_prefix"))} <strong>${esc(tk.blocker_title || "…")}</strong></span>
                <div class="tk-meta">${dueBadge}${habPill}</div>
                <div class="tk-actions">
                  <button type="button" class="tk-act-btn" data-tk-unblock="${esc(tk.id)}" title="Abhängigkeit lösen">✕↳</button>
                  <button type="button" class="tk-act-btn is-del" data-tk-del="${esc(tk.id)}" title="Entfernen">×</button>
                </div>
              </div>
            </div>`;
        })
        .join("");
    } else {
      blkDet.classList.add("hidden");
      blkList.innerHTML = "";
    }
  }

  const doneDet = $("#tasks-done-details");
  const doneCnt = $("#tasks-done-count");
  const doneList = $("#tasks-done-list");
  if (doneDet && doneList) {
    if (recentDone.length) {
      doneDet.classList.remove("hidden");
      if (doneCnt) doneCnt.textContent = `(${recentDone.length})`;
      doneList.innerHTML = recentDone
        .map(
          (tk) => `
          <div class="task-row is-done" data-task-id="${esc(tk.id)}">
            <div class="task-row-main">
              <span class="tk-done-mark" aria-hidden="true">✓</span>
              <span class="tk-title">${renderNoteWithTags(tk.title)}</span>
              ${tk.habit_name ? `<span class="tk-hab-pill" style="--tk-col:${esc(tk.habit_color || "var(--accent)")}">${esc(tk.habit_name)}</span>` : ""}
              <div class="tk-actions">
                <button type="button" class="tk-act-btn" data-tk-reopen="${esc(tk.id)}" title="Wieder öffnen">↺</button>
                <button type="button" class="tk-act-btn is-del" data-tk-del="${esc(tk.id)}" title="Entfernen">×</button>
              </div>
            </div>
          </div>`
        )
        .join("");
    } else {
      doneDet.classList.add("hidden");
      doneList.innerHTML = "";
    }
  }
  renderTagSuggestChips("#tk-tag-chips", "#tk-title");
}

function fmtShortDay(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dt.toLocaleDateString(getLocale(), { day: "2-digit", month: "2-digit" });
}

async function ensureAnalysisBoard(force = false) {
  if (!force && state.analysisBoard) return state.analysisBoard;
  if (!force && state.analysisBoardPromise) return state.analysisBoardPromise;
  const p = api("/api/analysis?days=30")
    .then((board) => {
      state.analysisBoard = board;
      if (state.analysisBoardPromise === p) state.analysisBoardPromise = null;
      return board;
    })
    .catch((err) => {
      if (state.analysisBoardPromise === p) state.analysisBoardPromise = null;
      throw err;
    });
  state.analysisBoardPromise = p;
  return p;
}

function renderHabitCounterfactualHtml(habitId, habitName, dimsById) {
  if (!state.analysisBoard) return "";
  const cfMap = state.analysisBoard.habit_counterfactuals || {};
  const info = cfMap[habitId];
  const wDays = info ? Number(info.days_with || 0) : 0;
  const woDays = info ? Number(info.days_without || 0) : 0;

  let effects = Array.isArray(info?.effects) ? [...info.effects] : [];
  if (!info) {
    const aiAssump = (state.analysisBoard.ai?.assumptions || []).filter((a) => a.source_id === habitId);
    const disc = (state.analysisBoard.discovered || []).filter((d) => d.source_id === habitId);
    effects = [
      ...aiAssump.map((a) => ({
        target_id: a.target_id,
        target_name: a.target_name,
        is_state_target: !!a.is_state_target,
        context_window: a.context_window || "any",
        avg_with: a.avg_with,
        avg_without: a.avg_without,
        delta: a.predicted_delta,
        days_with: a.days_with,
        days_without: a.days_without,
        source_kind: "ai",
      })),
      ...disc.map((d) => ({
        target_id: d.target_id,
        target_name: d.target_name,
        is_state_target: false,
        context_window: d.context_window || "any",
        avg_with: d.avg_with,
        avg_without: d.avg_without,
        delta: d.delta,
        days_with: d.days_with,
        days_without: d.days_without,
        source_kind: "empirical",
      })),
    ];
  }

  const seen = new Set();
  effects.sort((a, b) => {
    const aScore = Math.abs(Number(a.delta || 0)) * (a.is_state_target ? 1.3 : 1.0);
    const bScore = Math.abs(Number(b.delta || 0)) * (b.is_state_target ? 1.3 : 1.0);
    return bScore - aScore;
  });
  const picked = [];
  for (const ef of effects) {
    const key = String(ef.target_id || ef.target_name);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(ef);
    if (picked.length >= 4) break;
  }

  if (!picked.length) {
    if (wDays < 2 || woDays < 2) {
      return `<div class="muted sm-text">${esc(t("log_cf_collecting", { w: wDays, wo: woDays, name: habitName }))}</div>`;
    }
    return `<div class="muted sm-text">${esc(t("log_cf_neutral", { w: wDays, wo: woDays, name: habitName }))}</div>`;
  }

  return picked
    .map((ef) => {
      const delta = Number(ef.delta || 0);
      const sign = delta >= 0 ? "+" : "";
      const isAi = ef.source_kind === "ai";
      const chipCls = ef.is_state_target
        ? isAi ? "ai-chip" : delta >= 0 ? "pos-chip" : "neg-chip"
        : edgeValenceChipClass(delta, habitKindById(ef.target_id), isAi);
      const targetLabel = ef.is_state_target
        ? dimName(
            (dimsById && dimsById[String(ef.target_id || "").replace(/^state:/, "")]) || {
              id: String(ef.target_id || "").replace(/^state:/, ""),
              name: ef.target_name,
            }
          )
        : ef.target_name;
      const winSuffix =
        ef.context_window && ef.context_window !== "any" ? ` (${windowLabel(ef.context_window)})` : "";
      const tagBadge = ef.is_state_target
        ? `<span class="ev-cf-tag">${esc(t("log_cf_badge_mood"))}</span>`
        : isAi
        ? `<span class="ev-cf-tag">${esc(t("log_cf_badge_ai"))}</span>`
        : "";
      const statsStr =
        ef.avg_with != null && ef.avg_without != null
          ? t("log_cf_stats", { w: fmtNum(ef.avg_with), wo: fmtNum(ef.avg_without) })
          : "";
      const nStr =
        ef.days_with != null && ef.days_without != null
          ? t("log_cf_days", { w: ef.days_with, wo: ef.days_without })
          : "";
      return `
        <div class="ev-detail-route ev-detail-cf-row">
          <span class="chip ev-impact-chip ${chipCls}">${esc(targetLabel)} ${sign}${fmtNum(delta)}</span>
          ${tagBadge}
          ${statsStr ? `<span class="ev-detail-math mono">${esc(statsStr)}${esc(winSuffix)}</span>` : ""}
          ${nStr ? `<span class="ev-detail-target-state mono">${esc(nStr)}</span>` : ""}
        </div>`;
    })
    .join("");
}

function renderLogEntryHtml(entry, dimsById, habitsById) {
  if (entry.kind === "snap") {
    const sn = entry.item;
    const hhmm = sn.occurred_at.slice(11, 16);
    const comp = computeMoodComposite(sn.ratings, dimsById);
    const ratingChips = Object.entries(sn.ratings || {})
      .map(([did, val]) => {
        const dObj = dimsById[did] || { id: did, name: did };
        const dname = dimName(dObj);
        const col = dimColor(dObj);
        const sMax = dimScaleMax(dObj);
        return `<span class="chip"><span class="chip-dot" style="background:${esc(col)}"></span>${esc(dname)} ${fmtNum(val)}/${sMax}</span>`;
      })
      .join("");
    const causeTxt = (sn.causes || [])
      .map((cid) => (habitsById[cid] ? habitsById[cid].name : cid))
      .join(", ");
    const causeChip = causeTxt ? `<span class="chip">← ${esc(causeTxt)}</span>` : "";
    const hasNote = !!(sn.note && sn.note.trim());
    const fallbackTitle = !ratingChips && !causeChip ? `<strong>${esc(t("btn_mood"))}</strong>` : "";
    const noteHtml = hasNote
      ? `<span class="muted sm-text ev-note" data-snap-edit="${sn.id}" title="${esc(t("edit_entry_title"))}">${renderNoteWithTags(sn.note)}</span>`
      : "";
    return `
    <div class="ev-row snap-row" style="--snap-c1:${esc(comp.c1)};--snap-c2:${esc(comp.c2)};">
      <span class="ev-dot snap-orb" style="background:${comp.orbBg};opacity:${comp.orbOpacity}"></span>
      <span class="ev-time" data-snap-edit="${sn.id}" title="${esc(t("edit_entry_title"))}">${hhmm}</span>
      ${fallbackTitle}
      ${ratingChips || causeChip ? `<div class="row-inline snap-chips">${ratingChips}${causeChip}</div>` : ""}
      ${noteHtml}
      <span class="row-inline snap-actions">
        <button class="btn ghost sm" data-snap-edit="${sn.id}" title="${esc(t("edit_entry_title"))}">Edit</button>
        <button class="btn ghost sm" data-snap-del="${sn.id}" title="${esc(t("del_title"))}">✕</button>
      </span>
    </div>`;
  }
  const ev = entry.item;
  const timeLabel = formatEventTimeRange(ev);
  const winMin = Number(ev.window_minutes || 0);
  const srcTag =
    ev.source === "retro"
      ? `retro ${Math.round((winMin / 60) * 10) / 10}h`
      : winMin > 0
      ? formatDurationMin(winMin)
      : ev.source;
  const hasNote = !!(ev.note && ev.note.trim());
  const srcHabit = habitsById[ev.habit_id];
  const directRoutes = Array.isArray(srcHabit?.routes_to) ? srcHabit.routes_to : [];
  const evAmt = Number(ev.amount || 0);
  const activeImpacts = directRoutes
    .map((r) => {
      const w = Number(r.weight || 0);
      const contrib = Math.round(evAmt * w * 100) / 100;
      if (!Number.isFinite(contrib) || Math.abs(contrib) < 0.001) return null;
      const targetHabit = habitsById[r.target_id];
      return { r, w, contrib, targetHabit };
    })
    .filter(Boolean);

  // Keep collapsed row visually calm so Mood snapshots remain the hero in the timeline;
  // show only a quiet monochrome count cue ("→ 2") and reveal full math + target progress on tap.
  const routeCueTitle = activeImpacts
    .map(({ r, contrib }) => `→ ${contrib >= 0 ? "+" : ""}${fmtNum(contrib)} ${r.target_name}`)
    .join(" · ");
  const routeCueHtml = activeImpacts.length
    ? `<span class="ev-route-cue mono" title="${esc(routeCueTitle)}">→ ${activeImpacts.length}</span>`
    : "";

  const isExpanded = String(state.expandedLogEventId) === String(ev.id);
  const detailImpactsHtml = activeImpacts.length
    ? activeImpacts
        .map(({ r, w, contrib, targetHabit }) => {
          const tKind = (targetHabit && targetHabit.kind) || habitKindById(r.target_id);
          const cls = edgeValenceChipClass(contrib, tKind, r.is_ai);
          const sign = contrib >= 0 ? "+" : "";
          const wSign = w >= 0 ? "+" : "";
          const mathStr = `${evAmt >= 0 ? "+" : ""}${fmtNum(evAmt)} × ${wSign}${fmtNum(w)} = ${sign}${fmtNum(contrib)}`;
          let statusStr = "";
          if (targetHabit && typeof targetHabit.effective === "number") {
            const unit = targetHabit.unit && targetHabit.unit !== "x" ? ` ${targetHabit.unit}` : "";
            const tgtVal = targetHabit.target != null ? ` / ${fmtNum(targetHabit.target)}${unit}` : unit;
            statusStr = `<span class="ev-detail-target-state mono">${esc(t("today"))}: ${fmtNum(targetHabit.effective)}${esc(tgtVal)}</span>`;
          }
          return `
            <div class="ev-detail-route">
              <span class="chip route-out-chip ev-impact-chip ${cls}">→ ${sign}${fmtNum(contrib)} ${esc(r.target_name)}</span>
              <span class="ev-detail-math mono">${esc(mathStr)}</span>
              ${statusStr}
            </div>`;
        })
        .join("")
    : `<div class="muted sm-text">${esc(t("log_no_direct_routes"))}</div>`;

  const fullNoteDetailHtml = hasNote
    ? `<div class="ev-detail-note">${renderNoteWithTags(ev.note)}</div>`
    : "";

  const isMeasureEv = ev.habit_kind === "measure" || srcHabit?.kind === "measure";
  const evUnitSuffix = ev.habit_unit && ev.habit_unit !== "x" ? ` ${ev.habit_unit}` : "";
  const evAmtHtml = isMeasureEv
    ? `<span class="ev-amt measure-amt" data-ev-amt="${ev.id}" title="${esc(t("edit_amt_title"))}">${fmtNum(ev.amount)}${esc(evUnitSuffix)}</span>`
    : `<span class="ev-amt ${ev.amount >= 0 ? "pos" : "neg"}" data-ev-amt="${ev.id}" title="${esc(t("edit_amt_title"))}">${ev.amount >= 0 ? "+" : ""}${fmtNum(ev.amount)}</span>`;

  return `
  <div class="ev-entry${isExpanded ? " expanded" : ""}" data-ev-entry="${ev.id}">
    <div class="ev-row" data-ev-toggle="${ev.id}">
      <span class="ev-dot" style="background:${esc(ev.habit_color)}"></span>
      <span class="ev-time" data-ev-time="${ev.id}" title="${esc(t("edit_time_title"))}">${esc(timeLabel)}</span>
      <strong>${esc(ev.habit_name)}</strong>
      ${evAmtHtml}
      ${routeCueHtml}
      <span class="chip">${esc(srcTag)}</span>
      <span class="ev-note ${hasNote ? "" : "empty-note"}" data-ev-note="${ev.id}" title="${esc(t("edit_note_title"))}">${hasNote ? renderNoteWithTags(ev.note) : esc(t("add_note_ph"))}</span>
      <span class="ev-chevron" aria-hidden="true">${isExpanded ? "▾" : "▸"}</span>
    </div>
    <div class="ev-detail${isExpanded ? "" : " hidden"}">
      <div class="ev-detail-section">
        <div class="ev-detail-label">${esc(t("log_direct_impact"))}</div>
        <div class="ev-detail-routes">${detailImpactsHtml}</div>
      </div>
      ${fullNoteDetailHtml}
      <div class="ev-detail-actions">
        <button class="btn ghost sm" type="button" data-ev-edit="${ev.id}" title="${esc(t("edit_entry_title"))}">${esc(t("btn_edit_entry"))}</button>
        <button class="btn ghost sm ev-detail-del" type="button" data-ev-del="${ev.id}" title="${esc(t("del_title"))}">${esc(t("btn_del_entry"))}</button>
      </div>
    </div>
  </div>`;
}

function getPinnedLogHabitIds(selectedIds) {
  return new Set(selectedIds || []);
}

function needsAutoLogHistory() {
  return !state.logRange && (state.toggledFocus.length > 0 || String(state.filterQuery || "").trim().length > 0);
}

function getAutoLogWindow() {
  const end = state.day;
  const start = shiftDate(end, -30);
  return { start, end, key: `${start}..${end}` };
}

async function ensureAutoLogHistory() {
  if (!needsAutoLogHistory()) return;
  const { start, end, key } = getAutoLogWindow();
  if (state.autoLogKey === key && state.autoLogData) return;
  const seq = ++state.autoLogSeq;
  try {
    const res = await api(`/api/log?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    if (seq !== state.autoLogSeq || !needsAutoLogHistory()) return;
    const curWin = getAutoLogWindow();
    if (curWin.key !== key) return;
    state.autoLogKey = key;
    state.autoLogData = res;
    renderActiveLogTimeline();
  } catch {}
}

function formatLocalCutoffIso(hoursBack) {
  const dt = new Date(Date.now() - hoursBack * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
}

function syncLogWindowPills() {
  const todayIso = localDateISO(new Date());
  const isCustom = !!state.logRange;
  const activeH = (!isCustom && state.day === todayIso) ? (state.logWindowHours || 0) : 0;
  $$("#log-window-pills [data-log-window]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.logWindow) === activeH);
  });
}

async function ensureRollingLogWindow(force = false) {
  const todayIso = localDateISO(new Date());
  if (state.logRange || !state.logWindowHours || state.day !== todayIso) return;
  const daysBack = Math.max(1, Math.ceil(state.logWindowHours / 24));
  const start = shiftDate(todayIso, -daysBack);
  const end = todayIso;
  const key = `${state.logWindowHours}h:${start}..${end}`;
  if (!force && state.logWindowKey === key && state.logWindowData) return;
  const seq = ++state.logWindowSeq;
  try {
    const res = await api(`/api/log?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    if (seq !== state.logWindowSeq || state.logRange || state.day !== localDateISO(new Date())) return;
    state.logWindowKey = key;
    state.logWindowData = res;
    renderActiveLogTimeline();
  } catch {}
}

function renderActiveLogTimeline(dayData = state.todayData) {
  if (!dayData) return;
  syncLogWindowPills();
  if (state.logRange && state.logRangeData) {
    renderLogTimeline({
      events: state.logRangeData.events || [],
      snapshots: state.logRangeData.snapshots || [],
      state_dimensions: state.logRangeData.state_dimensions || state.stateDims || [],
      habits: state.logRangeData.habits || dayData.habits || [],
      rangeStart: state.logRangeData.start,
      rangeEnd: state.logRangeData.end,
      isAutoRange: false,
    });
    return;
  }
  const todayIso = localDateISO(new Date());
  if (!needsAutoLogHistory() && state.logWindowHours > 0 && state.day === todayIso) {
    const daysBack = Math.max(1, Math.ceil(state.logWindowHours / 24));
    const start = shiftDate(todayIso, -daysBack);
    const key = `${state.logWindowHours}h:${start}..${todayIso}`;
    if (state.logWindowKey === key && state.logWindowData) {
      const cutoff = formatLocalCutoffIso(state.logWindowHours);
      const normAt = (s) => {
        const x = String(s || "");
        return x.length === 16 ? `${x}:00` : x.slice(0, 19);
      };
      renderLogTimeline({
        events: (state.logWindowData.events || []).filter((ev) => normAt(ev.occurred_at) >= cutoff),
        snapshots: (state.logWindowData.snapshots || []).filter((sn) => normAt(sn.occurred_at) >= cutoff),
        state_dimensions: state.logWindowData.state_dimensions || state.stateDims || [],
        habits: state.logWindowData.habits || dayData.habits || [],
        rangeStart: start,
        rangeEnd: todayIso,
        isAutoRange: false,
        windowLabel: state.logWindowHours === 24 ? "24h" : state.logWindowHours === 168 ? "7T" : "30T",
      });
      return;
    }
    ensureRollingLogWindow(false);
  }
  if (needsAutoLogHistory()) {
    const { start, end, key } = getAutoLogWindow();
    if (state.autoLogKey === key && state.autoLogData) {
      renderLogTimeline({
        events: state.autoLogData.events || [],
        snapshots: state.autoLogData.snapshots || [],
        state_dimensions: state.autoLogData.state_dimensions || state.stateDims || [],
        habits: state.autoLogData.habits || dayData.habits || [],
        rangeStart: state.autoLogData.start || start,
        rangeEnd: state.autoLogData.end || end,
        isAutoRange: true,
      });
      return;
    }
    renderLogTimeline({
      events: dayData.events || [],
      snapshots: dayData.snapshots || [],
      state_dimensions: dayData.state_dimensions || state.stateDims || [],
      habits: dayData.habits || [],
      singleDay: dayData.day,
      isAutoRange: true,
    });
    ensureAutoLogHistory();
    return;
  }
  renderLogTimeline({
    events: dayData.events || [],
    snapshots: dayData.snapshots || [],
    state_dimensions: dayData.state_dimensions || state.stateDims || [],
    habits: dayData.habits || [],
    singleDay: dayData.day,
    isAutoRange: false,
  });
}

function renderLogTimeline({ events, snapshots, state_dimensions, habits, singleDay, rangeStart, rangeEnd, isAutoRange = false, windowLabel = "" }) {
  const dimsById = {};
  (state_dimensions || state.stateDims || []).forEach((d) => { dimsById[d.id] = d; });
  const habitsById = {};
  const todayRoutesById = {};
  (state.todayData?.habits || []).forEach((th) => {
    if (Array.isArray(th.routes_to) && th.routes_to.length) {
      todayRoutesById[th.id] = th.routes_to;
    }
  });
  (habits || state.habits || []).forEach((h) => {
    habitsById[h.id] = Array.isArray(h.routes_to)
      ? h
      : { ...h, routes_to: todayRoutesById[h.id] || [] };
  });
  state.logEventsById = {};
  (events || []).forEach((ev) => { state.logEventsById[ev.id] = ev; });
  state.logSnapsById = {};
  (snapshots || []).forEach((sn) => { state.logSnapsById[sn.id] = sn; });

  const rawTimeline = [
    ...(events || []).map((ev) => ({ kind: "event", at: ev.occurred_at, day: String(ev.occurred_at || "").slice(0, 10), item: ev })),
    ...(snapshots || []).map((sn) => ({ kind: "snap", at: sn.occurred_at, day: String(sn.occurred_at || "").slice(0, 10), item: sn })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const pinnedIds = state.toggledFocus.length ? getPinnedLogHabitIds(state.toggledFocus) : null;
  const q = String(state.filterQuery || "").trim().toLowerCase();
  const hasFilter = Boolean(pinnedIds || q);

  const entryMatchesPinned = (entry) => {
    if (!pinnedIds) return true;
    if (entry.kind === "event") {
      return pinnedIds.has(entry.item.habit_id);
    }
    const sn = entry.item;
    return Array.isArray(sn.causes) && sn.causes.some((cid) => pinnedIds.has(cid));
  };
  const entryMatchesQuery = (entry) => {
    if (!q) return true;
    if (entry.kind === "event") {
      const ev = entry.item;
      const h = habitsById[ev.habit_id] || {};
      const hay = `${h.name || ""} ${h.group_name || ""} ${h.unit || ""} ${ev.note || ""}`.toLowerCase();
      return hay.includes(q);
    }
    const sn = entry.item;
    const dimNames = Object.keys(sn.ratings || sn.values || {}).map((did) => (dimsById[did] && dimsById[did].name) || "").join(" ");
    const hay = `momentaufnahme snapshot ${sn.note || ""} ${dimNames}`.toLowerCase();
    return hay.includes(q);
  };
  const timeline = hasFilter
    ? rawTimeline.filter((entry) => entryMatchesPinned(entry) && entryMatchesQuery(entry))
    : rawTimeline;

  const logChip = $("#log-filter-chip");
  if (logChip) {
    if (hasFilter) {
      const parts = [];
      if (pinnedIds) {
        const names = state.toggledFocus
          .map((id) => (habitsById[id] && habitsById[id].name) || id)
          .filter(Boolean);
        let pinTxt = names.slice(0, 2).join(", ");
        if (names.length > 2) pinTxt += ` +${names.length - 2}`;
        parts.push(pinTxt);
      }
      if (q) parts.push(`„${state.filterQuery.trim().slice(0, 24)}“`);
      const rangeTag = isAutoRange ? ` · ${t("preset_30d")}` : "";
      logChip.classList.remove("hidden");
      logChip.innerHTML = `${esc(t("log_filter_prefix"))}: ${esc(parts.join(" · ") + rangeTag)} <button type="button" class="tk-chip-x" id="btn-clear-log-filter" title="${esc(t("tk_filter_clear"))}">×</button>`;
    } else {
      logChip.classList.add("hidden");
      logChip.innerHTML = "";
    }
  }

  const isMulti = !!(rangeStart && rangeEnd && rangeStart !== rangeEnd);
  $("#log-count").textContent = windowLabel
    ? `(${timeline.length} · ${windowLabel})`
    : isMulti
    ? `(${timeline.length} · ${fmtShortDay(rangeStart)}–${fmtShortDay(rangeEnd)})`
    : `(${timeline.length}${hasFilter ? `/${rawTimeline.length}` : ""})`;

  const resetBtn = $("#btn-log-reset");
  if (resetBtn) resetBtn.classList.toggle("hidden", !state.logRange);
  const toggleBtn = $("#btn-toggle-log-range");
  if (toggleBtn) toggleBtn.classList.toggle("active", !!state.logRange);
  const moreBtn = $("#btn-log-load-more");
  if (moreBtn) moreBtn.classList.toggle("hidden", Boolean(windowLabel) || state.logWindowHours >= 720);

  const evList = $("#event-list");
  if (!timeline.length) {
    evList.innerHTML = hasFilter
      ? `<div class="muted sm-text">${esc(t("log_no_filter_match"))}</div>`
      : isMulti
      ? `<div class="muted sm-text">${esc(t("no_events_for_range", { start: rangeStart, end: rangeEnd }))}</div>`
      : `<div class="muted sm-text">${esc(t("no_events_for_day", { day: singleDay || state.day }))}</div>`;
    return;
  }

  if (!isMulti) {
    evList.innerHTML = timeline.map((entry) => renderLogEntryHtml(entry, dimsById, habitsById)).join("");
    return;
  }

  // Multi-day grouped view with crisp day dividers + rolling horizon markers (-24h, -7T/-7d, -30T/-30d)
  const normTs = (s) => {
    const x = String(s || "");
    return x.length === 16 ? `${x}:00` : x.slice(0, 19);
  };
  const refDay = rangeEnd || singleDay || state.day;
  const todayIso = localDateISO(new Date());
  const markers = [];
  if (refDay === todayIso) {
    const nowMs = Date.now();
    const pad2 = (n) => String(n).padStart(2, "0");
    const fmtLocalCutoff = (msBack) => {
      const dt = new Date(nowMs - msBack);
      const dayPart = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
      const hm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
      const iso = `${dayPart}T${hm}:${pad2(dt.getSeconds())}`;
      return { dayPart, hm, iso };
    };
    const c24 = fmtLocalCutoff(24 * 3600 * 1000);
    const c7 = fmtLocalCutoff(7 * 24 * 3600 * 1000);
    const c30 = fmtLocalCutoff(30 * 24 * 3600 * 1000);
    markers.push({
      key: "24h",
      cutoffAt: c24.iso,
      label: `${t("log_horizon_24h")} · ${c24.hm}`,
      title: t("log_horizon_24h_tip", { hm: c24.hm }),
    });
    markers.push({
      key: "7d",
      cutoffAt: c7.iso,
      label: `${t("log_horizon_7d")} · ${c7.hm}`,
      title: t("log_horizon_7d_tip_exact", { day: fmtShortDay(c7.dayPart), hm: c7.hm }),
    });
    markers.push({
      key: "30d",
      cutoffAt: c30.iso,
      label: `${t("log_horizon_30d")} · ${c30.hm}`,
      title: t("log_horizon_30d_tip_exact", { day: fmtShortDay(c30.dayPart), hm: c30.hm }),
    });
  } else {
    const weekStart = shiftDate(refDay, -6);
    markers.push({
      key: "7d",
      cutoffAt: `${weekStart}T00:00:00`,
      label: t("log_horizon_7d"),
      title: t("log_horizon_7d_tip", { day: fmtShortDay(weekStart) }),
    });
    const monthStart = shiftDate(refDay, -29);
    markers.push({
      key: "30d",
      cutoffAt: `${monthStart}T00:00:00`,
      label: t("log_horizon_30d"),
      title: t("log_horizon_30d_tip", { day: fmtShortDay(monthStart) }),
    });
  }
  markers.sort((a, b) => b.cutoffAt.localeCompare(a.cutoffAt));
  let nextMarkerIdx = 0;

  const dayCounts = new Map();
  for (const entry of timeline) {
    dayCounts.set(entry.day, (dayCounts.get(entry.day) || 0) + 1);
  }
  const renderMarkerHtml = (m) =>
    `<div class="log-horizon-marker" data-horizon="${esc(m.key)}" title="${esc(m.title)}"><span class="log-horizon-pill">${esc(m.label)}</span></div>`;

  const html = [];
  let prevDay = null;
  for (const entry of timeline) {
    const entryTs = normTs(entry.at);
    const dayChanged = entry.day !== prevDay;
    if (dayChanged) {
      while (nextMarkerIdx < markers.length && entryTs < markers[nextMarkerIdx].cutoffAt) {
        html.push(renderMarkerHtml(markers[nextMarkerIdx]));
        nextMarkerIdx += 1;
      }
      html.push(
        `<div class="log-day-divider"><span>${esc(formatDayHeadline(entry.day))}</span><span class="log-day-count">${dayCounts.get(entry.day)}</span></div>`
      );
      prevDay = entry.day;
    } else {
      while (nextMarkerIdx < markers.length && entryTs < markers[nextMarkerIdx].cutoffAt) {
        html.push(renderMarkerHtml(markers[nextMarkerIdx]));
        nextMarkerIdx += 1;
      }
    }
    html.push(renderLogEntryHtml(entry, dimsById, habitsById));
  }
  evList.innerHTML = html.join("");
}

async function loadLogRange(startIso, endIso) {
  const s = startIso <= endIso ? startIso : endIso;
  const e = startIso <= endIso ? endIso : startIso;
  state.logRange = { start: s, end: e };
  const sInput = $("#log-range-start");
  const eInput = $("#log-range-end");
  if (sInput) sInput.value = s;
  if (eInput) eInput.value = e;
  try {
    const res = await api(`/api/log?start=${encodeURIComponent(s)}&end=${encodeURIComponent(e)}`);
    state.logRangeData = res;
    renderLogTimeline({
      events: res.events,
      snapshots: res.snapshots,
      state_dimensions: res.state_dimensions,
      habits: res.habits,
      rangeStart: res.start,
      rangeEnd: res.end,
      isAutoRange: false,
    });
  } catch (err) {
    toast(t("err_prefix", { msg: err.message }));
  }
}

function resetLogRange(reRender = true) {
  state.logRange = null;
  state.logRangeData = null;
  const bar = $("#log-range-bar");
  if (bar) bar.classList.add("hidden");
  if (reRender && state.todayData) {
    renderActiveLogTimeline(state.todayData);
  }
}

async function toggleHabitActive(habitId) {
  const h = state.habits.find((x) => x.id === habitId);
  if (!h) return;
  const payload = {};
  if (h.active_since) {
    const mins = elapsedMinutesSince(h.active_since);
    // Overnight forgot-to-stop guard (> 10h)
    if (mins > 600) {
      const hrs = (mins / 60).toFixed(1);
      const ans = prompt(t("session_long_prompt", { name: h.name, h: hrs }), String(Math.min(480, Number(h.block_minutes || 60) * 2)));
      if (ans === null || ans.trim() === "") {
        payload.cancel = true;
      } else {
        const parsed = Number(ans.trim().replace(",", "."));
        if (!Number.isFinite(parsed) || parsed <= 0) payload.cancel = true;
        else payload.override_minutes = parsed;
      }
    }
  }
  try {
    const res = await api(`/api/habits/${encodeURIComponent(habitId)}/toggle-active`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.active) {
      toast(t("session_started", { name: h.name }));
    } else if (res.logged && res.event) {
      const msgKey = res.trimmed_minutes >= 1 ? "session_stopped_trimmed" : "session_stopped_logged";
      toast(
        t(msgKey, {
          amt: fmtNum(res.amount),
          name: h.name,
          dur: formatDurationMin(res.elapsed_minutes),
          trim: formatDurationMin(res.trimmed_minutes || 0),
        }),
        { undoEventId: res.event.id }
      );
    } else if (res.already_covered) {
      toast(t("session_already_covered", { name: h.name }));
    } else if (res.too_short) {
      toast(t("session_too_short", { name: h.name }));
    } else {
      toast(t("session_cancelled", { name: h.name }));
    }
    await loadToday();
  } catch (err) {
    toast(t("err_prefix", { msg: err.message }));
  }
}

function refreshActiveSessionBadges() {
  $$("[data-active-since]").forEach((el) => {
    const dur = formatDurationMin(elapsedMinutesSince(el.dataset.activeSince));
    const txt = el.querySelector("[data-active-txt]");
    if (txt) txt.textContent = t("active_badge", { dur });
  });
  $$("[data-active-btn]").forEach((btn) => {
    const dur = formatDurationMin(elapsedMinutesSince(btn.dataset.activeBtn));
    btn.textContent = `■ ${dur}`;
  });
}

async function quickTap(habitId) {
  syncClockDayRollover();
  const isToday = state.day === localDateISO(new Date());
  const occurred_at = isToday
    ? `${state.day}T${localTimeHHMM(new Date())}:00`
    : `${state.day}T${localTimeHHMM(new Date())}:00`;
  const client_uuid = makeUuid();
  const h = state.habits.find((x) => x.id === habitId);
  const step = habitTapStep(h);
  try {
    const created = await api("/api/events", {
      method: "POST",
      body: JSON.stringify({ habit_id: habitId, amount: step, occurred_at, source: "tap", client_uuid }),
    });
    toast(`+${fmtNum(step)} ${h ? h.name : ""}`, { undoEventId: created.id });
    state.analysisBoard = null;
    await loadToday();
  } catch (e) {
    // Offline fallback: queue event idempotently via client_uuid and update cached UI immediately
    const q = loadOfflineQueue();
    q.push({ habit_id: habitId, amount: step, occurred_at, source: "tap", client_uuid, note: "" });
    saveOfflineQueue(q);
    if (state.todayData && h) {
      h.direct = Math.round((Number(h.direct || 0) + step) * 100) / 100;
      h.effective = Math.round((Number(h.effective || 0) + step) * 100) / 100;
      h.period_effective = Math.round((Number(h.period_effective ?? h.effective ?? 0) + step) * 100) / 100;
      h.event_count = (h.event_count || 0) + 1;
      localStorage.setItem(`daily_today_cache_${state.day}`, JSON.stringify(state.todayData));
      renderToday(state.todayData);
    }
    toast(t("offline_tap", { name: h ? h.name : "" }));
  }
}

async function logMeasureValue(habitId, rawStr) {
  const cleaned = String(rawStr ?? "").trim().replace(",", ".");
  if (!cleaned) {
    toast(t("measure_invalid"));
    return;
  }
  const val = Number(cleaned);
  if (!Number.isFinite(val)) {
    toast(t("measure_invalid"));
    return;
  }
  const occurred_at = `${state.day}T${localTimeHHMM(new Date())}:00`;
  const client_uuid = makeUuid();
  const h = state.habits.find((x) => x.id === habitId);
  const unitSuffix = h && h.unit ? ` ${h.unit}` : "";
  const valTxt = `${fmtNum(val)}${unitSuffix}`;
  try {
    const created = await api("/api/events", {
      method: "POST",
      body: JSON.stringify({ habit_id: habitId, amount: val, occurred_at, source: "manual", client_uuid }),
    });
    toast(t("measure_logged", { v: valTxt, name: h ? h.name : "" }), { undoEventId: created.id });
    state.analysisBoard = null;
    await loadToday();
  } catch (e) {
    const q = loadOfflineQueue();
    q.push({ habit_id: habitId, amount: val, occurred_at, source: "manual", client_uuid, note: "" });
    saveOfflineQueue(q);
    if (state.todayData && h) {
      const prevCnt = Number(h.event_count || 0);
      const prevAvg = prevCnt > 0 ? Number(h.direct || 0) : 0;
      const nextAvg = Math.round(((prevAvg * prevCnt + val) / (prevCnt + 1)) * 100) / 100;
      h.direct = nextAvg;
      h.effective = nextAvg;
      h.period_effective = nextAvg;
      h.last_value = Math.round(val * 100) / 100;
      h.event_count = prevCnt + 1;
      localStorage.setItem(`daily_today_cache_${state.day}`, JSON.stringify(state.todayData));
      renderToday(state.todayData);
    }
    toast(t("offline_measure", { v: valTxt, name: h ? h.name : "" }));
  }
}

// ---- CUSTOM LOG MODAL ----
function updateCustomLogDurationHint(recalcAmount = false) {
  const hint = $("#cl-duration-hint");
  if (!hint) return;
  const hid = $("#cl-habit-id").value;
  const h = state.habits.find((x) => x.id === hid);
  const startVal = $("#cl-start") ? $("#cl-start").value : "";
  const endVal = $("#cl-time").value;
  const hasBlock = !!(h && h.block_minutes && Number(h.block_minutes) > 0);
  const diffMin = hasBlock ? computeTimeDiffMin(startVal, endVal) : 0;
  if (!hasBlock || diffMin <= 0) {
    hint.classList.add("hidden");
    hint.textContent = "";
    return;
  }
  const dur = formatDurationMin(diffMin);
  const calcAmt = Math.max(0.1, Math.round((diffMin / Number(h.block_minutes)) * 10) / 10);
  if (recalcAmount) $("#cl-amount").value = calcAmt;
  hint.textContent = t("ee_duration_block_hint", { dur, blk: h.block_minutes, amt: fmtNum(calcAmt) });
  hint.classList.remove("hidden");
}

function openCustomLog(habitId) {
  const h = state.habits.find((x) => x.id === habitId);
  if (!h) return;
  const nowDt = new Date();
  const isMeasure = h.kind === "measure";
  const hasBlock = !isMeasure && !!(h.block_minutes && Number(h.block_minutes) > 0);
  $("#cl-habit-id").value = habitId;
  $("#cl-title").textContent = t("cl_title_habit", { name: h.name });
  $("#cl-amount").value = isMeasure
    ? h.last_value != null
      ? String(h.last_value)
      : ""
    : hasBlock
    ? "1"
    : String(habitTapStep(h));
  $("#cl-time").value = localTimeHHMM(nowDt);
  const startWrap = $("#cl-start-wrap");
  const rangeRow = $("#cl-range-row");
  const timeLbl = $("#cl-time-label");
  if (startWrap) startWrap.classList.toggle("hidden", !hasBlock);
  if (rangeRow) rangeRow.classList.toggle("has-range", hasBlock);
  if (timeLbl) timeLbl.textContent = t(hasBlock ? "cl_to" : "cl_time");
  if ($("#cl-start")) {
    $("#cl-start").value = hasBlock ? localTimeHHMM(new Date(nowDt.getTime() - Number(h.block_minutes) * 60000)) : "";
  }
  $("#cl-note").value = "";
  updateCustomLogDurationHint(false);
  renderTagSuggestChips("#cl-tag-chips", "#cl-note");
  $("#custom-log-modal").classList.remove("hidden");
  if (hasBlock && $("#cl-start")) $("#cl-start").focus();
  else {
    $("#cl-amount").focus();
    $("#cl-amount").select();
  }
}

function closeCustomLog() {
  $("#custom-log-modal").classList.add("hidden");
}

// ---- RETRO CHECK-IN MODAL ----
async function openRetroModal() {
  if (!state.habits.length || !state.tags.length) {
    const resp = await api("/api/habits");
    if (!state.habits.length) state.habits = resp.habits;
    if (resp.tags) state.tags = resp.tags;
  }
  state.retroAmounts = {};
  $("#retro-end-time").value = localTimeHHMM(new Date());
  $("#retro-note").value = "";
  $("#retro-new-habit").value = "";
  renderRetroRows();
  renderTagSuggestChips("#retro-tag-chips", "#retro-note");
  $("#retro-modal").classList.remove("hidden");
}

function closeRetroModal() {
  $("#retro-modal").classList.add("hidden");
}

// ---- MOMENTAUFNAHME (BEFINDEN) MODAL ----
async function openMoodModal(editSnap = null) {
  const snap = editSnap && typeof editSnap === "object" && editSnap.id != null ? editSnap : null;
  try {
    const [dimResp, habResp] = await Promise.all([
      api("/api/state/dimensions?include_archived=true"),
      api("/api/habits"),
    ]);
    const allDims = dimResp.dimensions || [];
    state.stateDims = allDims.filter((d) => !d.archived);
    state.archivedDims = allDims.filter((d) => !!d.archived);
    if (!state.habits.length && habResp.habits) state.habits = habResp.habits;
    if (habResp.tags) state.tags = habResp.tags;
    if (habResp.settings) state.settings = habResp.settings;
  } catch {
    // Keep cached dimensions if offline
    if (!state.stateDims.length) {
      state.stateDims = [
        { id: "stimmung", name: "Stimmung", low_label: "melancholisch", high_label: "leicht / gut", color: "#368470" },
        { id: "mental-fit", name: "Mental fit", low_label: "leer / neblig", high_label: "wach / klar", color: "#3d6b7d" },
        { id: "stress", name: "Stress", low_label: "entspannt", high_label: "unter Druck", color: "#c85a44" },
        { id: "anspannung", name: "Anspannung", low_label: "locker", high_label: "angespannt", color: "#b4783c" },
        { id: "antrieb", name: "Antrieb / Offenheit", low_label: "blockiert", high_label: "offen / bereit", color: "#6e68a8" },
      ];
    }
  }
  state.moodGroups = parseMoodGroups(state.settings);
  const savedActive = (state.settings && state.settings.active_mood_group) || (state.moodGroups[0] ? state.moodGroups[0].id : "all");
  state.activeMoodGroup = savedActive === "all" || state.moodGroups.some((g) => g.id === savedActive) ? savedActive : "all";
  // When editing an existing snapshot, make sure all of its rated axes are immediately visible
  if (snap && snap.ratings) {
    const ratedIds = Object.keys(snap.ratings);
    const activeGrp = state.moodGroups.find((g) => g.id === state.activeMoodGroup);
    if (activeGrp && ratedIds.some((id) => !activeGrp.dim_ids.includes(id))) {
      const matchingGrp = state.moodGroups.find((g) => ratedIds.every((id) => g.dim_ids.includes(id)));
      state.activeMoodGroup = matchingGrp ? matchingGrp.id : "all";
    }
  }
  state.editingSnapId = snap ? snap.id : null;
  state.editingDimId = null;
  state.moodRatings = snap ? { ...(snap.ratings || {}) } : {};
  state.moodCauses = new Set(snap ? snap.causes || [] : []);
  syncMoodGroupFormToActive();
  const titleEl = $("#mood-modal-title");
  if (titleEl) titleEl.textContent = t(snap ? "mood_title_edit" : "mood_title");
  const dateEl = $("#mood-date");
  if (dateEl) dateEl.value = snap && snap.occurred_at ? snap.occurred_at.slice(0, 10) : state.day;
  $("#mood-time").value = snap && snap.occurred_at ? snap.occurred_at.slice(11, 16) : localTimeHHMM(new Date());
  $("#mood-note").value = snap ? snap.note || "" : "";
  renderMoodModal();
  renderTagSuggestChips("#mood-tag-chips", "#mood-note");
  $("#mood-modal").classList.remove("hidden");
}

function closeMoodModal() {
  state.editingSnapId = null;
  state.editingDimId = null;
  $("#mood-modal").classList.add("hidden");
}

// ---- DAY LOG EVENT EDITOR MODAL ----
function computeTimeDiffMin(startHHMM, endHHMM) {
  if (!startHHMM || !endHHMM) return 0;
  const sm = startHHMM.match(/^(\d{2}):(\d{2})$/);
  const em = endHHMM.match(/^(\d{2}):(\d{2})$/);
  if (!sm || !em) return 0;
  let diff = Number(em[1]) * 60 + Number(em[2]) - (Number(sm[1]) * 60 + Number(sm[2]));
  if (diff === 0) return 0;
  if (diff < 0) diff += 1440;
  return diff;
}

function updateEditEventDurationHint(recalcAmount = false) {
  const hint = $("#ee-duration-hint");
  if (!hint) return;
  const startVal = $("#ee-start").value;
  const endVal = $("#ee-time").value;
  const diffMin = computeTimeDiffMin(startVal, endVal);
  if (diffMin <= 0) {
    hint.classList.add("hidden");
    hint.textContent = "";
    return;
  }
  const hid = $("#ee-habit").value;
  const allH = [
    ...(state.habits || []),
    ...(state.archivedHabits || []),
    ...((state.logRangeData && state.logRangeData.habits) || []),
  ];
  const hab = allH.find((x) => x.id === hid);
  const dur = formatDurationMin(diffMin);
  if (hab && hab.block_minutes) {
    const calcAmt = Math.max(0.1, Math.round((diffMin / Number(hab.block_minutes)) * 10) / 10);
    if (recalcAmount) $("#ee-amount").value = calcAmt;
    hint.textContent = t("ee_duration_block_hint", { dur, blk: hab.block_minutes, amt: fmtNum(calcAmt) });
  } else {
    hint.textContent = t("ee_duration_hint", { dur });
  }
  hint.classList.remove("hidden");
}

function openEditEventModal(ev, focusSelector = null) {
  if (!ev) return;
  state.editingEvent = ev;
  const allHabits = [];
  const seen = new Set();
  for (const h of [
    ...(state.habits || []),
    ...((state.logRangeData && state.logRangeData.habits) || []),
    ...(state.archivedHabits || []),
  ]) {
    if (h && h.id && !seen.has(h.id)) {
      seen.add(h.id);
      allHabits.push(h);
    }
  }
  if (ev.habit_id && !seen.has(ev.habit_id)) {
    allHabits.push({ id: ev.habit_id, name: ev.habit_name || ev.habit_id });
  }
  $("#ee-id").value = ev.id;
  $("#ee-habit").innerHTML = allHabits.map((h) => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join("");
  $("#ee-habit").value = ev.habit_id || "";
  $("#ee-date").value = String(ev.occurred_at || state.day).slice(0, 10);
  $("#ee-amount").value = ev.amount;

  const endHHMM = String(ev.occurred_at || "").slice(11, 16) || localTimeHHMM(new Date());
  $("#ee-time").value = endHHMM;
  const winMin = Number(ev.window_minutes || 0);
  if (winMin > 0 && ev.source !== "retro") {
    const endDt = new Date(ev.occurred_at);
    if (!Number.isNaN(endDt.getTime())) {
      const startDt = new Date(endDt.getTime() - winMin * 60000);
      $("#ee-start").value = localTimeHHMM(startDt);
    } else {
      $("#ee-start").value = "";
    }
  } else {
    $("#ee-start").value = "";
  }
  $("#ee-note").value = ev.note || "";
  updateEditEventDurationHint(false);
  renderTagSuggestChips("#ee-tag-chips", "#ee-note");
  $("#edit-event-modal").classList.remove("hidden");
  if (focusSelector) {
    const target = $(focusSelector);
    if (target) setTimeout(() => { target.focus(); if (target.select) target.select(); }, 20);
  }
}

function closeEditEventModal() {
  state.editingEvent = null;
  $("#edit-event-modal").classList.add("hidden");
}

async function refreshAfterLogMutation() {
  state.analysisBoard = null;
  await loadToday();
  if (state.logRange) {
    await loadLogRange(state.logRange.start, state.logRange.end);
  }
  if (state.tab === "analysis") await loadAnalysis();
}

// ---- HABIT DELETE / MERGE MODAL ----
function openDeleteHabitModal(habitId) {
  const h = state.habits.find((x) => x.id === habitId);
  if (!h) return;
  $("#dh-habit-id").value = h.id;
  $("#dh-title").textContent = t("dh_title_habit", { name: h.name });
  const others = state.habits.filter((x) => x.id !== h.id);
  const mergeBox = $("#dh-merge-box");
  if (others.length) {
    mergeBox.classList.remove("hidden");
    $("#dh-target-select").innerHTML = others
      .map((o) => `<option value="${esc(o.id)}">→ ${esc(o.name)}</option>`)
      .join("");
  } else {
    mergeBox.classList.add("hidden");
  }
  $("#dh-tag-notes").checked = true;
  $("#delete-habit-modal").classList.remove("hidden");
}

function closeDeleteHabitModal() {
  $("#delete-habit-modal").classList.add("hidden");
}

function resetMoodGroupForm() {
  const idEl = $("#mg-edit-id");
  if (idEl) idEl.value = "";
  const nameEl = $("#mg-name");
  if (nameEl) nameEl.value = "";
  const cancelEl = $("#btn-cancel-mg");
  if (cancelEl) cancelEl.classList.add("hidden");
  const saveEl = $("#btn-save-mg");
  if (saveEl) saveEl.textContent = t("mg_save");
  state.mgDraftDims = new Set(["stimmung", "stress"].filter((id) => state.stateDims.some((d) => d.id === id)));
  renderMoodGroupManager();
}

function populateMoodGroupForm(grp, opts = {}) {
  if (!grp) return;
  $("#mg-edit-id").value = grp.id;
  $("#mg-name").value = moodGroupLabel(grp);
  const cancelEl = $("#btn-cancel-mg");
  if (cancelEl) {
    cancelEl.textContent = t("btn_cancel_edit");
    cancelEl.classList.remove("hidden");
  }
  $("#btn-save-mg").textContent = t("btn_save");
  state.mgDraftDims = new Set(grp.dim_ids || []);
  renderMoodGroupManager();
  if (opts.focus !== false) $("#mg-name").focus();
}

function syncMoodGroupFormToActive() {
  const activeGrp =
    state.activeMoodGroup && state.activeMoodGroup !== "all"
      ? state.moodGroups.find((g) => g.id === state.activeMoodGroup)
      : null;
  if (activeGrp) populateMoodGroupForm(activeGrp, { focus: false });
  else resetMoodGroupForm();
}

function localIsoNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function saveMoodGroups(nextGroups, nextActive = state.activeMoodGroup) {
  const ts = localIsoNow();
  const payload = {
    mood_groups: JSON.stringify(nextGroups),
    mood_groups_updated_at: ts,
    active_mood_group: nextActive,
  };
  const updated = await api("/api/settings", { method: "PATCH", body: JSON.stringify(payload) });
  state.settings = { ...state.settings, ...payload, ...updated };
  state.moodGroups = nextGroups;
  state.activeMoodGroup = nextActive;
  renderMoodModal();
  if (state.lastStateCurves && state.lastStateCurves.length) {
    renderStateCurveSection(state.lastStateCurves);
  }
}

function renderMoodGroupManager() {
  const gl = $("#mood-group-list");
  if (gl) {
    gl.innerHTML = state.moodGroups.length
      ? state.moodGroups
          .map(
            (g) => `
        <div class="list-row">
          <div class="row-inline" style="gap:6px;">
            <strong>${esc(moodGroupLabel(g))}</strong>
            <span class="muted mono sm-text">(${(g.dim_ids || []).filter((id) => state.stateDims.some((d) => d.id === id)).length})</span>
          </div>
          <div class="row-inline">
            <button type="button" class="btn ghost sm" data-mg-edit="${esc(g.id)}" title="${esc(t("btn_edit"))}">Edit</button>
            <button type="button" class="btn ghost sm" data-mg-del="${esc(g.id)}" title="${esc(t("del_title"))}">✕</button>
          </div>
        </div>`
          )
          .join("")
      : "";
  }
  const picks = $("#mg-dim-picks");
  if (picks) {
    picks.innerHTML = state.stateDims
      .map((d) => {
        const col = dimColor(d);
        const sel = state.mgDraftDims.has(d.id);
        return `<button type="button" class="mg-dim-chip ${sel ? "selected" : ""}" style="--axis-c:${esc(col)}" data-mg-dim="${esc(d.id)}"><span class="chip-dot" style="background:${esc(col)};margin-right:2px;"></span>${esc(dimName(d))}</button>`;
      })
      .join("");
  }
}

function renderMoodModal() {
  // Calm questionnaire group switcher pills (Alltag / Zyklus / Alle / +)
  const gPills = $("#mood-group-pills");
  const activeGrp = state.activeMoodGroup !== "all" ? state.moodGroups.find((g) => g.id === state.activeMoodGroup) : null;
  let visibleDims = state.stateDims;
  if (activeGrp) {
    const dimMap = Object.fromEntries(state.stateDims.map((d) => [d.id, d]));
    const ordered = activeGrp.dim_ids.map((id) => dimMap[id]).filter(Boolean);
    visibleDims = ordered;
  }

  if (gPills) {
    if (state.moodGroups.length) {
      gPills.classList.remove("hidden");
      const dragHintHtml =
        visibleDims.length >= 2
          ? `<span class="muted mood-drag-hint">${esc(t("drag_hint"))}</span>`
          : "";
      gPills.innerHTML =
        state.moodGroups
          .map(
            (g) =>
              `<button type="button" class="pill ${state.activeMoodGroup === g.id ? "active" : ""}" data-mgroup="${esc(g.id)}">${esc(moodGroupLabel(g))}</button>`
          )
          .join("") +
        `<button type="button" class="pill ${state.activeMoodGroup === "all" ? "active" : ""}" data-mgroup="all">${esc(t("mg_all"))}</button>` +
        `<button type="button" class="pill mood-group-add-pill" data-mgroup-new="1" title="${esc(t("mg_add_title"))}">+</button>` +
        dragHintHtml;
    } else {
      gPills.classList.add("hidden");
      gPills.innerHTML = "";
    }
  }

  const list = $("#mood-axes-list");
  list.innerHTML = visibleDims.length
    ? visibleDims
        .map((d) => {
          const col = dimColor(d);
          const cur = state.moodRatings[d.id];
          const isEditing = state.editingDimId === d.id;
          const origScale = dimScaleMax(d);
          const sMax = isEditing && state.editingDimDraft ? state.editingDimDraft.scale_max : origScale;
          const stepsArr = Array.from({ length: sMax }, (_, i) => i + 1);
          const btns = stepsArr
            .map(
              (v) =>
                `<button type="button" class="mood-btn ${cur != null && Math.round(Number(cur)) === v ? "selected" : ""}" data-mdim="${esc(d.id)}" data-mval="${v}">${v}</button>`
            )
            .join("");
          const lo = isEditing && state.editingDimDraft ? state.editingDimDraft.low_label : dimLow(d);
          const hi = isEditing && state.editingDimDraft ? state.editingDimDraft.high_label : dimHigh(d);
          const nameVal = isEditing && state.editingDimDraft ? state.editingDimDraft.name : dimName(d);
          const dotPicker = `<label class="dim-dot-picker" style="background:${esc(col)}" title="${esc(t("dim_pick_color_title"))}"><input type="color" data-dim-color="${esc(d.id)}" value="${esc(col)}" /></label>`;
          if (isEditing) {
            const rescaleHint =
              sMax !== origScale
                ? `<div class="muted sm-text dim-rescale-hint">${esc(t("dim_scale_rescale_hint", { max: sMax }))}</div>`
                : "";
            return `
      <div class="mood-axis is-editing" data-dim-id="${esc(d.id)}" style="--axis-c:${esc(col)}">
        <form class="dim-inline-edit" data-dim-edit-form="${esc(d.id)}">
          <div class="row-inline" style="gap:6px;">
            ${dotPicker}
            <input type="text" id="dim-edit-name" value="${esc(nameVal)}" required style="flex:1;" />
            <button type="submit" class="btn primary sm">${esc(t("btn_save"))}</button>
            <button type="button" class="btn ghost sm" data-dim-edit-cancel="1" title="${esc(t("btn_cancel"))}">✕</button>
          </div>
          <div class="row-2" style="gap:6px;">
            <input type="text" id="dim-edit-low" value="${esc(lo)}" placeholder="${esc(t("ma_low_ph"))}" />
            <div class="dim-high-scale-row">
              <input type="text" id="dim-edit-high" value="${esc(hi)}" placeholder="${esc(t("ma_high_ph_n", { max: sMax }))}" style="flex:1;min-width:0;" />
              <div class="scale-stepper" title="${esc(t("dim_scale_title"))}">
                <button type="button" class="btn ghost sm" data-dim-scale-step="-1" ${sMax <= 2 ? "disabled" : ""}>−</button>
                <span class="mono sm-text" id="dim-edit-scale-lbl">1–${sMax}</span>
                <button type="button" class="btn ghost sm" data-dim-scale-step="1" ${sMax >= 7 ? "disabled" : ""}>+</button>
              </div>
            </div>
          </div>
          ${rescaleHint}
        </form>
        <div class="mood-scale" style="--scale-n:${sMax}">${btns}</div>
      </div>`;
          }
          const anchors =
            lo || hi
              ? `<div class="mood-anchors editable" data-dim-inline-edit="${esc(d.id)}" data-focus="low" title="${esc(t("dim_rename_title"))}"><span>${esc(lo)}</span><span>${esc(hi)}</span></div>`
              : "";
          return `
      <div class="mood-axis" data-dim-id="${esc(d.id)}" title="${esc(t("drag_reorder_title"))}" style="--axis-c:${esc(col)}">
        <div class="mood-axis-head">
          <span class="row-inline" style="gap:6px;">
            ${dotPicker}
            <strong class="mood-axis-title" data-dim-inline-edit="${esc(d.id)}" title="${esc(t("dim_rename_title"))}">${esc(dimName(d))}</strong>
          </span>
          <button type="button" class="btn ghost sm" data-hide-dim="${esc(d.id)}" title="${esc(t("mood_hide_title"))}" aria-label="${esc(t("mood_hide_title"))}" style="padding:1px 6px;font-size:12px;line-height:1;">↓</button>
        </div>
        <div class="mood-scale" style="--scale-n:${sMax}">${btns}</div>
        ${anchors}
      </div>`;
        })
        .join("")
    : `<div class="muted sm-text">${esc(t("mg_empty_group"))}</div>`;

  renderMoodGroupManager();

  const archBox = $("#mood-archived-axes");
  archBox.innerHTML = state.archivedDims.length
    ? `<span class="muted sm-text">${esc(t("mood_hidden_lbl"))}</span>` +
      state.archivedDims
        .map(
          (d) =>
            `<button type="button" class="pill" data-restore-dim="${esc(d.id)}" title="${esc(t("mood_restore_title"))}">↑ ${esc(dimName(d))}</button>`
        )
        .join("")
    : "";

  const causesWrap = $("#mood-causes-wrap");
  if (!state.habits.length) {
    causesWrap.classList.add("hidden");
  } else {
    causesWrap.classList.remove("hidden");
    $("#mood-causes-chips").innerHTML = state.habits
      .map(
        (h) =>
          `<button type="button" class="cause-pill ${state.moodCauses.has(h.id) ? "active" : ""}" data-mcause="${esc(h.id)}">${esc(h.name)}</button>`
      )
      .join("");
  }
}

function buildOrderedHabitBuckets(habits) {
  const namedMap = new Map();
  const namedBuckets = [];
  const ungrouped = [];
  for (const h of habits || []) {
    const g = String(h.group_name || "").trim();
    if (!g) {
      ungrouped.push(h);
      continue;
    }
    if (!namedMap.has(g)) {
      const b = { key: g, habits: [] };
      namedMap.set(g, b);
      namedBuckets.push(b);
    }
    namedMap.get(g).habits.push(h);
  }
  if (ungrouped.length) namedBuckets.push({ key: "", habits: ungrouped });
  return namedBuckets;
}

function renderRetroRows() {
  const box = $("#retro-rows");
  const qInp = $("#retro-new-habit");
  const createBtn = $("#btn-retro-create");
  const rawQ = qInp ? qInp.value.trim() : "";
  const ql = rawQ.toLowerCase();

  const exactMatch = rawQ
    ? state.habits.find((h) => String(h.name || "").trim().toLowerCase() === ql)
    : null;
  if (createBtn) {
    if (!rawQ || exactMatch) {
      createBtn.classList.add("hidden");
    } else {
      createBtn.textContent = t("retro_create_btn", { name: rawQ.length > 26 ? `${rawQ.slice(0, 25)}…` : rawQ });
      createBtn.classList.remove("hidden");
    }
  }

  const renderOneRetroRow = (h) => {
    const val = state.retroAmounts[h.id];
    const hasVal = val !== undefined && val !== "" && Number(val) !== 0;
    if (h.kind === "measure") {
      const ph = h.last_value != null ? String(h.last_value) : h.unit || t("measure_input_ph");
      return `
      <div class="retro-row ${hasVal ? "has-val" : ""}">
        <div class="row-inline">
          <span class="ev-dot" style="background:${esc(h.color)}"></span>
          <strong>${esc(h.name)}</strong>
          <span class="muted mono sm-text">${esc(h.unit || "Ø")}</span>
        </div>
        <div class="stepper">
          <input type="text" inputmode="decimal" class="retro-measure-inp mono" data-rmeas="${esc(h.id)}" value="${hasVal ? esc(String(val)) : ""}" placeholder="${esc(ph)}" />
        </div>
      </div>`;
    }
    const numVal = Number(val || 0);
    return `
    <div class="retro-row ${numVal !== 0 ? "has-val" : ""}">
      <div class="row-inline">
        <span class="ev-dot" style="background:${esc(h.color)}"></span>
        <strong>${esc(h.name)}</strong>
        <span class="muted mono sm-text">${esc(h.unit)}</span>
      </div>
      <div class="stepper">
        <button type="button" class="btn ghost sm" data-rstep="${esc(h.id)}" data-d="-1">−</button>
        <span class="stepper-val">${numVal > 0 ? "+" + fmtNum(numVal) : fmtNum(numVal)}</span>
        <button type="button" class="btn primary sm" data-rstep="${esc(h.id)}" data-d="1">+</button>
      </div>
    </div>`;
  };

  if (!state.habits.length) {
    box.innerHTML = `<div class="muted sm-text">${esc(t("retro_empty"))}</div>`;
  } else {
    const filtered = ql
      ? state.habits.filter(
          (h) =>
            String(h.name || "").toLowerCase().includes(ql) ||
            String(h.group_name || "").toLowerCase().includes(ql)
        )
      : state.habits;

    if (!filtered.length) {
      box.innerHTML = `<div class="muted sm-text">${esc(t("retro_search_empty"))}</div>`;
    } else {
      const hasAnyGroup = state.habits.some((h) => String(h.group_name || "").trim() !== "");
      if (!hasAnyGroup) {
        box.innerHTML = filtered.map(renderOneRetroRow).join("");
      } else {
        const buckets = buildOrderedHabitBuckets(filtered);
        box.innerHTML = buckets
          .map((b) => {
            const isOpen = !!ql || !state.closedHabitGroups.has(b.key);
            const label = b.key ? b.key : t("habit_group_ungrouped");
            const pickedInGroup = b.habits.filter((h) => {
              const v = state.retroAmounts[h.id];
              return v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
            }).length;
            return `
            <details class="habit-group retro-group" data-habit-group="${esc(b.key)}"${isOpen ? " open" : ""}>
              <summary class="habit-group-head retro-group-head">
                <span class="row-inline" style="min-width:0;">
                  <span class="route-caret"></span>
                  <strong>${esc(label)}</strong>
                </span>
                <span class="row-inline" style="gap:6px;">
                  ${pickedInGroup ? `<span class="chip pos-chip">${esc(t("retro_group_picked", { n: pickedInGroup }))}</span>` : ""}
                  <span class="muted mono sm-text">${b.habits.length}</span>
                </span>
              </summary>
              <div class="habit-group-items retro-group-items">
                ${b.habits.map(renderOneRetroRow).join("")}
              </div>
            </details>`;
          })
          .join("");
      }
    }
  }
  const chosen = Object.entries(state.retroAmounts).filter(([, v]) => v !== "" && v != null && Number.isFinite(Number(v)) && Number(v) !== 0);
  const sumText = chosen.length
    ? chosen
        .map(([id, v]) => {
          const h = state.habits.find((x) => x.id === id);
          if (h && h.kind === "measure") return `${fmtNum(v)}${h.unit ? ` ${h.unit}` : ""} ${h.name}`;
          return `${Number(v) > 0 ? "+" : ""}${fmtNum(v)} ${h ? h.name : id}`;
        })
        .join(" · ")
    : t("retro_pick_hint");
  $("#retro-summary").textContent = sumText;
}

// ---- SETUP & ROUTING VIEW ----
function syncNudgeModeUI(mode) {
  $$("[data-nudge-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.nudgeMode === mode);
  });
}

function renderLanPairingPanel(pairInfo) {
  const lanClientFields = $("#sync-lan-client-fields");
  if (pairInfo && pairInfo.standalone) {
    $("#sync-qr-box").classList.add("hidden");
    $("#sync-pair-row").classList.add("hidden");
    if (lanClientFields) lanClientFields.classList.remove("hidden");
    $("#sync-hint-text").innerHTML = t("lan_standalone_html");
  } else if (pairInfo) {
    $("#sync-qr-box").classList.remove("hidden");
    $("#sync-pair-row").classList.remove("hidden");
    // On the local PC server itself, hide client-only LAN server/token inputs to avoid confusion
    if (lanClientFields) lanClientFields.classList.add("hidden");
    $("#sync-pair-url").value = pairInfo.primary_url || "";
    $("#sync-qr-box").innerHTML = pairInfo.qr_svg || `<span class="muted sm-text">QR</span>`;
  }
}

async function loadSetup(editId = null, opts = {}) {
  const pairPromise = api("/api/sync/info").catch(() => null);
  const e2eePromise = isStandaloneBrowserMode()
    ? Promise.resolve(window.DailyE2EE ? window.DailyE2EE.loadCfg() : null)
    : api("/api/e2ee/config").catch(() => null);
  const data = await api("/api/habits?include_archived=true");
  const all = data.habits || [];
  state.habits = all.filter((h) => !h.archived);
  state.archivedHabits = all.filter((h) => !!h.archived);
  state.edges = data.edges;
  state.graphEdges = data.edges;
  state.liquidByHabit = data.liquid || {};
  state.settings = data.settings || {};
  renderSetup(null, null);
  loadPatterns();
  if (editId) populateHabitForm(editId, { scroll: !opts.skipScroll });
  prefillRoutingFromTodayFocus(editId);
  pairPromise.then((pairInfo) => {
    if (pairInfo) renderLanPairingPanel(pairInfo);
  });
  e2eePromise.then((e2eeInfo) => {
    if (e2eeInfo) renderE2EEPanel(e2eeInfo);
  });
}

function findStrongestRollupPair(id, validIds) {
  const rollups = (state.edges || []).filter((e) => e.relation_type === "rollup");
  const out = rollups
    .filter((e) => e.source_id === id && validIds.has(e.target_id))
    .sort((a, b) => Math.abs(Number(b.weight || 0)) - Math.abs(Number(a.weight || 0)));
  if (out.length) return { src: id, dst: out[0].target_id };
  const inc = rollups
    .filter((e) => e.target_id === id && validIds.has(e.source_id))
    .sort((a, b) => Math.abs(Number(b.weight || 0)) - Math.abs(Number(a.weight || 0)));
  if (inc.length) return { src: inc[0].source_id, dst: id };
  return { src: id, dst: pickDefaultRouteTarget(id) };
}

function applyRoutingPairSelection(srcId, dstId, { openCluster = false } = {}) {
  if (!srcId || !dstId || srcId === dstId) return;
  const rfSrc = $("#rf-source");
  const rfDst = $("#rf-target");
  if (!rfSrc || !rfDst || rfSrc.options.length < 2) return;
  const editIdEl = $("#rf-edit-id");
  if (editIdEl) editIdEl.value = "";
  const cancelBtn = $("#btn-cancel-rollup");
  if (cancelBtn) cancelBtn.classList.add("hidden");
  rfSrc.value = srcId;
  rfDst.value = dstId;
  if ($("#hyp-source")) $("#hyp-source").value = srcId;
  if ($("#hyp-target")) $("#hyp-target").value = dstId;
  syncRollupExistingMatch({ autofill: true, resetMissing: true });
  if (openCluster && state.openRouteClusters && dstId) {
    state.openRouteClusters.add(dstId);
    renderRollupList();
  } else {
    highlightActiveRollupRow();
  }
}

function prefillRoutingFromTodayFocus(editId = null) {
  const habits = state.habits || [];
  if (habits.length < 2) return;
  const validIds = new Set(habits.map((h) => h.id));
  const toggled = (state.toggledFocus || []).filter((id) => validIds.has(id));
  const validEdit = editId && validIds.has(editId) ? editId : null;
  if (!toggled.length && !validEdit) return;

  const rollups = (state.edges || []).filter((e) => e.relation_type === "rollup");
  const findRollup = (a, b) => rollups.find((e) => e.source_id === a && e.target_id === b) || null;

  let srcId = null;
  let dstId = null;
  if (toggled.length >= 2) {
    if (validEdit) {
      const others = toggled.filter((id) => id !== validEdit);
      let best = null;
      for (const other of others) {
        const fwd = findRollup(validEdit, other);
        if (fwd && (!best || Math.abs(Number(fwd.weight || 0)) > best.mag)) {
          best = { src: validEdit, dst: other, mag: Math.abs(Number(fwd.weight || 0)) };
        }
        const rev = findRollup(other, validEdit);
        if (rev && (!best || Math.abs(Number(rev.weight || 0)) > best.mag)) {
          best = { src: other, dst: validEdit, mag: Math.abs(Number(rev.weight || 0)) };
        }
      }
      if (best) {
        srcId = best.src;
        dstId = best.dst;
      } else if (others.length) {
        srcId = validEdit;
        dstId = others[others.length - 1];
      }
    } else {
      let best = null;
      for (let i = 0; i < toggled.length; i++) {
        for (let j = i + 1; j < toggled.length; j++) {
          const a = toggled[i], b = toggled[j];
          const fwd = findRollup(a, b);
          if (fwd && (!best || Math.abs(Number(fwd.weight || 0)) > best.mag)) {
            best = { src: a, dst: b, mag: Math.abs(Number(fwd.weight || 0)) };
          }
          const rev = findRollup(b, a);
          if (rev && (!best || Math.abs(Number(rev.weight || 0)) > best.mag)) {
            best = { src: b, dst: a, mag: Math.abs(Number(rev.weight || 0)) };
          }
        }
      }
      if (best) {
        srcId = best.src;
        dstId = best.dst;
      } else {
        srcId = toggled[0];
        dstId = toggled[1];
      }
    }
  } else if (toggled.length === 1) {
    const a = toggled[0];
    if (validEdit && validEdit !== a) {
      if (findRollup(validEdit, a)) { srcId = validEdit; dstId = a; }
      else if (findRollup(a, validEdit)) { srcId = a; dstId = validEdit; }
      else { srcId = validEdit; dstId = a; }
    } else {
      ({ src: srcId, dst: dstId } = findStrongestRollupPair(a, validIds));
    }
  } else if (validEdit) {
    ({ src: srcId, dst: dstId } = findStrongestRollupPair(validEdit, validIds));
  }

  applyRoutingPairSelection(srcId, dstId, { openCluster: true });
}

function formatAnchorBadge(h) {
  const rt = (h.reminder_time || "").trim();
  if (!rt) return "";
  const days = String(h.reminder_days || "0,1,2,3,4,5,6")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const dayStr =
    days.length >= 7 ? "" : " · " + days.map((d) => weekdayShort(Number(d)) || d).join(",");
  return `<span class="chip">⏰ ${esc(rt)}${esc(dayStr)}</span>`;
}

function setReminderDaysUI(daysCsv) {
  const active = new Set(
    String(daysCsv || "0,1,2,3,4,5,6")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  $$("#hf-rem-days [data-wd]").forEach((b) => {
    b.classList.toggle("active", active.has(b.dataset.wd));
  });
}

function getReminderDaysCSV() {
  const chosen = $$("#hf-rem-days [data-wd].active").map((b) => b.dataset.wd);
  return chosen.length ? chosen.join(",") : "0,1,2,3,4,5,6";
}

function syncE2EEFieldsUI(provider) {
  $("#e2ee-gist-fields").classList.toggle("hidden", provider !== "gist");
  $("#e2ee-url-fields").classList.toggle("hidden", provider !== "url");
}

function renderE2EEPanel(cfg) {
  if (!cfg) return;
  const prov = cfg.provider || "gist";
  $("#e2ee-provider").value = prov;
  syncE2EEFieldsUI(prov);
  $("#e2ee-token").value = prov === "gist" ? cfg.auth_token || "" : "";
  $("#e2ee-gist-id").value = cfg.gist_id || "";
  $("#e2ee-url").value = cfg.endpoint_url || "";
  $("#e2ee-url-token").value = prov === "url" ? cfg.auth_token || "" : "";
  $("#e2ee-key").value = cfg.key_b64u || "";

  const pairUrl =
    (cfg.pairing && cfg.pairing.pair_url) ||
    (window.DailyE2EE && cfg.key_b64u ? window.DailyE2EE.buildPairingUrl(cfg) : "");
  const qrSvg =
    (cfg.pairing && cfg.pairing.qr_svg) ||
    (window.DailyQR && pairUrl ? window.DailyQR.toSvg(pairUrl) : "");

  if (pairUrl) {
    $("#e2ee-pair-wrap").classList.remove("hidden");
    $("#e2ee-pair-url").value = pairUrl;
    if (qrSvg) {
      $("#e2ee-qr-box").classList.remove("hidden");
      $("#e2ee-qr-box").innerHTML = qrSvg;
    } else {
      $("#e2ee-qr-box").classList.add("hidden");
    }
  } else {
    $("#e2ee-pair-wrap").classList.add("hidden");
  }

  const isActive = !!(cfg.enabled && cfg.key_b64u);
  state.e2eeActive = isActive;
  const setupDetails = $("#e2ee-setup-details");
  const setupSummary = $("#e2ee-setup-summary");
  if (setupDetails) {
    setupDetails.open = !isActive;
  }
  if (setupSummary) {
    setupSummary.textContent = t(isActive ? "sync_setup_summary_active" : "sync_setup_summary_unpaired");
  }

  if (isActive) {
    const ts = cfg.last_sync_at ? ` · ${t("sync_last", { ts: cfg.last_sync_at.slice(0, 16).replace("T", " ") })}` : "";
    const provLbl = prov === "gist" ? t("sync_prov_gist_short") : t("sync_prov_url_short");
    const gistTag = prov === "gist" && cfg.gist_id ? ` ${cfg.gist_id.slice(0, 6)}…` : "";
    const keyTag = ` · Key ${cfg.key_b64u.slice(0, 6)}…`;
    $("#e2ee-status-line").innerHTML = `<strong class="pos">${esc(t("sync_status_active"))}</strong> · ${esc(provLbl)}<span class="mono">${esc(gistTag)}${esc(keyTag)}</span>${esc(ts)}`;
  } else {
    $("#e2ee-status-line").innerHTML = t("sync_status_unpaired_html");
  }
}

function renderHabitGroupChips() {
  const box = $("#hf-group-chips");
  const inp = $("#hf-group");
  if (!box || !inp) return;
  const seen = new Set();
  const names = [];
  for (const h of [...(state.habits || []), ...(state.archivedHabits || [])]) {
    const g = String(h.group_name || "").trim();
    if (!g || seen.has(g.toLowerCase())) continue;
    seen.add(g.toLowerCase());
    names.push(g);
  }
  if (!names.length) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  const cur = inp.value.trim().toLowerCase();
  box.innerHTML = names
    .map(
      (g) =>
        `<button type="button" class="tag-suggest-chip${g.toLowerCase() === cur ? " selected" : ""}" data-hf-group-pick="${esc(g)}">${esc(g)}</button>`
    )
    .join("");
  box.classList.remove("hidden");
}

function renderSetupHabitList() {
  const list = $("#setup-habit-list");
  if (!list) return;
  $("#setup-habit-count").textContent = `(${state.habits.length})`;
  const rollups = (state.edges || []).filter((e) => e.relation_type === "rollup");
  const outMap = {};
  for (const e of rollups) {
    (outMap[e.source_id] ||= []).push(e);
  }
  if (!state.habits.length) {
    list.innerHTML = `<div class="muted sm-text">${esc(t("no_habits_yet"))}</div>`;
    return;
  }
  const rowHtml = (h) => {
    const outs = (outMap[h.id] || [])
      .map(
        (r) =>
          `<span class="chip ${edgeValenceChipClass(r.weight, habitKindById(r.target_id))}">→ ${r.weight >= 0 ? "+" : ""}${fmtNum(r.weight)} ${esc(r.target_name)}</span>`
      )
      .join("");
    return `
        <div class="list-row setup-drag-row" data-habit-id="${esc(h.id)}" data-orig-group="${esc(h.group_name || "")}" title="${esc(t("drag_reorder_title"))}">
          <div class="row-inline" style="flex:1;min-width:0;">
            <span class="ev-dot" style="background:${esc(h.color)}"></span>
            <strong>${esc(h.name)}</strong>
            <span class="badge ${esc(kindBadgeClass(h))}">${esc(kindBadgeText(h))}</span>
            ${outs}
            ${h.block_minutes ? `<span class="chip">⏱ ${h.block_minutes}m=1</span>` : ""}
            ${habitTapStep(h) !== 1 ? `<span class="chip">+${fmtNum(habitTapStep(h))} ${esc(h.unit || "x")}</span>` : ""}
            ${h.nudge_enabled ? `<span class="chip">Ping −${h.nudge_lead_min}m</span>` : ""}
            ${formatAnchorBadge(h)}
          </div>
          <div class="row-inline">
            <button type="button" class="btn ghost sm" data-setup-edit="${esc(h.id)}" title="${esc(t("btn_edit"))}">Edit</button>
          </div>
        </div>`;
  };

  const hasAnyGroup = state.habits.some((h) => String(h.group_name || "").trim() !== "");
  if (!hasAnyGroup) {
    list.innerHTML = state.habits.map(rowHtml).join("");
    return;
  }

  // Named groups always render cleanly above "Ohne Gruppe" (each group is collapsible & draggable!)
  const buckets = buildOrderedHabitBuckets(state.habits);
  list.innerHTML = buckets
    .map((b) => {
      const isOpen = !state.closedHabitGroups.has(b.key);
      const label = b.key ? b.key : t("habit_group_ungrouped");
      const dissolveBtn = b.key
        ? `<button type="button" class="group-dissolve-btn" data-dissolve-group="${esc(b.key)}" title="${esc(t("group_dissolve_title"))}" aria-label="${esc(t("group_dissolve_title"))}">×</button>`
        : "";
      return `
      <details class="habit-group" data-habit-group="${esc(b.key)}"${isOpen ? " open" : ""}>
        <summary class="habit-group-head" title="${esc(t("drag_reorder_title"))}">
          <span class="row-inline" style="min-width:0;">
            <span class="route-caret"></span>
            <strong>${esc(label)}</strong>
          </span>
          <span class="row-inline" style="gap:6px;">
            <span class="muted mono sm-text">${b.habits.length}</span>
            ${dissolveBtn}
          </span>
        </summary>
        <div class="habit-group-items" data-group-container="${esc(b.key)}">
          ${b.habits.map(rowHtml).join("")}
        </div>
      </details>`;
    })
    .join("");
}

function renderSetup(pairInfo = null, e2eeInfo = null) {
  renderSetupHabitList();
  renderHabitGroupChips();

  // Archived / finished temporary cards (books, completed projects)
  const archDetails = $("#archive-details");
  if (state.archivedHabits.length) {
    archDetails.classList.remove("hidden");
    $("#archive-count").textContent = `(${state.archivedHabits.length})`;
    $("#archive-habit-list").innerHTML = state.archivedHabits
      .map(
        (h) => `
      <div class="list-row">
        <div class="row-inline">
          <span class="ev-dot" style="background:${esc(h.color)};opacity:0.6"></span>
          <span class="muted">${esc(h.name)}</span>
        </div>
        <button type="button" class="btn ghost sm" data-unarchive-id="${esc(h.id)}">${esc(t("btn_restore"))}</button>
      </div>`
      )
      .join("");
  } else {
    archDetails.classList.add("hidden");
  }

  // Sync & Pairing info
  renderLanPairingPanel(pairInfo);
  $("#sync-custom-server").value = localStorage.getItem("daily_server_url") || "";
  $("#sync-custom-token").value = localStorage.getItem("daily_sync_token") || "";
  renderE2EEPanel(e2eeInfo);

  // Notification settings live here in Setup
  $("#set-interval").value = state.settings.checkin_interval_hours || "3";
  $("#set-qstart").value = state.settings.quiet_hours_start || "23";
  $("#set-qend").value = state.settings.quiet_hours_end || "8";
  $("#set-notif").checked = state.settings.notifications_enabled === "1";
  $("#set-followup").checked = state.settings.followup_enabled !== "0";
  const setTkEl = $("#set-task-nudges");
  if (setTkEl) setTkEl.checked = state.settings.task_nudges_enabled !== "0";
  syncNudgeModeUI(state.settings.nudge_mode || "observed");

  // Populate edge selects (prefer a sensible non-self target, e.g. a Mehr goal over a Weniger limit)
  const opts = state.habits.map((h) => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join("");
  ["#rf-source", "#rf-target", "#hyp-source", "#hyp-target"].forEach((sel) => {
    const el = $(sel);
    const prev = el.value;
    el.innerHTML = opts || `<option value="">${esc(t("need_habits_opt"))}</option>`;
    if (prev && state.habits.some((h) => h.id === prev)) el.value = prev;
  });
  if (state.habits.length >= 2) {
    if ($("#rf-source").value === $("#rf-target").value) {
      $("#rf-target").value = pickDefaultRouteTarget($("#rf-source").value);
    }
    if ($("#hyp-source").value === $("#hyp-target").value) {
      $("#hyp-target").value = pickDefaultRouteTarget($("#hyp-source").value);
    }
  }

  // Render rollup edges clustered by target habit (following your Habit order!)
  renderRollupList();
  renderRoutingGraph();

  // Render hypothesis edges
  const hyps = state.edges.filter((e) => e.relation_type === "hypothesis");
  $("#hyp-list").innerHTML = hyps.length
    ? hyps
        .map(
          (e) => `
      <div class="list-row">
        <div>
          <div class="row-inline">
            <strong>${esc(e.source_name)}</strong>
            <span class="chip">${esc(windowLabel(e.context_window))}</span>
            <span class="chip ${Math.abs(e.weight) < 1e-6 ? "" : edgeValenceChipClass(e.weight, habitKindById(e.target_id))}">${esc(Math.abs(e.weight) < 1e-6 ? t("hyp_open") : e.weight > 0 ? t("hyp_pos") : t("hyp_neg"))}</span>
            <span class="arrow">→</span>
            <strong>${esc(e.target_name)}</strong>
          </div>
          ${e.note ? `<div class="muted sm-text">${esc(e.note)}</div>` : ""}
        </div>
        <div class="row-inline">
          <button class="btn ghost sm" data-edit-hyp="${e.id}" title="${esc(t("edit_edge_title"))}">Edit</button>
          <button class="btn ghost sm" data-del-edge="${e.id}" title="${esc(t("del_title"))}">✕</button>
        </div>
      </div>`
        )
        .join("")
    : `<div class="muted sm-text">${esc(t("no_hyps"))}</div>`;
  resetRollupForm();
  resetHypForm();
  renderHabitColorSwatches();
}

function renderRollupList({ keepAcClosed = false } = {}) {
  const box = $("#rollup-list");
  if (!box) return;
  const isAiRouting = false;
  const srcEdges = state.edges || [];
  const rollups = srcEdges.filter((e) => e.relation_type === "rollup");
  if (!rollups.length) {
    box.innerHTML = `<div class="muted sm-text">${esc(t("no_rollups"))}</div>`;
    return;
  }
  const habitById = {};
  const orderIdx = {};
  (state.habits || []).forEach((h, i) => {
    habitById[h.id] = h;
    orderIdx[h.id] = i;
  });
  (state.archivedHabits || []).forEach((h, i) => {
    if (!habitById[h.id]) {
      habitById[h.id] = h;
      orderIdx[h.id] = 10000 + i;
    }
  });

  const q = (state.routeFilterQuery || "").trim().toLowerCase();
  const focusId = state.graphFocusHabitId && habitById[state.graphFocusHabitId] ? state.graphFocusHabitId : null;
  const focusHabit = focusId ? habitById[focusId] : null;
  let filteredRollups = focusId
    ? rollups.filter((e) => e.source_id === focusId || e.target_id === focusId)
    : rollups;
  if (q) {
    filteredRollups = filteredRollups.filter(
      (e) =>
        String(e.source_name || "").toLowerCase().includes(q) ||
        String(e.target_name || "").toLowerCase().includes(q)
    );
  }

  const activeEditEdgeId = $("#rf-edit-id")?.value || "";
  const sortEdgeList = (list) => {
    list.sort((a, b) => {
      const aPos = Number(a.weight) >= 0 ? 0 : 1;
      const bPos = Number(b.weight) >= 0 ? 0 : 1;
      if (aPos !== bPos) return aPos - bPos;
      const magDiff = Math.abs(Number(b.weight)) - Math.abs(Number(a.weight));
      if (Math.abs(magDiff) > 1e-6) return magDiff;
      const sa = orderIdx[a.source_id] ?? 99999;
      const sb = orderIdx[b.source_id] ?? 99999;
      if (sa !== sb) return sa - sb;
      return String(a.source_name || "").localeCompare(String(b.source_name || ""));
    });
  };
  const renderCountSummary = (edgesList, kindForValence) => {
    const posCnt = edgesList.filter((e) => Number(e.weight) >= 0).length;
    const negCnt = edgesList.length - posCnt;
    const posCls = kindForValence === "max" ? "neg" : kindForValence === "min" ? "pos" : "muted";
    const negCls = kindForValence === "max" ? "pos" : kindForValence === "min" ? "neg" : "muted";
    return [
      posCnt ? `<span class="${posCls}">+${posCnt}</span>` : "",
      negCnt ? `<span class="${negCls}">−${negCnt}</span>` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const renderEdgeRow = (e, dir = "in") => {
    const hasManualId = e.id != null && e.id !== "";
    const isAiPure = !hasManualId && !!e.is_ai;
    const hasPriorDiff =
      isAiRouting &&
      e.prior_weight != null &&
      Math.abs(Number(e.weight) - Number(e.prior_weight)) > 1e-4;
    const isAiChip = isAiRouting && (!!e.is_ai || hasPriorDiff);
    const aiPrefix = isAiChip ? `${t("mode_ai")} ` : "";
    const priorHint = hasPriorDiff
      ? `<span class="muted sm-text mono" title="${esc(`Prior: ${e.prior_weight >= 0 ? "+" : ""}${fmtNum(e.prior_weight)} → ${t("mode_ai")}: ${e.weight >= 0 ? "+" : ""}${fmtNum(e.weight)}`)}">(${e.prior_weight >= 0 ? "+" : ""}${fmtNum(e.prior_weight)})</span>`
      : "";
    const isEditing = hasManualId && activeEditEdgeId && String(activeEditEdgeId) === String(e.id);
    const dstH = habitById[e.target_id];
    const tKind = (dstH && dstH.kind) || "neutral";
    const rowAttrs = hasManualId
      ? `class="route-cluster-row is-clickable${isEditing ? " is-editing" : ""}" data-edit-rollup="${e.id}" title="${esc(t("edit_edge_title"))}"`
      : `class="route-cluster-row is-ai-edge" title="TabPFN Live-Routing"`;
    const actionsHtml = hasManualId
      ? `<div class="row-inline">
              <button type="button" class="btn ghost sm" data-edit-rollup="${e.id}" title="${esc(t("edit_edge_title"))}">Edit</button>
              <button type="button" class="btn ghost sm" data-del-edge="${e.id}" title="${esc(t("del_title"))}">✕</button>
            </div>`
      : `<div class="row-inline"><span class="muted sm-text mono">TabPFN</span></div>`;
    if (dir === "out") {
      const dColor = (dstH && dstH.color) || "var(--muted)";
      const dName = e.target_name || (dstH && dstH.name) || e.target_id;
      return `
          <div ${rowAttrs}>
            <div class="row-inline" style="min-width:0;">
              <span class="arrow">→</span>
              <span class="ev-dot" style="background:${esc(dColor)}"></span>
              <strong>${esc(dName)}</strong>
              <span class="chip ${edgeValenceChipClass(e.weight, tKind, isAiChip)}">${aiPrefix}${e.weight >= 0 ? "+" : ""}${fmtNum(e.weight)}</span>
              ${priorHint}
            </div>
            ${actionsHtml}
          </div>`;
    }
    const srcH = habitById[e.source_id];
    const sColor = (srcH && srcH.color) || "var(--muted)";
    return `
          <div ${rowAttrs}>
            <div class="row-inline" style="min-width:0;">
              <span class="ev-dot" style="background:${esc(sColor)}"></span>
              <strong>${esc(e.source_name || (srcH && srcH.name) || e.source_id)}</strong>
              <span class="chip ${edgeValenceChipClass(e.weight, tKind, isAiChip)}">${aiPrefix}${e.weight >= 0 ? "+" : ""}${fmtNum(e.weight)}</span>
              ${priorHint}
            </div>
            ${actionsHtml}
          </div>`;
  };

  // When searching or graph-focusing a single habit, show BOTH directions cleanly side-by-side (incoming -> X, outgoing X -> ...)
  let spotlightHabit = focusHabit;
  if (!spotlightHabit && q) {
    const allH = Object.values(habitById);
    const exact = allH.find((h) => String(h.name || "").toLowerCase() === q);
    if (exact) {
      spotlightHabit = exact;
    } else {
      const linkedHabitIds = new Set();
      for (const e of filteredRollups) {
        linkedHabitIds.add(e.source_id);
        linkedHabitIds.add(e.target_id);
      }
      const matchedLinked = allH.filter(
        (h) => linkedHabitIds.has(h.id) && String(h.name || "").toLowerCase().includes(q)
      );
      if (matchedLinked.length === 1) spotlightHabit = matchedLinked[0];
    }
  }

  let spotlightHtml = "";
  let remainingRollups = filteredRollups;
  if (spotlightHabit && filteredRollups.length) {
    const inEdges = filteredRollups.filter((e) => e.target_id === spotlightHabit.id);
    const outEdges = filteredRollups.filter((e) => e.source_id === spotlightHabit.id);
    if (inEdges.length || outEdges.length) {
      remainingRollups = filteredRollups.filter(
        (e) => e.target_id !== spotlightHabit.id && e.source_id !== spotlightHabit.id
      );
      const mColor = spotlightHabit.color || "var(--muted)";
      const mBadge =
        spotlightHabit.kind !== "neutral"
          ? `<span class="badge ${esc(kindBadgeClass(spotlightHabit))}">${esc(kindBadgeText(spotlightHabit))}</span>`
          : "";
      const parts = [];
      if (inEdges.length) {
        sortEdgeList(inEdges);
        parts.push(`
      <details class="route-cluster" data-route-target="${esc(spotlightHabit.id)}" open>
        <summary class="route-cluster-head">
          <div class="row-inline" style="min-width:0;">
            <span class="route-caret"></span>
            <span class="arrow">→</span>
            <span class="ev-dot" style="background:${esc(mColor)}"></span>
            <strong>${esc(spotlightHabit.name)}</strong>
            ${mBadge}
          </div>
          <span class="mono sm-text muted">${renderCountSummary(inEdges, spotlightHabit.kind || "neutral")}</span>
        </summary>
        <div class="route-cluster-items">${inEdges.map((e) => renderEdgeRow(e, "in")).join("")}</div>
      </details>`);
      }
      if (outEdges.length) {
        sortEdgeList(outEdges);
        const outCountTxt =
          outEdges.length === 1 ? t("route_rules_one") : t("route_rules_many", { n: outEdges.length });
        parts.push(`
      <details class="route-cluster route-cluster-out" data-route-source="${esc(spotlightHabit.id)}" open>
        <summary class="route-cluster-head">
          <div class="row-inline" style="min-width:0;">
            <span class="route-caret"></span>
            <span class="ev-dot" style="background:${esc(mColor)}"></span>
            <strong>${esc(spotlightHabit.name)}</strong>
            <span class="arrow">→</span>
            <span class="muted sm-text">${esc(t("route_dir_out", { name: "" }).trim())}</span>
          </div>
          <span class="mono sm-text muted">${esc(outCountTxt)}</span>
        </summary>
        <div class="route-cluster-items">${outEdges.map((e) => renderEdgeRow(e, "out")).join("")}</div>
      </details>`);
      }
      spotlightHtml = parts.join("");
    }
  }

  const groupsMap = new Map();
  for (const e of remainingRollups) {
    if (!groupsMap.has(e.target_id)) {
      groupsMap.set(e.target_id, {
        target_id: e.target_id,
        target_name: e.target_name || (habitById[e.target_id] && habitById[e.target_id].name) || e.target_id,
        target: habitById[e.target_id] || null,
        edges: [],
      });
    }
    groupsMap.get(e.target_id).edges.push(e);
  }

  const groups = Array.from(groupsMap.values()).sort((a, b) => {
    const oa = orderIdx[a.target_id] ?? 99999;
    const ob = orderIdx[b.target_id] ?? 99999;
    if (oa !== ob) return oa - ob;
    return a.target_name.localeCompare(b.target_name);
  });

  const autoOpen = rollups.length <= 8;
  const showTools = !focusId && (rollups.length >= 4 || groups.length >= 2 || !!q);
  const allCurrentlyOpen =
    (groups.length > 0 || !!spotlightHtml) &&
    groups.every((g) =>
      q || focusId
        ? true
        : state.routeClustersAllOpen !== null
          ? state.routeClustersAllOpen
          : autoOpen || state.openRouteClusters.has(g.target_id)
    );

  const focusBannerHtml = focusHabit
    ? `<div class="graph-focus-banner">
        <span class="row-inline" style="gap:7px;min-width:0;">
          <span class="ev-dot" style="background:${esc(focusHabit.color || "var(--accent)")}"></span>
          <strong>${esc(t("route_graph_focus", { name: focusHabit.name }))}</strong>
        </span>
        <button type="button" class="btn ghost sm" id="btn-clear-graph-focus" title="${esc(t("btn_close"))}">✕</button>
      </div>`
    : "";

  const toolsHtml = showTools
    ? `<div class="route-tools-bar">
      <div class="ac-wrap" style="flex:1;min-width:120px;">
        <input type="text" id="route-filter-input" class="filter-search" autocomplete="off" style="width:100%;" value="${esc(state.routeFilterQuery)}" placeholder="${esc(t("route_filter_ph"))}" />
        <div id="route-filter-ac" class="ac-list hidden" role="listbox"></div>
      </div>
        <button type="button" class="btn ghost sm" id="btn-toggle-all-routes">${esc(t(allCurrentlyOpen ? "route_collapse_all" : "route_expand_all"))}</button>
      </div>`
    : "";

  const otherClustersHtml = groups
    .map((g) => {
      sortEdgeList(g.edges);
      const tColor = (g.target && g.target.color) || "var(--muted)";
      const tBadge =
        g.target && g.target.kind !== "neutral"
          ? `<span class="badge ${esc(kindBadgeClass(g.target))}">${esc(kindBadgeText(g.target))}</span>`
          : "";
      const tKind = (g.target && g.target.kind) || "neutral";
      const countSummary = renderCountSummary(g.edges, tKind);
      const isOpen =
        q || focusId
          ? true
          : state.routeClustersAllOpen !== null
            ? state.routeClustersAllOpen
            : autoOpen || state.openRouteClusters.has(g.target_id);
      const rowsHtml = g.edges.map((e) => renderEdgeRow(e, "in")).join("");
      return `
      <details class="route-cluster" data-route-target="${esc(g.target_id)}"${isOpen ? " open" : ""}>
        <summary class="route-cluster-head">
          <div class="row-inline" style="min-width:0;">
            <span class="route-caret"></span>
            <span class="arrow">→</span>
            <span class="ev-dot" style="background:${esc(tColor)}"></span>
            <strong>${esc(g.target_name)}</strong>
            ${tBadge}
          </div>
          <span class="mono sm-text muted">${countSummary}</span>
        </summary>
        <div class="route-cluster-items">${rowsHtml}</div>
      </details>`;
    })
    .join("");

  const clustersHtml =
    spotlightHtml || otherClustersHtml
      ? spotlightHtml + otherClustersHtml
      : `<div class="muted sm-text">${esc(
          focusHabit ? t("route_no_edges_for", { name: focusHabit.name }) : t("route_no_match")
        )}</div>`;

  // Preserve search focus & caret when filtering live
  const wasFocused = document.activeElement && document.activeElement.id === "route-filter-input";
  const selStart = wasFocused ? document.activeElement.selectionStart : null;
  box.innerHTML = focusBannerHtml + toolsHtml + clustersHtml;
  if (wasFocused) {
    const inp = $("#route-filter-input");
    if (inp) {
      inp.focus();
      if (selStart != null && !keepAcClosed) inp.setSelectionRange(selStart, selStart);
      if (keepAcClosed) {
        routeAcIdx = -1;
        hideFilterAutocomplete("#route-filter-ac");
      } else {
        routeAcIdx = renderFilterAutocomplete("#route-filter-input", "#route-filter-ac", "routes", -1);
      }
    }
  }
}

const DEFAULT_HABIT_SWATCHES = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0d9488", "#475569"];
const RECENT_COLORS_KEY = "daily_recent_colors";
let qcColorDirty = false;
let routingGraph = null;
let graphShowHyps = false;
let graphOnlyLinked = false;
let graphOpenInitialized = false;

function ensureRoutingGraph() {
  if (routingGraph || !window.DailyForceGraph) return routingGraph;
  const canvas = $("#routing-graph-canvas");
  if (!canvas) return null;
  routingGraph = window.DailyForceGraph.create({
    canvas,
    readoutEl: $("#routing-graph-readout"),
    t,
    onSelectChange: (habitId) => {
      state.graphFocusHabitId = habitId || null;
      renderRollupList();
    },
    onNodeAction: (act, habitId) => {
      if (act === "edit") {
        populateHabitForm(habitId);
        return;
      }
      if (act === "src" || act === "dst") {
        const sel = act === "src" ? $("#rf-source") : $("#rf-target");
        const other = act === "src" ? $("#rf-target") : $("#rf-source");
        if (sel) {
          sel.value = habitId;
          if (other && other.value === habitId) {
            other.value = pickDefaultRouteTarget(habitId);
          }
          syncRollupExistingMatch({ autofill: true });
          const form = $("#rollup-form");
          if (form) form.scrollIntoView({ behavior: "smooth", block: "center" });
          toast(
            `${(state.habits.find((h) => h.id === habitId) || {}).name || ""} → ${
              act === "src" ? t("graph_set_src") : t("graph_set_dst")
            }`
          );
        }
      }
    },
  });
  return routingGraph;
}

function renderRoutingGraph(reheat = 0.5) {
  const panel = $("#routing-graph-panel");
  const metaEl = $("#graph-meta");
  const rollups = (state.edges || []).filter((e) => e.relation_type === "rollup");
  if (metaEl) {
    metaEl.textContent = t("graph_meta", { h: (state.habits || []).length, e: rollups.length });
  }
  if (!panel) return;
  if (!graphOpenInitialized) {
    graphOpenInitialized = true;
    const saved = localStorage.getItem("daily_graph_open");
    if (saved === "1") panel.open = true;
    else if (saved === "0") panel.open = false;
    else panel.open = window.innerWidth >= 920 && rollups.length >= 1;
  }
  if (!panel.open) return;
  const g = ensureRoutingGraph();
  if (!g) return;
  g.update({
    habits: state.habits || [],
    edges: [...(state.edges || []), ...(state.patterns || [])],
    todayHabits: (state.todayData && state.todayData.habits) || [],
    liquidByHabit: state.liquidByHabit || {},
    reheat,
  });
  if (!g._didFirstFit) {
    g._didFirstFit = true;
    setTimeout(() => {
      if (routingGraph && panel.open) routingGraph.fit();
    }, 420);
  }
}

function normalizeHexColor(val) {
  const s = String(val || "").trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) ? s : "";
}

function getStoredRecentColors() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.map(normalizeHexColor).filter(Boolean);
  } catch {
    return [];
  }
}

function getRecentHabitPalette(limit = 5) {
  const seen = new Set();
  const palette = [];
  const push = (hex) => {
    const c = normalizeHexColor(hex);
    if (!c || seen.has(c)) return;
    seen.add(c);
    palette.push(c);
  };
  for (const c of getStoredRecentColors()) push(c);
  const allHabits = [...(state.habits || []), ...(state.archivedHabits || [])].sort((a, b) =>
    String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))
  );
  for (const h of allHabits) push(h.color);
  for (const c of DEFAULT_HABIT_SWATCHES) push(c);
  return palette.slice(0, limit);
}

function getDefaultHabitColor() {
  return getRecentHabitPalette(1)[0] || "#2563eb";
}

function syncQuickCreateColor(hex) {
  const inp = $("#qc-color");
  const wrap = $("#qc-color-wrap");
  if (!inp && !wrap) return;
  const col = normalizeHexColor(hex) || getDefaultHabitColor();
  if (inp) inp.value = col;
  if (wrap) wrap.style.background = col;
}

function rememberHabitColor(hex) {
  const c = normalizeHexColor(hex);
  if (!c) return;
  const next = [c, ...getStoredRecentColors().filter((x) => x !== c)].slice(0, 12);
  try {
    localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next));
  } catch {}
  renderHabitColorSwatches();
}

function syncActiveColorSwatch() {
  const inp = $("#hf-color");
  if (!inp) return;
  const cur = normalizeHexColor(inp.value);
  $$("#hf-colors .swatch").forEach((sw) => {
    sw.classList.toggle("active", normalizeHexColor(sw.dataset.color) === cur);
  });
}

function renderHabitColorSwatches() {
  const box = $("#hf-colors");
  const finalSwatches = getRecentHabitPalette(5);
  if (box) {
    box.querySelectorAll(".swatch").forEach((el) => el.remove());
    for (const c of finalSwatches) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch";
      btn.dataset.color = c;
      btn.style.background = c;
      btn.title = c;
      btn.setAttribute("aria-label", c);
      box.appendChild(btn);
    }
    syncActiveColorSwatch();
  }
  if (!qcColorDirty) syncQuickCreateColor(finalSwatches[0]);
}

function highlightActiveRollupRow() {
  const activeId = String($("#rf-edit-id")?.value || "");
  $$("#rollup-list .route-cluster-row[data-edit-rollup]").forEach((row) => {
    row.classList.toggle("is-editing", Boolean(activeId && row.dataset.editRollup === activeId));
  });
}

function syncRollupExistingMatch({ autofill = false, resetMissing = false } = {}) {
  const hint = $("#rf-existing-hint");
  const saveBtn = $("#btn-save-rollup");
  const editId = $("#rf-edit-id")?.value;
  if (editId) {
    if (hint) hint.classList.add("hidden");
    return;
  }
  const srcId = $("#rf-source")?.value;
  const dstId = $("#rf-target")?.value;
  const existing =
    srcId && dstId && srcId !== dstId
      ? (state.edges || []).find(
          (e) => e.relation_type === "rollup" && e.source_id === srcId && e.target_id === dstId
        )
      : null;
  if (existing) {
    const w = Number(existing.weight || 0);
    if (autofill) {
      if ($("#rf-sign")) $("#rf-sign").value = w >= 0 ? "1" : "-1";
      if ($("#rf-weight")) $("#rf-weight").value = String(Math.max(0.05, Math.round(Math.abs(w) * 100) / 100));
    }
    if (hint) {
      hint.innerHTML = `<span class="chip ${edgeValenceChipClass(w, habitKindById(dstId))}">${w >= 0 ? "+" : ""}${fmtNum(w)}</span><span>${esc(t("rf_existing_edge"))}</span>`;
      hint.classList.remove("hidden");
    }
    if (saveBtn) saveBtn.textContent = t("btn_update");
  } else {
    if (resetMissing) {
      if ($("#rf-sign")) $("#rf-sign").value = "1";
      if ($("#rf-weight")) $("#rf-weight").value = "1";
    }
    if (hint) hint.classList.add("hidden");
    if (saveBtn) saveBtn.textContent = t("btn_connect");
  }
}

function resetRollupForm() {
  const idEl = $("#rf-edit-id");
  if (idEl) idEl.value = "";
  const signEl = $("#rf-sign");
  if (signEl) signEl.value = "1";
  const wEl = $("#rf-weight");
  if (wEl) wEl.value = "1";
  const saveBtn = $("#btn-save-rollup");
  if (saveBtn) saveBtn.textContent = t("btn_connect");
  const cancelBtn = $("#btn-cancel-rollup");
  if (cancelBtn) cancelBtn.classList.add("hidden");
  highlightActiveRollupRow();
  syncRollupExistingMatch({ autofill: true });
}

function populateRollupForm(edge) {
  if (!edge) return;
  $("#rf-edit-id").value = edge.id;
  $("#rf-source").value = edge.source_id;
  $("#rf-sign").value = edge.weight >= 0 ? "1" : "-1";
  $("#rf-weight").value = String(Math.max(0.05, Math.round(Math.abs(Number(edge.weight || 1)) * 100) / 100));
  $("#rf-target").value = edge.target_id;
  $("#btn-save-rollup").textContent = t("btn_save");
  $("#btn-cancel-rollup").classList.remove("hidden");
  const hint = $("#rf-existing-hint");
  if (hint) hint.classList.add("hidden");
  highlightActiveRollupRow();
  const form = $("#rollup-form");
  if (form && typeof form.scrollIntoView === "function") {
    form.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  $("#rf-weight").focus();
  $("#rf-weight").select();
}

function resetHypForm() {
  const idEl = $("#hyp-edit-id");
  if (idEl) idEl.value = "";
  const saveBtn = $("#btn-save-hyp");
  if (saveBtn) saveBtn.textContent = t("btn_save_hyp");
  const cancelBtn = $("#btn-cancel-hyp");
  if (cancelBtn) cancelBtn.classList.add("hidden");
}

function populateHypForm(edge) {
  if (!edge) return;
  $("#hyp-edit-id").value = edge.id;
  $("#hyp-source").value = edge.source_id;
  $("#hyp-window").value = edge.context_window || "any";
  $("#hyp-sign").value = Math.abs(edge.weight) < 1e-6 ? "0" : edge.weight > 0 ? "1" : "-1";
  $("#hyp-target").value = edge.target_id;
  $("#hyp-note").value = edge.note || "";
  $("#btn-save-hyp").textContent = t("btn_save");
  $("#btn-cancel-hyp").classList.remove("hidden");
  $("#hyp-note").focus();
}

let hfMatchActiveIdx = -1;

function clearHabitNameMatches() {
  hfMatchActiveIdx = -1;
  const box = $("#hf-name-matches");
  if (!box) return;
  box.classList.add("hidden");
  box.innerHTML = "";
}

async function selectHabitNameMatch(hid, isArch) {
  clearHabitNameMatches();
  if (isArch) {
    try {
      await api(`/api/habits/${encodeURIComponent(hid)}`, {
        method: "PATCH",
        body: JSON.stringify({ archived: false }),
      });
      toast(t("habit_restored"));
      await loadSetup();
      populateHabitForm(hid);
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  } else {
    populateHabitForm(hid);
  }
}

function syncHabitNameMatchActiveUI() {
  const items = $$("#hf-name-matches .name-match-item");
  items.forEach((el, i) => el.classList.toggle("is-active", i === hfMatchActiveIdx));
  if (hfMatchActiveIdx >= 0 && items[hfMatchActiveIdx]) {
    items[hfMatchActiveIdx].scrollIntoView({ block: "nearest" });
  }
}

function renderHabitNameMatches(opts = {}) {
  const box = $("#hf-name-matches");
  const inp = $("#hf-name");
  if (!box || !inp) return;
  const curId = $("#hf-id").value;
  const q = inp.value.trim().toLowerCase();
  // When currently editing a card and its name still matches itself verbatim, stay quiet unless user explicitly asks (ArrowDown)
  const curEditing = curId ? (state.habits || []).find((h) => h.id === curId) : null;
  if (!opts.forceAll && curEditing && String(curEditing.name || "").toLowerCase() === q) {
    clearHabitNameMatches();
    return;
  }
  if (!q && !opts.forceAll) {
    clearHabitNameMatches();
    return;
  }
  const pool = [
    ...(state.habits || []).map((h, i) => ({ h, archived: false, order: i })),
    ...(state.archivedHabits || []).map((h, i) => ({ h, archived: true, order: 10000 + i })),
  ].filter((x) => x.h.id !== curId && (!q || String(x.h.name || "").toLowerCase().includes(q) || String(x.h.group_name || "").toLowerCase().includes(q)));

  if (!pool.length) {
    clearHabitNameMatches();
    return;
  }

  pool.sort((a, b) => {
    const na = String(a.h.name || "").toLowerCase();
    const nb = String(b.h.name || "").toLowerCase();
    const ea = q ? (na === q ? 0 : na.startsWith(q) ? 1 : 2) : 2;
    const eb = q ? (nb === q ? 0 : nb.startsWith(q) ? 1 : 2) : 2;
    if (ea !== eb) return ea - eb;
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    return a.order - b.order;
  });

  const shown = pool.slice(0, 8);
  const exactIdx = q ? shown.findIndex((x) => String(x.h.name || "").toLowerCase() === q) : -1;
  hfMatchActiveIdx = exactIdx >= 0 ? exactIdx : opts.autoSelectFirst ? 0 : -1;

  box.innerHTML = shown
    .map(({ h, archived }, idx) => {
      const exact = q && String(h.name || "").toLowerCase() === q;
      const badge =
        h.kind !== "neutral"
          ? `<span class="badge ${esc(kindBadgeClass(h))}">${esc(kindBadgeText(h))}</span>`
          : "";
      const cta = archived
        ? t("hf_match_restore")
        : exact
          ? t("hf_match_exists")
          : "Edit →";
      return `
      <button type="button" class="name-match-item${exact ? " is-exact" : ""}${idx === hfMatchActiveIdx ? " is-active" : ""}" data-match-habit="${esc(h.id)}" data-match-archived="${archived ? "1" : "0"}">
        <span class="row-inline" style="min-width:0;">
          <span class="ev-dot" style="background:${esc(h.color || "var(--muted)")};${archived ? "opacity:0.55;" : ""}"></span>
          <strong>${esc(h.name)}</strong>
          ${badge}
        </span>
        <span class="name-match-cta">${esc(cta)}</span>
      </button>`;
    })
    .join("");
  box.classList.remove("hidden");
}

function buildFilterSuggestions(query, mode = "today") {
  const q = String(query || "").trim().toLowerCase();
  const list = state.habits || [];
  if (mode === "routes") {
    const rollups = (state.edges || []).filter((e) => e.relation_type === "rollup");
    const habitById = {};
    for (const h of list) habitById[h.id] = h;
    for (const h of state.archivedHabits || []) {
      if (!habitById[h.id]) habitById[h.id] = h;
    }
    const edgeCountByHabit = new Map();
    for (const e of rollups) {
      edgeCountByHabit.set(e.source_id, (edgeCountByHabit.get(e.source_id) || 0) + 1);
      edgeCountByHabit.set(e.target_id, (edgeCountByHabit.get(e.target_id) || 0) + 1);
    }

    const habItems = [];
    const seenH = new Set();
    for (const h of list) {
      const cnt = edgeCountByHabit.get(h.id) || 0;
      if (!cnt) continue;
      const low = String(h.name || "").toLowerCase();
      if (!q || low.includes(q)) {
        const k = `h:${low}`;
        if (seenH.has(k)) continue;
        seenH.add(k);
        const rank = q ? (low === q ? 0 : low.startsWith(q) ? 1 : 2) : 2;
        habItems.push({
          kind: "habit",
          label: h.name,
          value: h.name,
          color: h.color,
          meta: cnt === 1 ? t("route_rules_one") : t("route_rules_many", { n: cnt }),
          rank,
          cnt,
        });
      }
    }
    habItems.sort((a, b) => a.rank - b.rank || b.cnt - a.cnt || a.label.localeCompare(b.label));

    const edgeItems = [];
    for (const e of rollups) {
      const sName = String(e.source_name || (habitById[e.source_id] && habitById[e.source_id].name) || e.source_id);
      const dName = String(e.target_name || (habitById[e.target_id] && habitById[e.target_id].name) || e.target_id);
      const sLow = sName.toLowerCase();
      const dLow = dName.toLowerCase();
      const pairHay = `${sLow} ${dLow} ${sLow} -> ${dLow} ${sLow} → ${dLow}`;
      if (q && !sLow.includes(q) && !dLow.includes(q) && !pairHay.includes(q)) continue;
      const dstH = habitById[e.target_id];
      const srcH = habitById[e.source_id];
      const tKind = (dstH && dstH.kind) || "neutral";
      const w = Number(e.weight || 0);
      const exactSide = q && (sLow === q || dLow === q);
      const startsSide = q && (sLow.startsWith(q) || dLow.startsWith(q));
      const rank = q ? (exactSide ? 0 : startsSide ? 1 : 2) : 2;
      edgeItems.push({
        kind: "edge",
        edgeId: e.id,
        label: `${sName} → ${dName}`,
        value: `${sName} → ${dName}`,
        color: (srcH && srcH.color) || "var(--muted)",
        targetColor: (dstH && dstH.color) || "var(--muted)",
        meta: `${w >= 0 ? "+" : ""}${fmtNum(w)}`,
        metaCls: edgeValenceChipClass(w, tKind),
        mag: Math.abs(w),
        rank,
      });
    }
    edgeItems.sort((a, b) => a.rank - b.rank || b.mag - a.mag || a.label.localeCompare(b.label));

    const topHabits = habItems.slice(0, q ? 3 : 4);
    const maxEdges = q ? 10 : 6;
    return [...topHabits, ...edgeItems.slice(0, maxEdges)];
  }

  const items = [];
  const seen = new Set();
  for (const h of list) {
    if (!q || h.name.toLowerCase().includes(q)) {
      const k = `h:${h.name.toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        const rank = q ? (h.name.toLowerCase() === q ? 0 : h.name.toLowerCase().startsWith(q) ? 1 : 2) : 2;
        items.push({ label: h.name, value: h.name, color: h.color, meta: kindBadgeText(h), rank });
      }
    }
  }
  if (mode === "today") {
    for (const h of list) {
      const grp = String(h.group_name || "").trim();
      if (!grp) continue;
      if (!q || grp.toLowerCase().includes(q)) {
        const k = `g:${grp.toLowerCase()}`;
        if (!seen.has(k)) {
          seen.add(k);
          const rank = q ? (grp.toLowerCase().startsWith(q) ? 1.5 : 2.5) : 3;
          items.push({ label: grp, value: grp, color: "var(--muted)", meta: t("groups"), rank });
        }
      }
    }
    if (q) {
      for (const tk of state.tasks || []) {
        if (tk.done_at) continue;
        const title = String(tk.title || "").trim();
        if (!title) continue;
        const low = title.toLowerCase();
        if (low.includes(q)) {
          const k = `tk:${low}`;
          if (!seen.has(k)) {
            seen.add(k);
            const rank = low === q ? 0.2 : low.startsWith(q) ? 1.2 : 2.2;
            items.push({
              label: title,
              value: title,
              color: tk.habit_color || "var(--accent)",
              meta: t("ac_task_meta"),
              rank,
            });
          }
        }
      }
    }
  }
  items.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  return items.slice(0, 7);
}

let todayAcIdx = -1;
let routeAcIdx = -1;

function renderFilterAutocomplete(inputSel, boxSel, mode, activeIdxRef, opts = {}) {
  const inp = $(inputSel);
  const box = $(boxSel);
  if (!inp || !box) return -1;
  const q = inp.value.trim();
  if (!q && !opts.forceAll) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return -1;
  }
  const items = buildFilterSuggestions(q, mode);
  // Hide if single exact non-edge match already equals current input value
  if (
    !items.length ||
    (items.length === 1 && items[0].kind !== "edge" && items[0].value.toLowerCase() === q.toLowerCase())
  ) {
    box.classList.add("hidden");
    box.innerHTML = "";
    return -1;
  }
  const nextIdx = activeIdxRef >= 0 && activeIdxRef < items.length ? activeIdxRef : opts.autoSelectFirst ? 0 : -1;
  box.innerHTML = items
    .map((it, idx) => {
      if (it.kind === "edge") {
        return `
      <button type="button" class="ac-item ac-item-edge${idx === nextIdx ? " is-active" : ""}" data-ac-edge="${esc(it.edgeId)}">
        <span class="row-inline" style="min-width:0;gap:6px;">
          <span class="ev-dot" style="background:${esc(it.color)}"></span>
          <span class="ac-label">${esc(it.label)}</span>
          <span class="ev-dot" style="background:${esc(it.targetColor)}"></span>
        </span>
        <span class="chip ${esc(it.metaCls)}">${esc(it.meta)}</span>
      </button>`;
      }
      return `
      <button type="button" class="ac-item${idx === nextIdx ? " is-active" : ""}" data-ac-val="${esc(it.value)}">
        <span class="row-inline" style="min-width:0;gap:7px;">
          <span class="ev-dot" style="background:${esc(it.color)}"></span>
          <span class="ac-label">${esc(it.label)}</span>
        </span>
        <span class="ac-meta mono">${esc(it.meta)}</span>
      </button>`;
    })
    .join("");
  box.classList.remove("hidden");
  return nextIdx;
}

function hideFilterAutocomplete(boxSel) {
  const box = $(boxSel);
  if (!box) return;
  box.classList.add("hidden");
  box.innerHTML = "";
}

// Expandable Unit Combobox Catalog (common symbols like °C / µg / mmHg + user's own previously used units!)
const COMMON_UNITS_CATALOG = [
  { sym: "°C", de: "Temperatur", en: "Temperature", aliases: ["c", "grad", "deg", "celsius", "temp", "temperatur"] },
  { sym: "µg", de: "Mikrogramm", en: "Microgram", aliases: ["ug", "mcg", "u", "mikro", "micro", "mikrogramm", "microgram"] },
  { sym: "mg", de: "Milligramm", en: "Milligram", aliases: ["milligram", "milligramm", "dosis"] },
  { sym: "g", de: "Gramm", en: "Gram", aliases: ["gramm", "gram"] },
  { sym: "kg", de: "Kilogramm", en: "Kilogram", aliases: ["kilo", "gewicht", "weight"] },
  { sym: "µl", de: "Mikroliter", en: "Microliter", aliases: ["ul", "mcl", "u", "mikroliter", "microliter"] },
  { sym: "ml", de: "Milliliter", en: "Milliliter", aliases: ["milliliter", "wasser", "water"] },
  { sym: "L", de: "Liter", en: "Liter", aliases: ["l", "liter", "litre"] },
  { sym: "min", de: "Minuten", en: "Minutes", aliases: ["m", "minuten", "minutes", "zeit"] },
  { sym: "h", de: "Stunden", en: "Hours", aliases: ["std", "stunden", "hours", "zeit"] },
  { sym: "km", de: "Kilometer", en: "Kilometer", aliases: ["kilometer", "distanz", "distance"] },
  { sym: "m", de: "Meter", en: "Meter", aliases: ["meter", "metre"] },
  { sym: "bpm", de: "Puls", en: "Heart rate", aliases: ["puls", "herz", "heart", "hr"] },
  { sym: "mmHg", de: "Blutdruck", en: "Blood pressure", aliases: ["blutdruck", "bp", "pressure", "druck"] },
  { sym: "kcal", de: "Kalorien", en: "Calories", aliases: ["cal", "kalorien", "calories"] },
  { sym: "%", de: "Prozent", en: "Percent", aliases: ["pct", "prozent", "percent"] },
  { sym: "€", de: "Euro", en: "Euro", aliases: ["eur", "euro", "geld"] },
  { sym: "°F", de: "Fahrenheit", en: "Fahrenheit", aliases: ["f", "deg", "fahrenheit", "grad"] },
  { sym: "x", de: "Anzahl", en: "Count", aliases: ["mal", "times", "count", "anzahl"] },
];

function buildUnitSuggestions(query) {
  const q = String(query || "").trim().toLowerCase();
  const isEn = window.DailyI18n && window.DailyI18n.getLang() === "en";
  const baseSet = new Set(COMMON_UNITS_CATALOG.map((u) => u.sym.toLowerCase()));
  const items = [];
  const seen = new Set();

  // 1. User's own previously used custom units float cleanly to the top!
  for (const h of state.habits || []) {
    const raw = String(h.unit || "").trim();
    if (!raw || raw.toLowerCase() === "x" || baseSet.has(raw.toLowerCase()) || seen.has(raw.toLowerCase())) continue;
    if (!q || raw.toLowerCase().includes(q)) {
      seen.add(raw.toLowerCase());
      const rank = q ? (raw.toLowerCase() === q ? 0 : raw.toLowerCase().startsWith(q) ? 0.5 : 1.5) : 0.1;
      items.push({ sym: raw, meta: t("unit_custom_meta"), rank });
    }
  }

  // 2. Built-in scientific & everyday symbols with smart alias matching (e.g. 'ug' -> 'µg', 'grad' -> '°C')
  for (let i = 0; i < COMMON_UNITS_CATALOG.length; i++) {
    const u = COMMON_UNITS_CATALOG[i];
    const low = u.sym.toLowerCase();
    const meta = isEn ? u.en : u.de;
    if (!q) {
      items.push({ sym: u.sym, meta, rank: 1 + i * 0.01 });
      continue;
    }
    const exactAlias = u.aliases.includes(q);
    const prefixAlias = u.aliases.some((a) => a.startsWith(q));
    const subAlias = u.aliases.some((a) => a.includes(q));
    const metaHit = meta.toLowerCase().includes(q);
    if (low === q) items.push({ sym: u.sym, meta, rank: 0.2 + i * 0.001 });
    else if (exactAlias) items.push({ sym: u.sym, meta, rank: 0.4 + i * 0.001 });
    else if (low.startsWith(q)) items.push({ sym: u.sym, meta, rank: 0.8 + i * 0.001 });
    else if (prefixAlias) items.push({ sym: u.sym, meta, rank: 1.1 + i * 0.001 });
    else if (low.includes(q) || subAlias || metaHit) items.push({ sym: u.sym, meta, rank: 2.0 + i * 0.001 });
  }

  items.sort((a, b) => a.rank - b.rank);
  return items.slice(0, 14);
}

function bindUnitAutocomplete(inputSel, boxSel) {
  const inp = $(inputSel);
  const box = $(boxSel);
  if (!inp || !box) return;
  let activeIdx = -1;

  const render = (forceAll = false) => {
    const rawQ = forceAll ? "" : inp.value.trim();
    const items = buildUnitSuggestions(rawQ);
    if (!items.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      activeIdx = -1;
      return;
    }
    if (activeIdx >= items.length) activeIdx = 0;
    box.innerHTML = items
      .map(
        (it, idx) => `
      <button type="button" class="ac-item${idx === activeIdx ? " is-active" : ""}" data-unit-val="${esc(it.sym)}" role="option">
        <span class="unit-ac-sym">${esc(it.sym)}</span>
        <span class="ac-meta">${esc(it.meta)}</span>
      </button>`
      )
      .join("");
    box.classList.remove("hidden");
  };

  const close = () => {
    box.classList.add("hidden");
    box.innerHTML = "";
    activeIdx = -1;
  };

  inp.addEventListener("focus", () => {
    activeIdx = -1;
    const v = inp.value.trim();
    // Opening on empty or default 'x' immediately reveals the full symbol list (°C, µg, …)
    render(!v || v === "x");
  });
  inp.addEventListener("click", () => {
    if (box.classList.contains("hidden")) {
      const v = inp.value.trim();
      render(!v || v === "x");
    }
  });
  inp.addEventListener("input", () => {
    activeIdx = 0;
    render(false);
  });
  inp.addEventListener("blur", () => {
    setTimeout(close, 130);
  });
  inp.addEventListener("keydown", (e) => {
    const items = Array.from(box.querySelectorAll(".ac-item[data-unit-val]"));
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!items.length) {
        activeIdx = 0;
        render(true);
      } else {
        activeIdx = (activeIdx + 1) % items.length;
        items.forEach((el, i) => el.classList.toggle("is-active", i === activeIdx));
        items[activeIdx]?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    if (e.key === "ArrowUp" && items.length) {
      e.preventDefault();
      activeIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
      items.forEach((el, i) => el.classList.toggle("is-active", i === activeIdx));
      items[activeIdx]?.scrollIntoView({ block: "nearest" });
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && items.length && activeIdx >= 0 && items[activeIdx]) {
      const chosen = items[activeIdx].dataset.unitVal || "";
      if (chosen && chosen !== inp.value) {
        if (e.key === "Enter") e.preventDefault();
        inp.value = chosen;
        close();
      } else {
        close();
      }
      return;
    }
    if (e.key === "Escape" && !box.classList.contains("hidden")) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  box.addEventListener("mousedown", (e) => {
    const item = e.target.closest(".ac-item[data-unit-val]");
    if (!item) return;
    e.preventDefault();
    inp.value = item.dataset.unitVal || "";
    close();
  });
}

function syncHabitFormTargetsVisibility() {
  const kind = $("#hf-kind") ? $("#hf-kind").value : "neutral";
  const wrap = $("#hf-targets-field");
  if (!wrap) return;
  wrap.classList.toggle("hidden", kind === "measure");
  wrap.classList.toggle("is-muted", kind === "neutral");
}

function setHabitFormTargetsUI(targetsMap = {}) {
  const ids = { day: "#hf-tgt-day", "24h": "#hf-tgt-24h", week: "#hf-tgt-week", month: "#hf-tgt-month" };
  for (const p of PERIOD_ORDER) {
    const el = $(ids[p]);
    if (el) el.value = targetsMap && targetsMap[p] != null ? targetsMap[p] : "";
  }
}

function readHabitFormTargetsUI() {
  const ids = { day: "#hf-tgt-day", "24h": "#hf-tgt-24h", week: "#hf-tgt-week", month: "#hf-tgt-month" };
  const out = {};
  for (const p of PERIOD_ORDER) {
    const el = $(ids[p]);
    if (!el) continue;
    const raw = el.value.trim().replace(",", ".");
    if (raw === "") continue;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 0) out[p] = num;
  }
  return out;
}

function resetHabitForm() {
  $("#habit-form-title").textContent = t("hf_title_new");
  $("#hf-id").value = "";
  $("#hf-name").value = "";
  clearHabitNameMatches();
  $("#hf-kind").value = "neutral";
  setHabitFormTargetsUI({});
  syncHabitFormTargetsVisibility();
  $("#hf-unit").value = "x";
  if ($("#hf-step")) $("#hf-step").value = "1";
  const firstSw = $("#hf-colors .swatch");
  $("#hf-color").value = (firstSw && firstSw.dataset.color) || getStoredRecentColors()[0] || "#2563eb";
  syncActiveColorSwatch();
  $("#hf-block-min").value = "";
  if ($("#hf-group")) $("#hf-group").value = "";
  renderHabitGroupChips();
  $("#hf-nudge-enabled").checked = false;
  $("#hf-nudge-lead").value = "20";
  $("#hf-nudge-alts").value = "";
  $("#hf-rem-time").value = "";
  setReminderDaysUI("0,1,2,3,4,5,6");
  $("#btn-cancel-edit").classList.add("hidden");
  $("#btn-delete-habit").classList.add("hidden");
}

function pickDefaultRouteTarget(sourceId) {
  const others = state.habits.filter((x) => x.id !== sourceId);
  if (!others.length) return sourceId || "";
  const preferred =
    others.find((x) => x.kind === "min") ||
    others.find((x) => x.kind === "neutral") ||
    others[0];
  return preferred.id;
}

function syncEdgeSourceToHabit(habitId) {
  if (!habitId || state.habits.length < 2) return;
  const validIds = new Set((state.habits || []).map((h) => h.id));
  if (!validIds.has(habitId)) return;
  const pair = findStrongestRollupPair(habitId, validIds);
  applyRoutingPairSelection(pair.src, pair.dst, { openCluster: false });
}

function populateHabitForm(habitId, opts = {}) {
  const h = state.habits.find((x) => x.id === habitId);
  if (!h) return;
  clearHabitNameMatches();
  $("#habit-form-title").textContent = t("hf_title_edit", { name: h.name });
  $("#hf-id").value = h.id;
  $("#hf-name").value = h.name;
  $("#hf-kind").value = h.kind;
  setHabitFormTargetsUI(habitTargetsMap(h));
  syncHabitFormTargetsVisibility();
  $("#hf-unit").value = h.unit || "x";
  if ($("#hf-step")) $("#hf-step").value = String(habitTapStep(h));
  $("#hf-color").value = h.color || "#2563eb";
  syncActiveColorSwatch();
  $("#hf-block-min").value = h.block_minutes != null ? h.block_minutes : "";
  if ($("#hf-group")) $("#hf-group").value = h.group_name || "";
  renderHabitGroupChips();
  $("#hf-nudge-enabled").checked = !!h.nudge_enabled;
  $("#hf-nudge-lead").value = h.nudge_lead_min || 20;
  $("#hf-nudge-alts").value = h.nudge_alternatives || "";
  $("#hf-rem-time").value = h.reminder_time || "";
  setReminderDaysUI(h.reminder_days || "0,1,2,3,4,5,6");
  $("#btn-cancel-edit").classList.remove("hidden");
  $("#btn-delete-habit").classList.remove("hidden");
  syncEdgeSourceToHabit(h.id);
  if (opts.scroll !== false) {
    requestAnimationFrame(() => {
      const panel = $("#habit-editor-panel");
      if (panel && typeof panel.scrollIntoView === "function") {
        panel.scrollIntoView({ behavior: opts.instant ? "instant" : "smooth", block: "start" });
      }
    });
  }
}

// ---- ANALYSIS VIEW (CALM, DIRECT, NO TECH CLUTTER) ----
function syncStateZoomUI() {
  $$("#state-zoom-switch [data-szoom]").forEach((b) => {
    b.classList.toggle("active", b.dataset.szoom === state.stateZoom);
  });
  const tBtn = $("#state-legend [data-sline='tabpfn']");
  const oBtn = $("#state-legend [data-sline='ode']");
  if (tBtn) tBtn.classList.toggle("active", state.showTabpfnLine);
  if (oBtn) oBtn.classList.toggle("active", state.showOdeLine);
}

function buildSmoothCurvePath(pts) {
  if (!pts || pts.length < 2) return "";
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const cx = ((prev.x + curr.x) / 2).toFixed(1);
    d += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }
  return d;
}

const CHART_MIN_SPAN_HR = 6;
const CHART_MAX_SPAN_HR = 64 * 24;
const CHART_MIN_HR = -60 * 24;
const CHART_MAX_HR = 8 * 24;

function getPresetChartView(zoom, nowHr = 12) {
  if (zoom === "h24") return { startHr: 0, endHr: 24 };
  if (zoom === "w8") return { startHr: -54 * 24, endHr: 24 + 96 };
  return { startHr: -13 * 24, endHr: Math.max(24 + 48, nowHr + 48) };
}

function clampChartView(startHr, endHr) {
  let span = Math.max(CHART_MIN_SPAN_HR, Math.min(CHART_MAX_SPAN_HR, endHr - startHr));
  let s = startHr;
  let e = s + span;
  if (s < CHART_MIN_HR) {
    s = CHART_MIN_HR;
    e = Math.min(CHART_MAX_HR, s + span);
  }
  if (e > CHART_MAX_HR) {
    e = CHART_MAX_HR;
    s = Math.max(CHART_MIN_HR, e - span);
  }
  return { startHr: s, endHr: e };
}

function syncChartPresetButtons() {
  const v = state.chartView;
  const span = v ? v.endHr - v.startHr : 14 * 24;
  const activeKey = span <= 42 ? "h24" : span <= 26 * 24 ? "d14" : "w8";
  $$("#state-zoom-switch [data-szoom]").forEach((b) => {
    b.classList.toggle("active", b.dataset.szoom === activeKey);
  });
  const nowBtn = $("#btn-chart-now");
  if (nowBtn && v) {
    const meta = state.lastTimelineMeta || {};
    const nowHr = meta.now_hr != null ? Number(meta.now_hr) : 12;
    const padLeft = v.startHr < 0 ? span * 0.08 : 0;
    const padRight = v.endHr > 24 ? span * 0.04 : 0;
    const isNowCentered = nowHr >= v.startHr + padLeft && nowHr <= v.endHr - padRight;
    nowBtn.classList.toggle("hidden", isNowCentered);
  }
}

function renderStateCurveSection(curves, timelineMeta) {
  state.lastStateCurves = curves || [];
  if (timelineMeta !== undefined) state.lastTimelineMeta = timelineMeta;
  syncStateZoomUI();
  const meta = state.lastTimelineMeta || {};
  const pillsEl = $("#state-axis-pills");
  const tagPillsEl = $("#state-tag-pills");
  const chartEl = $("#state-curve-chart");
  if (!pillsEl || !chartEl) return;

  const nowDt = new Date();
  const originStr = meta.origin_day || localDateISO(nowDt);
  const [oy, om, od] = originStr.split("-").map(Number);
  const originMs = new Date(oy, om - 1, od, 0, 0, 0).getTime();
  const nowHr = meta.now_hr != null ? Number(meta.now_hr) : nowDt.getHours() + nowDt.getMinutes() / 60;

  if (!state.chartView) {
    const p = getPresetChartView(state.stateZoom, nowHr);
    state.chartView = clampChartView(p.startHr, p.endHr);
  }
  syncChartPresetButtons();

  if (!curves || !curves.length) {
    pillsEl.innerHTML = "";
    if (tagPillsEl) tagPillsEl.classList.add("hidden");
    chartEl.innerHTML = `<div class="muted sm-text">${esc(t("an_no_axes"))}</div>`;
    return;
  }

  // Sync active Befinden group (from Befinden modal or Analysis group bar) and filter chart axes accordingly!
  const groupsNow = parseMoodGroups(state.settings);
  state.moodGroups = groupsNow;
  const savedAct = String(
    state.activeMoodGroup || (state.settings && state.settings.active_mood_group) || (groupsNow[0] && groupsNow[0].id) || "all"
  );
  const activeGid =
    savedAct === "all" || groupsNow.some((g) => g.id === savedAct)
      ? savedAct
      : groupsNow[0]
      ? groupsNow[0].id
      : "all";
  state.activeMoodGroup = activeGid;
  const activeGrp = activeGid !== "all" ? groupsNow.find((g) => g.id === activeGid) : null;

  const grpPillsEl = $("#state-group-pills");
  if (grpPillsEl) {
    if (groupsNow.length) {
      grpPillsEl.classList.remove("hidden");
      grpPillsEl.innerHTML =
        groupsNow
          .map(
            (g) =>
              `<button type="button" class="pill ${activeGid === g.id ? "active" : ""}" data-sgroup="${esc(g.id)}">${esc(moodGroupLabel(g))}</button>`
          )
          .join("") +
        `<button type="button" class="pill ${activeGid === "all" ? "active" : ""}" data-sgroup="all">${esc(t("mg_all"))}</button>`;
    } else {
      grpPillsEl.classList.add("hidden");
      grpPillsEl.innerHTML = "";
    }
  }

  let shownCurves = curves;
  if (activeGrp && Array.isArray(activeGrp.dim_ids) && activeGrp.dim_ids.length) {
    const byIdCurve = new Map(curves.map((c) => [c.id, c]));
    const ordered = activeGrp.dim_ids.map((id) => byIdCurve.get(id)).filter(Boolean);
    if (ordered.length) shownCurves = ordered;
  }

  if (!state.selectedStateCurveId || !shownCurves.some((c) => c.id === state.selectedStateCurveId)) {
    const firstRated = shownCurves.find((c) => c.rated_count > 0);
    state.selectedStateCurveId = (firstRated || shownCurves[0]).id;
  }

  pillsEl.innerHTML = shownCurves
    .map((c) => {
      const col = dimColor(c);
      const isAct = c.id === state.selectedStateCurveId;
      return `<button type="button" class="pill ${isAct ? "active" : ""}" data-scurve="${esc(c.id)}"><span class="pill-dot" style="background:${esc(col)}"></span>${esc(dimName(c))}${c.rated_count ? ` (${c.rated_count})` : ""}</button>`;
    })
    .join("");

  // Optional #tag overlay pills on the timeline (zero noise when unused!)
  const tagDaysMap = meta.tag_days || {};
  const tagNames = Object.keys(tagDaysMap).sort((a, b) => (tagDaysMap[b].length - tagDaysMap[a].length) || a.localeCompare(b));
  if (state.selectedChartTag && !tagDaysMap[state.selectedChartTag]) state.selectedChartTag = null;
  if (tagPillsEl) {
    if (tagNames.length) {
      tagPillsEl.classList.remove("hidden");
      tagPillsEl.innerHTML =
        `<span class="muted sm-text" style="font-size:11px;">${esc(t("an_chart_tags_lbl"))}</span>` +
        tagNames
          .slice(0, 12)
          .map(
            (tg) =>
              `<button type="button" class="tag-suggest-chip ${state.selectedChartTag === tg ? "selected" : ""}" data-chart-tag="${esc(tg)}" title="${esc(t("an_chart_tag_tip", { tag: tg }))}">#${esc(tg)} <span class="tag-days">${tagDaysMap[tg].length}${esc(t("day_short"))}</span></button>`
          )
          .join("");
    } else {
      tagPillsEl.classList.add("hidden");
      tagPillsEl.innerHTML = "";
    }
  }

  const cur = curves.find((c) => c.id === state.selectedStateCurveId) || curves[0];
  const axisColor = dimColor(cur);
  const legDot = $("#state-leg-dot");
  if (legDot) legDot.style.background = axisColor;
  const legOde = $("#state-leg-ode");
  if (legOde) legOde.style.borderTopColor = axisColor;
  chartEl.style.setProperty("--chart-axis-c", axisColor);
  if (!cur.rated_count) {
    chartEl.innerHTML = `<div class="muted sm-text">${t("an_first_snap_html", { name: esc(dimName(cur)) })}</div>`;
    return;
  }

  // Measure real pixel width for razor-sharp 1:1 aspect ratio (zero squished ovals or warped text!)
  const hostW = chartEl.clientWidth || (chartEl.parentElement && chartEl.parentElement.clientWidth) || 760;
  const W = Math.max(280, Math.round(hostW - (hostW < 520 ? 18 : 30)));
  const H = W < 520 ? 196 : 226;
  const padL = 32;
  const padR = 16;
  const padT = 26;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const vStart = state.chartView.startHr;
  const vEnd = state.chartView.endHr;
  const span = Math.max(1, vEnd - vStart);
  const scaleMax = dimScaleMax(cur);
  const xOf = (hr) => padL + ((hr - vStart) / span) * plotW;
  const yOf = (v) => padT + ((scaleMax - Math.max(1, Math.min(scaleMax, v))) / Math.max(1, scaleMax - 1)) * plotH;

  const fmtRelTime = (hr) => {
    const dt = new Date(originMs + hr * 3600000);
    const p2 = (n) => String(n).padStart(2, "0");
    return `${dt.toLocaleDateString(getLocale(), { weekday: "short", day: "2-digit", month: "2-digit" })} ${p2(dt.getHours())}:${p2(dt.getMinutes())}`;
  };

  // Horizontal 1..scaleMax guide hairlines (+ subtle dashed midline for both odd & even scales!)
  const midVal = (1 + scaleMax) / 2;
  const intLevels = Array.from({ length: scaleMax }, (_, i) => i + 1);
  const evenMidLine =
    !Number.isInteger(midVal)
      ? `<line x1="${padL}" y1="${yOf(midVal).toFixed(1)}" x2="${W - padR}" y2="${yOf(midVal).toFixed(1)}" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 4" opacity="0.7" />`
      : "";
  const guides =
    intLevels
      .map((lv) => {
        const y = yOf(lv).toFixed(1);
        const isMid = lv === midVal;
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" ${isMid ? 'stroke-dasharray="3 4"' : ""} opacity="${isMid ? "0.95" : "0.55"}" />
                <text x="${padL - 10}" y="${(yOf(lv) + 3.5).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="11" font-family="var(--mono)">${lv}</text>`;
      })
      .join("") + evenMidLine;

  // Subtle vertical midnight day-grid hairlines when zoomed into multi-day view (<= 16 days)
  let dayGridLayer = "";
  if (span > 18 && span <= 16 * 24) {
    const d0 = Math.ceil(vStart / 24) * 24;
    for (let dh = d0; dh <= vEnd; dh += 24) {
      const gx = xOf(dh);
      if (gx > padL + 2 && gx < W - padR - 2) {
        dayGridLayer += `<line x1="${gx.toFixed(1)}" y1="${padT}" x2="${gx.toFixed(1)}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1" opacity="0.35" />`;
      }
    }
  }

  // Past vs. Future zone (ultra-subtle tinted forecast area + clear unclipped header labels!)
  let bgLayer = dayGridLayer;
  let topBadgesLayer = "";
  const nowX = xOf(nowHr);
  if (nowHr < vEnd) {
    const futX = Math.max(padL, nowX);
    const futW = Math.max(0, W - padR - futX);
    bgLayer += `<rect x="${futX.toFixed(1)}" y="${padT}" width="${futW.toFixed(1)}" height="${plotH}" fill="url(#fut-zone-bg)" />`;
    if (futW >= 78) {
      topBadgesLayer += `<text x="${(W - padR - 4).toFixed(1)}" y="${(padT - 8).toFixed(1)}" text-anchor="end" fill="var(--ai)" font-size="10" font-weight="500" font-family="var(--mono)" opacity="0.82">${esc(t("an_chart_forecast_zone"))}</text>`;
    }
  }
  if (nowHr >= vStart && nowHr <= vEnd) {
    bgLayer += `<line x1="${nowX.toFixed(1)}" y1="${padT}" x2="${nowX.toFixed(1)}" y2="${padT + plotH}" stroke="var(--accent)" stroke-width="1.25" stroke-dasharray="3 3" opacity="0.6" />`;
    const nowLbl = t("btn_chart_now");
    const pillW = Math.max(36, nowLbl.length * 6.5 + 12);
    const clampedX = Math.min(W - padR - pillW / 2, Math.max(padL + pillW / 2, nowX));
    topBadgesLayer += `<g>
      <rect x="${(clampedX - pillW / 2).toFixed(1)}" y="${(padT - 20).toFixed(1)}" width="${pillW.toFixed(1)}" height="16" rx="8" fill="var(--accent-soft)" stroke="color-mix(in srgb, var(--accent) 28%, transparent)" stroke-width="1" />
      <text x="${clampedX.toFixed(1)}" y="${(padT - 8.5).toFixed(1)}" text-anchor="middle" fill="var(--accent)" font-size="10" font-weight="600" font-family="var(--mono)">${esc(nowLbl)}</text>
    </g>`;
  }

  // Optional #tag day highlight stripes (only when user explicitly toggles a #tag pill)
  if (state.selectedChartTag && tagDaysMap[state.selectedChartTag]) {
    for (const dIso of tagDaysMap[state.selectedChartTag]) {
      const [dy, dm, dd] = dIso.split("-").map(Number);
      const dStartHr = (new Date(dy, dm - 1, dd, 0, 0, 0).getTime() - originMs) / 3600000;
      const dEndHr = dStartHr + 24;
      if (dEndHr < vStart || dStartHr > vEnd) continue;
      const x1 = Math.max(padL, xOf(dStartHr));
      const x2 = Math.min(W - padR, xOf(dEndHr));
      const bw = Math.max(6, x2 - x1);
      bgLayer += `<rect x="${x1.toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${plotH}" fill="var(--ai)" opacity="0.11" rx="3"><title>#${esc(state.selectedChartTag)} · ${esc(dIso)}</title></rect>`;
      bgLayer += `<rect x="${x1.toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="3" fill="var(--ai)" opacity="0.65" rx="1.5" />`;
    }
  }

  const tl = cur.timeline || { actual: [], ode: [], tabpfn: [] };
  let defsExtra = `<linearGradient id="ode-past-area" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${esc(axisColor)}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="${esc(axisColor)}" stop-opacity="0.0" />
    </linearGradient>
    <linearGradient id="fut-zone-bg" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${esc(axisColor)}" stop-opacity="0.06" />
      <stop offset="100%" stop-color="${esc(axisColor)}" stop-opacity="0.015" />
    </linearGradient>`;
  let bandLayer = "";
  let curveLayer = "";

  const drawContinuousSeries = (rawPts, opts) => {
    if (!rawPts || rawPts.length < 2) return;
    let firstIdx = rawPts.findIndex((p) => p[0] >= vStart);
    if (firstIdx < 0) firstIdx = rawPts.length - 1;
    firstIdx = Math.max(0, firstIdx - 1);
    let lastIdx = rawPts.length - 1;
    for (let i = firstIdx; i < rawPts.length; i++) {
      if (rawPts[i][0] > vEnd) {
        lastIdx = i;
        break;
      }
    }
    const vis = rawPts.slice(firstIdx, lastIdx + 1);
    if (vis.length < 2) return;

    const pastPts = [];
    const futPts = [];
    for (let i = 0; i < vis.length; i++) {
      const p = vis[i];
      if (p[0] <= nowHr) {
        pastPts.push(p);
      } else {
        if (!futPts.length && pastPts.length) {
          const prev = pastPts[pastPts.length - 1];
          const dt = p[0] - prev[0];
          const frac = dt > 1e-6 ? Math.max(0, Math.min(1, (nowHr - prev[0]) / dt)) : 0;
          const vMid = prev[1] + (p[1] - prev[1]) * frac;
          const anchor = [nowHr, vMid, 1.0, 0.0];
          pastPts.push(anchor);
          futPts.push(anchor);
        }
        futPts.push(p);
      }
    }

    if (pastPts.length >= 2) {
      const xy = pastPts.map((p) => ({ x: xOf(p[0]), y: yOf(p[1]) }));
      const dStr = buildSmoothCurvePath(xy);
      if (dStr) {
        if (opts.pastFill) {
          bandLayer += `<path d="${dStr} L ${xy[xy.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xy[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z" fill="${opts.pastFill}" />`;
        }
        curveLayer += `<path d="${dStr}" fill="none" stroke="${opts.stroke}" stroke-width="${opts.width}" ${opts.dash ? `stroke-dasharray="${opts.dash}"` : ""} stroke-linecap="round" stroke-linejoin="round" opacity="${opts.pastOpacity}" />`;
      }
    }

    if (futPts.length >= 2) {
      const gId = `fut-grad-${opts.id}`;
      const x0 = Math.max(padL, xOf(futPts[0][0]));
      const x1 = Math.min(W - padR, xOf(futPts[futPts.length - 1][0]));
      const cStart = futPts[0][2] ?? 1;
      const cEnd = futPts[futPts.length - 1][2] ?? 0.1;
      defsExtra += `<linearGradient id="${gId}" gradientUnits="userSpaceOnUse" x1="${x0.toFixed(1)}" y1="0" x2="${Math.max(x0 + 1, x1).toFixed(1)}" y2="0">
        <stop offset="0%" stop-color="${opts.stroke}" stop-opacity="${(0.18 * cStart).toFixed(2)}" />
        <stop offset="100%" stop-color="${opts.stroke}" stop-opacity="${Math.max(0.015, 0.14 * cEnd).toFixed(2)}" />
      </linearGradient>`;

      const upper = futPts.map((p) => `${xOf(p[0]).toFixed(1)},${yOf(p[1] + (p[3] || 0)).toFixed(1)}`);
      const lower = [...futPts].reverse().map((p) => `${xOf(p[0]).toFixed(1)},${yOf(p[1] - (p[3] || 0)).toFixed(1)}`);
      bandLayer += `<polygon points="${upper.concat(lower).join(" ")}" fill="url(#${gId})" />`;

      for (let i = 0; i < futPts.length - 1; i++) {
        const a = futPts[i];
        const b = futPts[i + 1];
        const avgConf = ((a[2] ?? 0.5) + (b[2] ?? 0.5)) / 2;
        const segOp = Math.max(0.1, Math.min(0.92, 0.08 + 0.84 * avgConf));
        curveLayer += `<line x1="${xOf(a[0]).toFixed(1)}" y1="${yOf(a[1]).toFixed(1)}" x2="${xOf(b[0]).toFixed(1)}" y2="${yOf(b[1]).toFixed(1)}" stroke="${opts.stroke}" stroke-width="${opts.width}" ${opts.dash ? `stroke-dasharray="${opts.dash}"` : ""} stroke-linecap="round" stroke-opacity="${segOp.toFixed(2)}" />`;
      }
    }
  };

  const tabpfnStroke = "color-mix(in srgb, var(--text) 56%, transparent)";
  if (state.showOdeLine) {
    drawContinuousSeries(tl.ode, {
      id: "ode",
      label: "ODE",
      stroke: axisColor,
      width: 2.4,
      dash: "",
      pastOpacity: 0.96,
      pastFill: "url(#ode-past-area)",
    });
  }
  if (state.showTabpfnLine) {
    drawContinuousSeries(tl.tabpfn, {
      id: "tabpfn",
      label: "TabPFN",
      stroke: tabpfnStroke,
      width: 2.0,
      dash: "5 4",
      pastOpacity: 0.9,
      pastFill: "",
    });
  }

  let ticksLayer = "";
  const allTicks = meta.habit_ticks || [];
  const visTicksAll = allTicks.filter((tk) => tk.t >= vStart && tk.t <= vEnd);

  // Stable 30-day reference window (pan-invariant!) so scrolling left/right NEVER makes pin heights jump.
  // Per-habit 30d mean normalizes each habit's typical single entry to 1.0 (measures like 36.8 °C are always 1.0).
  const refWindowTicks = allTicks.filter((tk) => tk.t >= nowHr - 30 * 24 && tk.t <= nowHr + 24);
  const refTicksBase = refWindowTicks.length ? refWindowTicks : allTicks;
  const habMetaById = {};
  for (const h of state.habits || []) habMetaById[h.id] = h;
  const refSumsByHabit = new Map();
  for (const tk of refTicksBase) {
    const a = Number(tk.amount || 0);
    if (a > 0) {
      const acc = refSumsByHabit.get(tk.habit_id) || { sum: 0, count: 0 };
      acc.sum += a;
      acc.count += 1;
      refSumsByHabit.set(tk.habit_id, acc);
    }
  }
  // Fallback for habits that only have ticks older than 30 days
  for (const tk of allTicks) {
    if (refSumsByHabit.has(tk.habit_id)) continue;
    const a = Number(tk.amount || 0);
    if (a > 0) {
      const acc = refSumsByHabit.get(tk.habit_id) || { sum: 0, count: 0 };
      acc.sum += a;
      acc.count += 1;
      refSumsByHabit.set(tk.habit_id, acc);
    }
  }
  const unitScaleByHabit = new Map();
  for (const [hid, acc] of refSumsByHabit.entries()) {
    const avg = acc.count > 0 ? acc.sum / acc.count : 1;
    unitScaleByHabit.set(hid, avg > 1e-6 ? avg : 1);
  }
  const normTickAmount = (tk) => {
    const h = habMetaById[tk.habit_id];
    if (h && h.kind === "measure") return 1.0;
    const raw = Math.max(0.05, Number(tk.amount || 0));
    const base = unitScaleByHabit.get(tk.habit_id) || 1;
    return raw / base;
  };
  const fmtPinVal = (habitId, amt, count = 1) => {
    const h = habMetaById[habitId];
    const u = h && h.unit && h.unit !== "x" ? ` ${h.unit}` : "";
    if (h && h.kind === "measure") {
      const avg = count > 1 ? amt / count : amt;
      return `${fmtNum(Math.round(avg * 100) / 100)}${u}`;
    }
    return `+${fmtNum(Math.round(amt * 100) / 100)}${u}`;
  };

  // Build visible viewport habit-pin legend summary (sorted by normalized activity, not raw °C/ml numbers!)
  const pinSummaryMap = new Map();
  for (const tk of visTicksAll) {
    const curS = pinSummaryMap.get(tk.habit_id) || {
      habit_id: tk.habit_id,
      habit_name: tk.habit_name,
      color: tk.color,
      amount: 0,
      normAmount: 0,
      count: 0,
    };
    curS.amount += Number(tk.amount || 0);
    curS.normAmount += normTickAmount(tk);
    curS.count += 1;
    pinSummaryMap.set(tk.habit_id, curS);
  }
  const pinLegendItems = Array.from(pinSummaryMap.values()).sort((a, b) => b.normAmount - a.normAmount || b.count - a.count);
  if (state.selectedChartHabitId && !pinSummaryMap.has(state.selectedChartHabitId) && !allTicks.some((tk) => tk.habit_id === state.selectedChartHabitId)) {
    state.selectedChartHabitId = null;
  }

  const visTicks = state.selectedChartHabitId
    ? visTicksAll.filter((tk) => tk.habit_id === state.selectedChartHabitId)
    : visTicksAll;
  const visibleTicksCount = visTicks.length;

  // Pixel-aware adaptive pin aggregation across ALL zoom levels (24h individual -> 6h blocks -> daily -> weekly!)
  const pxPerDay = (24 / Math.max(0.1, span)) * plotW;
  let bucketHr = 0;
  if (span > 42 && span <= 120) bucketHr = 6;
  else if (span > 120) bucketHr = pxPerDay >= 7 ? 24 : 168;

  const pinBuckets = [];
  if (visTicks.length) {
    if (bucketHr === 0) {
      // Individual pins, merging only simultaneous / colliding pins within 6px
      const sorted = [...visTicks].sort((a, b) => a.t - b.t);
      for (const tk of sorted) {
        const tx = xOf(tk.t);
        const last = pinBuckets[pinBuckets.length - 1];
        if (last && Math.abs(tx - last.cx) <= 6) {
          last.raw.push(tk);
          last.tSum += tk.t;
          last.tCenter = last.tSum / last.raw.length;
          last.cx = xOf(last.tCenter);
        } else {
          pinBuckets.push({ tCenter: tk.t, tSum: tk.t, cx: tx, raw: [tk], bucketHr: 0 });
        }
      }
    } else {
      const bMap = new Map();
      for (const tk of visTicks) {
        let bKey, bCenter;
        if (bucketHr === 168) {
          // Align weekly buckets cleanly to Monday..Sunday relative to local calendar
          const dt = new Date(originMs + tk.t * 3600000);
          const monOff = (dt.getDay() + 6) % 7;
          const mon = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - monOff, 0, 0, 0);
          const monHr = (mon.getTime() - originMs) / 3600000;
          bKey = Math.round(monHr / 24);
          bCenter = monHr + 84; // Wednesday noon
        } else if (bucketHr === 24) {
          const dayIdx = Math.floor(tk.t / 24);
          bKey = dayIdx;
          bCenter = dayIdx * 24 + 12; // Midday of that local day
        } else {
          const blkIdx = Math.floor(tk.t / bucketHr);
          bKey = blkIdx;
          bCenter = blkIdx * bucketHr + bucketHr / 2;
        }
        let b = bMap.get(bKey);
        if (!b) {
          b = { tCenter: bCenter, cx: xOf(bCenter), raw: [], bucketHr };
          bMap.set(bKey, b);
        }
        b.raw.push(tk);
      }
      pinBuckets.push(...Array.from(bMap.values()).sort((a, b) => a.tCenter - b.tCenter));
    }
  }

  const renderedPins = pinBuckets.map((b) => {
    const byHab = new Map();
    let totalAmt = 0;
    let normTotal = 0;
    for (const tk of b.raw) {
      const amt = Math.max(0.05, Number(tk.amount || 0));
      const nAmt = normTickAmount(tk);
      totalAmt += amt;
      normTotal += nAmt;
      const curH = byHab.get(tk.habit_id) || {
        habit_id: tk.habit_id,
        habit_name: tk.habit_name,
        color: tk.color,
        amount: 0,
        normAmount: 0,
        count: 0,
        ts: tk.ts,
      };
      curH.amount += amt;
      curH.normAmount += nAmt;
      curH.count += 1;
      byHab.set(tk.habit_id, curH);
    }
    const items = Array.from(byHab.values())
      .map((it) => ({ ...it, displayVal: fmtPinVal(it.habit_id, it.amount, it.count) }))
      .sort((a, b2) => b2.normAmount - a.normAmount || b2.count - a.count);
    return {
      cx: b.cx,
      tCenter: b.tCenter,
      bucketHr: b.bucketHr,
      total: totalAmt,
      normTotal,
      rawCount: b.raw.length,
      ts: b.raw[0] ? b.raw[0].ts : "",
      items,
    };
  });

  // Pan-invariant 30-day p95 height ceiling for the current zoom bucket size (bucketHr):
  // stays 100% constant while panning sideways, recalculates on zoom changes, and caps 1-off extreme outliers cleanly!
  const refTicksScoped = state.selectedChartHabitId
    ? refTicksBase.filter((tk) => tk.habit_id === state.selectedChartHabitId)
    : refTicksBase;
  const refBucketTotals = [];
  if (refTicksScoped.length) {
    if (bucketHr === 0) {
      const sortedRef = [...refTicksScoped].sort((a, b) => a.t - b.t);
      let lastT = null;
      let accNorm = 0;
      for (const tk of sortedRef) {
        const nAmt = normTickAmount(tk);
        if (lastT !== null && Math.abs(tk.t - lastT) <= 0.25) {
          accNorm += nAmt;
        } else {
          if (lastT !== null) refBucketTotals.push(accNorm);
          lastT = tk.t;
          accNorm = nAmt;
        }
      }
      if (lastT !== null) refBucketTotals.push(accNorm);
    } else {
      const rMap = new Map();
      for (const tk of refTicksScoped) {
        let rKey;
        if (bucketHr === 168) {
          const dt = new Date(originMs + tk.t * 3600000);
          const monOff = (dt.getDay() + 6) % 7;
          const mon = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - monOff, 0, 0, 0);
          rKey = Math.round(((mon.getTime() - originMs) / 3600000) / 24);
        } else if (bucketHr === 24) {
          rKey = Math.floor(tk.t / 24);
        } else {
          rKey = Math.floor(tk.t / bucketHr);
        }
        rMap.set(rKey, (rMap.get(rKey) || 0) + normTickAmount(tk));
      }
      refBucketTotals.push(...rMap.values());
    }
  }
  refBucketTotals.sort((a, b) => a - b);
  const idx95 = refBucketTotals.length ? Math.min(refBucketTotals.length - 1, Math.round(0.95 * (refBucketTotals.length - 1))) : 0;
  const scaleRefNorm = Math.max(1, refBucketTotals.length ? refBucketTotals[idx95] : 1);
  const yBot = padT + plotH;
  const barW =
    bucketHr === 0
      ? 2.8
      : bucketHr === 6
        ? Math.max(4, Math.min(7, (6 / span) * plotW * 0.45))
        : bucketHr === 24
          ? Math.max(4.5, Math.min(10, pxPerDay * 0.44))
          : Math.max(6, Math.min(14, (168 / span) * plotW * 0.34));

  const maxPinH = bucketHr === 0 ? 24 : 32;
  ticksLayer = renderedPins
    .map((p) => {
      const totalH = Math.max(4, Math.min(maxPinH, (p.normTotal / scaleRefNorm) * maxPinH));
      p.barH = totalH;
      p.barW = barW;
      const tipParts = p.items.slice(0, 4).map((it) => `${it.habit_name} ${it.displayVal}`);
      if (p.items.length > 4) tipParts.push(`+${p.items.length - 4}`);
      const tipTime =
        bucketHr === 0
          ? `${p.ts.slice(11, 16)} (${p.ts.slice(8, 10)}.${p.ts.slice(5, 7)}.)`
          : bucketHr === 168
            ? `${p.ts.slice(8, 10)}.${p.ts.slice(5, 7)}. (Woche)`
            : `${p.ts.slice(8, 10)}.${p.ts.slice(5, 7)}.`;
      const tip = `${tipTime} · ${tipParts.join(", ")}`;

      if (bucketHr === 0 && p.items.length === 1) {
        const it = p.items[0];
        const tx = p.cx.toFixed(1);
        const yTop = (yBot - totalH).toFixed(1);
        return `<g>
          <line class="pin-stem" x1="${tx}" y1="${yTop}" x2="${tx}" y2="${yBot.toFixed(1)}" stroke="${esc(it.color)}" stroke-width="2.4" stroke-linecap="round" opacity="0.88" />
          <circle cx="${tx}" cy="${yTop}" r="2.4" fill="${esc(it.color)}"><title>${esc(tip)}</title></circle>
        </g>`;
      }
      // Stacked color micro-bar (weighted by normalized doses so 36.8 °C never eclipses 1x/2x!)
      let curY = yBot;
      const segs = [];
      const topItems = p.items.slice(0, 5);
      const topNormSum = topItems.reduce((s, it) => s + it.normAmount, 0) || 1;
      for (let i = 0; i < topItems.length; i++) {
        const it = topItems[i];
        const segH = Math.max(2.2, (it.normAmount / topNormSum) * totalH);
        curY -= segH;
        const isTop = i === topItems.length - 1;
        segs.push(
          `<rect x="${(p.cx - barW / 2).toFixed(1)}" y="${curY.toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" rx="${isTop ? "1.6" : "0.6"}" fill="${esc(it.color)}" opacity="0.86" />`
        );
      }
      return `<g><title>${esc(tip)}</title>${segs.join("")}</g>`;
    })
    .join("");
  const pinHitPx = bucketHr === 0 ? 14 : Math.max(12, Math.min(26, ((bucketHr / Math.max(0.1, span)) * plotW) * 0.55));

  const visActual = (tl.actual || []).filter((pt) => pt.t >= vStart && pt.t <= vEnd);
  const dotsLayer = visActual
    .map((pt) => {
      const cx = xOf(pt.t).toFixed(1);
      const cy = yOf(pt.v).toFixed(1);
      const tip = `${fmtRelTime(pt.t)}: ${fmtNum(pt.v)}/${scaleMax}${pt.note ? ` · ${pt.note}` : ""}`;
      return `<circle cx="${cx}" cy="${cy}" r="4.8" fill="${esc(axisColor)}" stroke="var(--surface)" stroke-width="2.2"><title>${esc(tip)}</title></circle>`;
    })
    .join("");

  // Adaptive non-overlapping X-axis labels computed from actual pixel spacing
  const maxLabels = Math.max(4, Math.floor(plotW / 58));
  const candSteps = [2, 3, 4, 6, 12, 24, 48, 72, 96, 120, 168, 336];
  const stepHr = candSteps.find((s) => span / s <= maxLabels) || 336;
  const firstTick = Math.ceil(vStart / stepHr) * stepHr;
  const xLabelParts = [];
  const p2 = (n) => String(n).padStart(2, "0");
  for (let th = firstTick; th <= vEnd + 0.01; th += stepHr) {
    const x = xOf(th);
    if (x < padL + 16 || x > W - padR - 16) continue;
    const dt = new Date(originMs + th * 3600000);
    const isFut = th > nowHr + 0.5;
    let lbl = "";
    if (stepHr < 24) {
      lbl = dt.getHours() === 0 ? `${p2(dt.getDate())}.${p2(dt.getMonth() + 1)}.` : `${p2(dt.getHours())}:00`;
    } else if (Math.abs(th) < 12) {
      lbl = t("today");
    } else if (isFut) {
      const dAhead = Math.max(1, Math.round(th / 24));
      lbl = `+${dAhead}${t("day_short")}`;
    } else if (stepHr >= 168) {
      const dUtc = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
      const dn = dUtc.getUTCDay() || 7;
      dUtc.setUTCDate(dUtc.getUTCDate() + 4 - dn);
      const yStart = new Date(Date.UTC(dUtc.getUTCFullYear(), 0, 1));
      const wk = Math.ceil(((dUtc - yStart) / 86400000 + 1) / 7);
      const isEn = window.DailyI18n && window.DailyI18n.getLang() === "en";
      lbl = `${isEn ? "W" : "KW"}${wk}`;
    } else {
      lbl = `${p2(dt.getDate())}.${p2(dt.getMonth() + 1)}.`;
    }
    const fill = Math.abs(th) < 12 ? "var(--text)" : isFut ? "var(--ai)" : "var(--muted)";
    const fw = Math.abs(th) < 12 ? "600" : "400";
    xLabelParts.push(
      `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="${fill}" font-size="11" font-weight="${fw}" font-family="var(--mono)">${esc(lbl)}</text>`
    );
  }
  const xLabels = xLabelParts.join("");

  const tauLabel = cur.ode_tau_hours ? `ODE τ=${fmtNum(cur.ode_tau_hours)}h` : "";
  const spanDays = span / 24;
  const spanTxt = span < 48 ? `${Math.round(span)}h` : `${Math.round(spanDays)}${t("day_short")}`;
  const summaryParts = [];
  if (state.showOdeLine && tauLabel) summaryParts.push(tauLabel);
  summaryParts.push(spanTxt);
  if (visibleTicksCount) summaryParts.push(`${visibleTicksCount}×`);
  const rightSummary = summaryParts.join(" · ");

  const curLow = dimLow(cur);
  const curHigh = dimHigh(cur);
  const anchorTxt =
    curLow || curHigh ? `1 = ${curLow || t("an_anchor_low")} · ${scaleMax} = ${curHigh || t("an_anchor_high")}` : "";

  // Store geometry snapshot for zero-latency live hover crosshair + habit pin identification
  state._chartGeom = { W, H, padL, padR, padT, padB, plotW, plotH, vStart, vEnd, span, originMs, nowHr, cur, scaleMax, axisColor, visActual, renderedPins, pinHitPx, anchorTxt, rightSummary };

  const pinLegendHtml = pinLegendItems.length
    ? `<div class="state-pin-legend" id="state-pin-legend">
        ${pinLegendItems
          .slice(0, 8)
          .map((it) => {
            const isSel = state.selectedChartHabitId === it.habit_id;
            const isDim = !!state.selectedChartHabitId && !isSel;
            const hMeta = habMetaById[it.habit_id];
            const legAmt = hMeta && hMeta.kind === "measure"
              ? `${it.count}×`
              : `${fmtNum(Math.round(it.amount * 100) / 100)}${hMeta && hMeta.unit && hMeta.unit !== "x" ? ` ${hMeta.unit}` : ""}`;
            return `<button type="button" class="pin-leg-chip${isSel ? " active" : ""}${isDim ? " dimmed" : ""}" data-chart-habit="${esc(it.habit_id)}" title="${esc(it.habit_name)} (${esc(legAmt)})"><span class="chip-dot" style="background:${esc(it.color)}"></span>${esc(it.habit_name)} <span class="mono muted">${esc(legAmt)}</span></button>`;
          })
          .join("")}
      </div>`
    : "";

  chartEl.innerHTML = `
    <div class="state-chart-wrap" data-pan-chart="1">
      <div class="state-chart-readout" id="state-chart-readout">
        <span>${esc(anchorTxt)}</span>
        <span class="mono">${esc(rightSummary)}</span>
      </div>
      <svg class="state-chart-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
        <defs>
          <clipPath id="state-plot-clip"><rect x="${padL}" y="${padT - 2}" width="${plotW}" height="${plotH + 4}" /></clipPath>
          ${defsExtra}
        </defs>
        ${guides}
        <g clip-path="url(#state-plot-clip)">
          ${bgLayer}
          ${bandLayer}
          ${curveLayer}
          ${ticksLayer}
          ${dotsLayer}
        </g>
        ${topBadgesLayer}
        <g id="state-chart-hover" style="pointer-events:none;"></g>
        ${xLabels}
      </svg>
      ${pinLegendHtml}
      <div class="state-chart-foot">
        <span>${esc(t("an_chart_pan_hint"))}</span>
        <span class="mono">${esc(t("an_chart_zoom_hint"))}</span>
      </div>
    </div>`;
}

function scrollWeekMatrixToLatest(wm) {
  if (!wm) return;
  const maxScroll = Math.max(0, wm.scrollWidth - wm.clientWidth);
  if (maxScroll > 0) wm.scrollLeft = maxScroll;
}

function renderWeekMatrix(dates, weekMatrix, endDay) {
  const wmPrev = $("#week-matrix");
  const rangeKey = Array.isArray(dates) && dates.length ? `${dates[0]}..${dates[dates.length - 1]}` : "";
  const sameRange = rangeKey && state._lastMatrixRangeKey === rangeKey;
  const hadScroll = wmPrev && wmPrev.scrollWidth > wmPrev.clientWidth;
  const prevScrollLeft = sameRange && hadScroll ? wmPrev.scrollLeft : null;
  state._lastMatrixRangeKey = rangeKey;
  state.lastMatrixData = { dates, weekMatrix, endDay };
  const wm = $("#week-matrix");
  const titleEl = $("#matrix-title");
  const nextBtn = $("#btn-matrix-next");
  const nowBtn = $("#btn-matrix-now");
  const todayIsoNow = localDateISO(new Date());
  const isLatest = !endDay || endDay >= todayIsoNow;

  if (titleEl) {
    if (isLatest || !dates || !dates.length) {
      titleEl.innerHTML = t("an_last7_html");
    } else {
      const s = dates[0], e = dates[dates.length - 1];
      const rangeStr = `${s.slice(8, 10)}.${s.slice(5, 7)}.–${e.slice(8, 10)}.${e.slice(5, 7)}.`;
      titleEl.innerHTML = t("an_matrix_range_html", { range: esc(rangeStr) });
    }
  }
  if (nextBtn) nextBtn.disabled = isLatest;
  if (nowBtn) nowBtn.classList.toggle("hidden", isLatest);

  if (!weekMatrix || !weekMatrix.length) {
    wm.innerHTML = `<div class="muted sm-text">${esc(t("no_habits_yet"))}</div>`;
    return;
  }

  // Fold beyond Top-10 active rows (plus inactive rows) behind one clean toggle so Befinden stays in view!
  const MATRIX_FOLD_LIMIT = 10;
  const activeRows = weekMatrix.filter((r) => (r.days || []).some((c) => Number(c.effective || 0) !== 0));
  const inactiveRows = weekMatrix.filter((r) => !(r.days || []).some((c) => Number(c.effective || 0) !== 0));
  const baseRows = activeRows.length ? activeRows : weekMatrix;
  const compactRows = baseRows.slice(0, MATRIX_FOLD_LIMIT);
  if (
    state.selectedMatrixHabitId &&
    !compactRows.some((r) => r.habit_id === state.selectedMatrixHabitId)
  ) {
    const selRow = weekMatrix.find((r) => r.habit_id === state.selectedMatrixHabitId);
    if (selRow) compactRows.push(selRow);
  }
  const hasFoldable = weekMatrix.length > compactRows.length;
  const shownRows = !hasFoldable || state.showInactiveMatrix ? weekMatrix : compactRows;
  const hiddenCount = Math.max(0, weekMatrix.length - compactRows.length);
  const onlyInactiveHidden =
    activeRows.length > 0 &&
    activeRows.length <= MATRIX_FOLD_LIMIT &&
    hiddenCount === inactiveRows.length;

  const dimsById = {};
  (state.stateDims || []).forEach((d) => { dimsById[d.id] = d; });
  const colSpan = 1 + (dates || []).length;

  const headerDays = (dates || [])
    .map((d) => `<th class="${d === todayIsoNow ? "col-today" : ""}">${d.slice(8, 10)}.${d.slice(5, 7)}.</th>`)
    .join("");
  const rows = shownRows
    .map((r) => {
      const isSelected = state.selectedMatrixHabitId === r.habit_id;
      const cfRowHtml = isSelected
        ? `<tr class="matrix-cf-row"><td colspan="${colSpan}">
            <div class="matrix-cf-box">
              <div class="ev-detail-label">${esc(t("matrix_cf_heading", { name: r.name }))}</div>
              <div class="ev-detail-routes">${renderHabitCounterfactualHtml(r.habit_id, r.name, dimsById)}</div>
            </div>
          </td></tr>`
        : "";
      return `
    <tr class="matrix-habit-row${isSelected ? " is-selected" : ""}" data-matrix-habit="${esc(r.habit_id)}" title="${esc(t("matrix_row_hint"))}">
      <td><span class="ev-dot" style="background:${esc(r.color)};display:inline-block;margin-right:6px;"></span>${esc(r.name)}<span class="matrix-row-caret" aria-hidden="true">${isSelected ? "▾" : "▸"}</span></td>
      ${r.days
        .map(
          (c) =>
            `<td class="${c.day === todayIsoNow ? "col-today" : ""}"><span class="cell-val cell-${esc(c.status)}">${c.effective !== 0 ? fmtNum(c.effective) : "·"}</span></td>`
        )
        .join("")}
    </tr>${cfRowHtml}`;
    })
    .join("");
  const foldBar = hasFoldable
    ? `<div class="matrix-fold-bar"><div class="dormant-toggle-row"><button type="button" class="btn ghost sm" data-toggle-inactive-matrix="1">${esc(
        state.showInactiveMatrix
          ? onlyInactiveHidden
            ? t("matrix_hide_inactive", { n: inactiveRows.length })
            : t("matrix_collapse_more", { limit: compactRows.length })
          : onlyInactiveHidden
            ? t("matrix_show_inactive", { n: inactiveRows.length })
            : t("matrix_show_more", { total: weekMatrix.length, n: hiddenCount })
      )}</button></div></div>`
    : "";
  wm.innerHTML = `<table class="matrix"><thead><tr><th>${esc(t("th_habit"))}</th>${headerDays}</tr></thead><tbody>${rows}</tbody></table>${foldBar}`;
  requestAnimationFrame(() => {
    if (prevScrollLeft !== null && wm.scrollWidth > wm.clientWidth) {
      wm.scrollLeft = prevScrollLeft;
    } else {
      scrollWeekMatrixToLatest(wm);
    }
  });
}
window.addEventListener("resize", () => {
  const wm = $("#week-matrix");
  if (wm && wm.scrollWidth > wm.clientWidth && wm.scrollLeft === 0) {
    scrollWeekMatrixToLatest(wm);
  }
});

async function loadWeekMatrix(endDay) {
  const todayIsoNow = localDateISO(new Date());
  const clamped = !endDay || endDay >= todayIsoNow ? null : endDay;
  state.matrixEndDay = clamped;
  try {
    const q = clamped ? `?end=${encodeURIComponent(clamped)}` : "";
    const res = await api(`/api/matrix${q}`);
    renderWeekMatrix(res.dates || [], res.week_matrix || [], clamped);
  } catch (err) {
    toast(t("err_prefix", { msg: err.message }));
  }
}

function renderRhythmsPanel() {
  $$("#rhythm-legend [data-rline]").forEach((b) => {
    const on = b.dataset.rline === "obs" ? state.showRhythmObs : state.showRhythmAi;
    b.classList.toggle("active", on);
  });
  const rl = $("#rhythm-list");
  if (!rl) return;
  const data = state.lastRhythmsData;
  const rhythms = (data && data.rhythms) || [];
  const tomorrowMap = (data && data.tomorrowMap) || {};
  if (!rhythms.length) {
    rl.innerHTML = `<div class="muted sm-text">${esc(t("an_no_entries"))}</div>`;
    return;
  }
  const nowHour = new Date().getHours();
  const activeRhythms = rhythms.filter((r) => (r.hours || []).some((v) => v > 0));
  const emptyRhythms = rhythms.filter((r) => !(r.hours || []).some((v) => v > 0));
  const shownRhythms = !activeRhythms.length || state.showEmptyRhythms ? rhythms : activeRhythms;

  const cardsHtml = shownRhythms
    .map((r) => {
      const mx = Math.max(1, ...r.hours);
      const tm = tomorrowMap[r.habit_id] || {};
      const isMax = r.kind === "max";
      const obsHours = Array.isArray(r.peak_hours) && r.peak_hours.length ? r.peak_hours : r.peak_hour != null ? [r.peak_hour] : [];
      const obsTimes = Array.isArray(r.peak_times) && r.peak_times.length ? r.peak_times : r.peak_time ? [r.peak_time] : [];
      const obsTimeByHr = {};
      obsHours.forEach((hr, i) => { obsTimeByHr[hr] = obsTimes[i] || `${String(hr).padStart(2, "0")}:00`; });

      const aiPeaks =
        Array.isArray(tm.ai_peaks) && tm.ai_peaks.length
          ? tm.ai_peaks
          : tm.ai_peak_hour != null
          ? [{ hour: tm.ai_peak_hour, time: tm.ai_peak_time || `${String(tm.ai_peak_hour).padStart(2, "0")}:00`, prob: (tm.ai_hours && tm.ai_hours[tm.ai_peak_hour]) || 0.5, pct: tm.ai_peak_pct || 50 }]
          : [];
      const aiPeakByHr = {};
      aiPeaks.forEach((pk) => { aiPeakByHr[pk.hour] = pk; });
      const aiMaxP = tm.ai_hours ? Math.max(0.05, ...tm.ai_hours) : 1;

      const scopeForHr = (hr) =>
        Array.isArray(tm.ai_scopes) && tm.ai_scopes[hr] ? tm.ai_scopes[hr] : hr >= nowHour ? "today" : "tomorrow";
      const scopeLabel = (sc) => (sc === "today" ? t("an_later_today") : t("tomorrow"));

      const markers = Array.from({ length: 24 }, (_, hr) => {
        const parts = [];
        if (state.showRhythmObs && obsTimeByHr[hr]) {
          parts.push(`<span class="dot-obs" style="background:${esc(r.color)}" title="${esc(t("leg_obs_peak"))} ~${obsTimeByHr[hr]}"></span>`);
        }
        if (state.showRhythmAi && aiPeakByHr[hr]) {
          const pk = aiPeakByHr[hr];
          const sc = pk.scope || scopeForHr(hr);
          const op = Math.max(0.24, Math.min(1, 0.16 + 0.92 * Number(pk.prob || 0.3))).toFixed(2);
          parts.push(`<span class="dot-ai ${isMax ? "kind-max" : ""}" style="opacity:${op}" title="${esc(scopeLabel(sc))} ~${pk.time} (${pk.pct}%)"></span>`);
        }
        return `<div class="marker-slot">${parts.join("")}</div>`;
      }).join("");

      const bars = r.hours
        .map((cnt, hr) => {
          const pct = cnt > 0 ? Math.max(14, Math.round((cnt / mx) * 100)) : 0;
          const bg = cnt > 0 ? r.color : "var(--surface-2)";
          const aiPk = state.showRhythmAi ? aiPeakByHr[hr] : null;
          const aiCls = aiPk ? `is-ai-peak ${isMax ? "kind-max" : ""}` : "";
          const pTomorrow = tm.ai_hours ? tm.ai_hours[hr] || 0 : 0;
          const haloPct = state.showRhythmAi && tm.ai_hours && pTomorrow > 0.08 ? Math.min(100, Math.round((pTomorrow / aiMaxP) * 92)) : 0;
          const haloOp = Math.max(0.25, Math.min(1, 0.2 + pTomorrow)).toFixed(2);
          const aiTip = tm.ai_hours ? ` · ${scopeLabel(scopeForHr(hr))}: ${Math.round(pTomorrow * 100)}%` : "";
          const nowCls = hr === nowHour ? "is-now-hr" : "";
          return `
            <div class="spark-col ${nowCls}" title="${String(hr).padStart(2, "0")}:00 → ${cnt}×${aiTip}">
              ${haloPct ? `<div class="spark-ai-halo ${isMax ? "kind-max" : ""}" style="height:${haloPct}%;opacity:${haloOp}"></div>` : ""}
              <div class="spark-bar ${aiCls}" style="height:${pct || 6}%;background:${bg};opacity:${cnt ? 0.92 : 0.35}"></div>
            </div>`;
        })
        .join("");

      const metaParts = [];
      if (state.showRhythmObs && obsTimes.length) metaParts.push(`${t("an_obs_short")} ~${obsTimes.join(", ")}`);
      if (state.showRhythmAi && aiPeaks.length) metaParts.push(`24h ~${aiPeaks.map((p) => p.time).join(", ")}`);
      const meta = metaParts.join(" · ") || "—";

      return `
      <div class="rhythm-item">
        <div class="rhythm-head">
          <strong>${esc(r.habit_name)}</strong>
          <span class="mono muted">${esc(meta)}</span>
        </div>
        <div class="spark-markers">${markers}</div>
        <div class="spark24">${bars}</div>
        <div class="spark-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>
      </div>`;
    })
    .join("");
  const foldRhythmHtml =
    activeRhythms.length && emptyRhythms.length
      ? `<div class="dormant-toggle-row" style="margin-top:6px;"><button type="button" class="btn ghost sm" data-toggle-empty-rhythms="1">${esc(
          state.showEmptyRhythms
            ? t("rhythm_hide_empty", { n: emptyRhythms.length })
            : t("rhythm_show_empty", { n: emptyRhythms.length })
        )}</button></div>`
      : "";
  rl.innerHTML = cardsHtml + foldRhythmHtml;
}

async function loadAnalysis() {
  const [board, latestSettings] = await Promise.all([
    ensureAnalysisBoard(true),
    api("/api/settings").catch(() => null),
  ]);
  if (latestSettings && typeof latestSettings === "object") {
    state.settings = { ...(state.settings || {}), ...latestSettings };
    state.moodGroups = parseMoodGroups(state.settings);
    const savedMg = String(state.settings.active_mood_group || state.activeMoodGroup || "alltag");
    state.activeMoodGroup = savedMg === "all" || state.moodGroups.some((g) => g.id === savedMg) ? savedMg : (state.moodGroups[0] ? state.moodGroups[0].id : "all");
  }
  const ai = board.ai || {};
  renderStateCurveSection(ai.state_curves || [], ai.timeline_meta || null);

  // 1. 7-day matrix (supports instant week-by-week paging into older history!)
  if (state.matrixEndDay) {
    await loadWeekMatrix(state.matrixEndDay);
  } else {
    renderWeekMatrix(board.last7_dates || [], board.week_matrix || [], null);
  }

  // 2. 24h Rhythm + Multi-Peak Tomorrow markers (confidence-scaled opacity + calm terracotta for Less/Weniger)
  state.lastRhythmsData = { rhythms: board.rhythms || [], tomorrowMap: ai.tomorrow || {} };
  renderRhythmsPanel();

  // 3. AI Prediction vs Actual (visible error right from Day 1!)
  const calBox = $("#ai-calibration-list");
  const cal = ai.calibration || [];
  $("#ai-mae-badge").textContent = ai.overall_mae != null ? t("an_mae", { v: fmtNum(ai.overall_mae) }) : "";
  if (!cal.length) {
    calBox.innerHTML = `<div class="muted sm-text">${esc(t("no_habits_yet"))}</div>`;
  } else {
    const calRows = cal
      .map(
        (c) => `
      <tr>
        <td><span class="ev-dot" style="background:${esc(c.color)};display:inline-block;margin-right:6px;"></span>${esc(c.habit_name)}</td>
        <td class="mono">${fmtNum(c.ai_predicted)}</td>
        <td class="mono"><strong>${fmtNum(c.actual)}</strong></td>
        <td class="mono ${c.error <= 0.4 ? "pos" : c.error >= 1.2 ? "neg" : "muted"}">±${fmtNum(c.error)}</td>
      </tr>`
      )
      .join("");
    calBox.innerHTML = `<table class="matrix"><thead><tr><th>${esc(t("th_habit"))}</th><th>${esc(t("th_ai"))}</th><th>${esc(t("th_logged"))}</th><th>${esc(t("th_error"))}</th></tr></thead><tbody>${calRows}</tbody></table>`;
  }

  // 4. User Hypotheses + AI Assumptions (no technical warmup nag!)
  const hl = $("#hyp-eval-list");
  const verdictMeta = {
    collecting: [t("verdict_collecting"), ""],
    neutral: [t("verdict_neutral"), ""],
    confirmed: [t("verdict_confirmed"), "pos-chip"],
    surprising: [t("verdict_surprising"), "neg-chip"],
    positive: [t("verdict_positive"), "pos-chip"],
    negative: [t("verdict_negative"), "neg-chip"],
  };

  const renderHypCard = (h) => {
    const [vLbl, vCls] = verdictMeta[h.verdict] || [h.verdict, ""];
    const expChipHtml =
      h.expected_weight == null
        ? ""
        : Math.abs(h.expected_weight) < 1e-6
        ? ` <span class="chip">${esc(t("hyp_open"))}</span>`
        : ` <span class="chip ${edgeValenceChipClass(h.expected_weight, habitKindById(h.target_id))}">${esc(h.expected_weight > 0 ? t("hyp_pos") : t("hyp_neg"))}</span>`;
    const stats =
      h.avg_with != null && h.avg_without != null
        ? t("hyp_stats", {
            w: fmtNum(h.avg_with),
            wo: fmtNum(h.avg_without),
            d: `${h.delta >= 0 ? "+" : ""}${fmtNum(h.delta)}`,
          })
        : t("hyp_days", { w: h.days_with, wo: h.days_without });
    return `
      <div class="hyp-card">
        <div class="hyp-head">
          <span><strong>${esc(h.source_name)}</strong> <span class="muted">(${esc(windowLabel(h.context_window))})</span>${expChipHtml} → <strong>${esc(h.target_name)}</strong></span>
          <span class="chip ${vCls}">${esc(vLbl)}</span>
        </div>
        <div class="mono sm-text muted">${esc(stats)}</div>
        ${h.note ? `<div class="sm-text muted" style="margin-top:3px;">„${esc(h.note)}“</div>` : ""}
      </div>`;
  };

  hl.innerHTML = board.hypotheses.length
    ? board.hypotheses.map(renderHypCard).join("")
    : "";

  const ail = $("#ai-assumptions-list");
  const aiItems = ai.assumptions || [];
  ail.innerHTML = aiItems.length
    ? aiItems
        .map((a) => {
          const dirCls = a.is_state_target
            ? a.direction > 0 ? "pos-chip" : "neg-chip"
            : edgeValenceChipClass(a.predicted_delta, habitKindById(a.target_id));
          const dirTxt = a.direction > 0 ? `+${fmtNum(a.predicted_delta)}` : `${fmtNum(a.predicted_delta)}`;
          const tgtLabel = a.is_state_target
            ? dimName({ id: String(a.target_id || "").replace(/^state:/, ""), name: a.target_name })
            : a.target_name;
          const localizedSummary = a.is_state_target
            ? t("ai_sum_state", {
                src: a.source_name,
                dst: tgtLabel,
                delta: dirTxt,
                dir: a.predicted_delta >= 0 ? t("higher") : t("lower"),
              })
            : t("ai_sum_habit", {
                src: a.source_name,
                win: windowLabel(a.context_window),
                dst: tgtLabel,
                delta: dirTxt,
                dir: a.predicted_delta >= 0 ? t("higher") : t("lower"),
              });
          const btnHtml = a.is_state_target
            ? `<span class="chip ai-chip">${esc(t("btn_mood"))}</span>`
            : a.already_saved
            ? `<span class="chip ${a.contradicts_saved ? "neg-chip" : "pos-chip"}">${esc(a.contradicts_saved ? t("ai_contradicts") : t("ai_adopted"))}</span>`
            : `<button type="button" class="btn ghost sm" data-adopt-ai="1" data-src="${esc(a.source_id)}" data-dst="${esc(a.target_id)}" data-win="${esc(a.context_window)}" data-dir="${a.direction}" data-delta="${a.predicted_delta}">${esc(t("btn_adopt_ai"))}</button>`;
          return `
          <div class="hyp-card ai-card">
            <div class="hyp-head">
              <span>
                <span class="chip ai-chip" style="margin-right:4px;">${esc(t("ai_assump_badge"))}</span>
                <strong>${esc(a.source_name)}</strong>
                <span class="muted">(${esc(windowLabel(a.context_window))})</span>
                → <strong>${esc(tgtLabel)}</strong>
              </span>
              <span class="chip ${dirCls}">Δ ${dirTxt}</span>
            </div>
            <div class="sm-text muted">${esc(localizedSummary)}</div>
            <div class="row-end" style="margin-top:6px;">
              ${btnHtml}
            </div>
          </div>`;
        })
        .join("")
    : !board.hypotheses.length
    ? `<div class="muted sm-text">${esc(t("an_no_hyps"))}</div>`
    : "";

  if (board.discovered.length) {
    $("#discovered-block").classList.remove("hidden");
    $("#discovered-list").innerHTML = board.discovered.map(renderHypCard).join("");
  } else {
    $("#discovered-block").classList.add("hidden");
  }

  // 5. Collapsible AI Transparency Ledger ("Was die KI gerade sieht" — zero blackbox!)
  const audit = ai.feature_audit || {
    habits_count: (board.week_matrix || []).length,
    state_dims_count: (ai.state_curves || []).length,
    observed_days: board.observed_days || 0,
    events_count: 0,
    snapshots_count: 0,
    active_tags: [],
    pending_tags: [],
  };
  const actTags = audit.active_tags || [];
  const pendTags = audit.pending_tags || [];
  const metaEl = $("#ai-audit-summary-meta");
  if (metaEl) {
    metaEl.textContent = t("an_audit_meta", {
      h: audit.habits_count,
      d: audit.state_dims_count,
      tg: actTags.length,
    });
  }
  const bodyEl = $("#ai-audit-body");
  if (bodyEl) {
    const actTagsHtml = actTags.length
      ? actTags.map((x) => `<span class="tag-pill">#${esc(x.tag)} · ${x.days}${esc(t("day_short"))}</span>`).join("")
      : `<span class="muted">${esc(t("an_audit_no_active_tags"))}</span>`;
    const pendRowHtml = pendTags.length
      ? `<div class="ai-audit-row">
          <span class="ai-audit-lbl">${esc(t("an_audit_pending_lbl"))}</span>
          <span class="ai-audit-val">${pendTags.map((x) => `<span class="chip">#${esc(x.tag)} · ${x.days}${esc(t("day_short"))}</span>`).join("")} <span class="sm-text">${esc(t("an_audit_pending_hint"))}</span></span>
        </div>`
      : "";
    bodyEl.innerHTML = `
      <div class="ai-audit-row">
        <span class="ai-audit-lbl">${esc(t("an_audit_tabpfn_lbl", { engine: ai.engine_label || "TabPFN" }))}</span>
        <span class="ai-audit-val">${esc(t("an_audit_tabpfn_val", { h: audit.habits_count, d: audit.state_dims_count, days: audit.observed_days }))} ${actTagsHtml}</span>
      </div>
      ${pendRowHtml}
      <div class="ai-audit-row">
        <span class="ai-audit-lbl">${esc(t("an_audit_ode_lbl"))}</span>
        <span class="ai-audit-val">${esc(t("an_audit_ode_val", { ev: audit.events_count, sn: audit.snapshots_count }))}</span>
      </div>
      <div class="ai-audit-row">
        <span class="ai-audit-lbl">${esc(t("an_audit_priv_lbl"))}</span>
        <span class="ai-audit-val">${esc(t("an_audit_priv_val"))}</span>
      </div>
    `;
  }
}

// ---- EVENT BINDING ----
function bindEvents() {
  $$("[data-tab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

  $("#btn-prev-day").addEventListener("click", () => { state.day = shiftDate(state.day, -1); state.logWindowHours = 0; resetLogRange(false); loadToday(); });
  $("#btn-next-day").addEventListener("click", () => { state.day = shiftDate(state.day, +1); state.logWindowHours = state.day === localDateISO(new Date()) ? 24 : 0; resetLogRange(false); loadToday(); });
  $("#btn-go-today").addEventListener("click", () => { state.day = localDateISO(new Date()); state.logWindowHours = 24; resetLogRange(false); loadToday(); });
  $("#day-picker").addEventListener("change", (e) => { if (e.target.value) { state.day = e.target.value; state.logWindowHours = state.day === localDateISO(new Date()) ? 24 : 0; resetLogRange(false); loadToday(); } });

  // Quick always-visible rolling window pills: 24h (default), 7T, 30T
  const winPills = $("#log-window-pills");
  if (winPills) {
    winPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-log-window]");
      if (!btn) return;
      const hrs = Number(btn.dataset.logWindow) || 24;
      state.day = localDateISO(new Date());
      state.logWindowHours = hrs;
      state.logRange = null;
      state.logRangeData = null;
      state.logWindowKey = null;
      state.logWindowData = null;
      const bar = $("#log-range-bar");
      if (bar) bar.classList.add("hidden");
      syncLogWindowPills();
      ensureRollingLogWindow(true);
    });
  }

  // Multi-day log history & custom date-range jump
  $("#btn-log-load-more").addEventListener("click", () => {
    if (!state.logRange && needsAutoLogHistory()) {
      const { start, end } = getAutoLogWindow();
      loadLogRange(shiftDate(start, -30), end);
      return;
    }
    const curStart = state.logRange ? state.logRange.start : state.day;
    const curEnd = state.logRange ? state.logRange.end : state.day;
    loadLogRange(shiftDate(curStart, -3), curEnd);
  });
  $("#btn-log-reset").addEventListener("click", () => resetLogRange(true));
  $("#btn-toggle-log-range").addEventListener("click", () => {
    const bar = $("#log-range-bar");
    const willShow = bar.classList.contains("hidden");
    bar.classList.toggle("hidden", !willShow);
    if (willShow) {
      const endVal = state.logRange ? state.logRange.end : state.day;
      const startVal = state.logRange
        ? state.logRange.start
        : needsAutoLogHistory()
        ? shiftDate(endVal, -29)
        : shiftDate(endVal, -6);
      $("#log-range-start").value = startVal;
      $("#log-range-end").value = endVal;
    }
  });
  $("#btn-apply-log-range").addEventListener("click", () => {
    const s = $("#log-range-start").value;
    const e = $("#log-range-end").value || state.day;
    if (s && e) loadLogRange(s, e);
  });
  $("#log-range-bar").addEventListener("click", (e) => {
    const pBtn = e.target.closest("[data-log-preset]");
    if (!pBtn) return;
    const days = Number(pBtn.dataset.logPreset) || 7;
    const endVal = $("#log-range-end").value || (state.logRange ? state.logRange.end : state.day);
    const startVal = shiftDate(endVal, -(days - 1));
    loadLogRange(startVal, endVal);
  });

  // Today filters & sort toggle
  $("#today-kind-pills").addEventListener("click", (e) => {
    const pill = e.target.closest("[data-fkind]");
    if (!pill) return;
    state.filterKind = pill.dataset.fkind;
    if (state.filterKind === "focus") localStorage.setItem("daily_today_focus", "1");
    else if (state.filterKind === "all") localStorage.setItem("daily_today_focus", "0");
    if (state.filterQuery.trim()) {
      state.filterQuery = "";
      const sInp = $("#today-search");
      if (sInp) sInp.value = "";
      hideFilterAutocomplete("#today-search-ac");
    }
    state.showDormantToday = false;
    $$("#today-kind-pills [data-fkind]").forEach((p) => p.classList.toggle("active", p === pill));
    if (state.todayData) renderToday(state.todayData);
  });
  $("#today-sort-switch").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sort]");
    if (!btn) return;
    state.sortMode = btn.dataset.sort;
    localStorage.setItem("daily_sort_mode", state.sortMode);
    syncSortUI();
    if (state.todayData) renderToday(state.todayData);
  });
  $("#today-search").addEventListener("input", (e) => {
    state.filterQuery = e.target.value;
    todayAcIdx = renderFilterAutocomplete("#today-search", "#today-search-ac", "today", -1);
    if (state.todayData) renderToday(state.todayData);
  });
  $("#today-search").addEventListener("focus", () => {
    if ($("#today-search").value.trim()) {
      todayAcIdx = renderFilterAutocomplete("#today-search", "#today-search-ac", "today", -1);
    }
  });
  $("#today-search").addEventListener("blur", () => {
    setTimeout(() => hideFilterAutocomplete("#today-search-ac"), 120);
  });
  $("#today-search").addEventListener("keydown", (e) => {
    const items = $$("#today-search-ac .ac-item");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!items.length) {
        todayAcIdx = renderFilterAutocomplete("#today-search", "#today-search-ac", "today", 0, { forceAll: true, autoSelectFirst: true });
      } else {
        todayAcIdx = (todayAcIdx + 1) % items.length;
        items.forEach((el, i) => el.classList.toggle("is-active", i === todayAcIdx));
      }
      return;
    }
    if (e.key === "ArrowUp" && items.length) {
      e.preventDefault();
      todayAcIdx = todayAcIdx <= 0 ? items.length - 1 : todayAcIdx - 1;
      items.forEach((el, i) => el.classList.toggle("is-active", i === todayAcIdx));
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && items.length && todayAcIdx >= 0 && items[todayAcIdx]) {
      e.preventDefault();
      const val = items[todayAcIdx].dataset.acVal || "";
      $("#today-search").value = val;
      state.filterQuery = val;
      hideFilterAutocomplete("#today-search-ac");
      if (state.todayData) renderToday(state.todayData);
      return;
    }
    if (e.key === "Escape") {
      if (items.length) {
        hideFilterAutocomplete("#today-search-ac");
      } else if ($("#today-search").value) {
        $("#today-search").value = "";
        state.filterQuery = "";
        if (state.todayData) renderToday(state.todayData);
      }
    }
  });
  $("#today-search-ac").addEventListener("mousedown", (e) => {
    const item = e.target.closest(".ac-item[data-ac-val]");
    if (!item) return;
    e.preventDefault();
    const val = item.dataset.acVal || "";
    $("#today-search").value = val;
    state.filterQuery = val;
    hideFilterAutocomplete("#today-search-ac");
    if (state.todayData) renderToday(state.todayData);
  });

  // Quick-create card on Today bar (target/period for Mehr/Weniger, unit for Messwert)
  const syncQuickCreateKindUI = () => {
    const kind = $("#qc-kind").value;
    const isGoal = kind === "min" || kind === "max";
    const isMeasure = kind === "measure";
    $("#qc-target").classList.toggle("hidden", !isGoal);
    $("#qc-period").classList.toggle("hidden", !isGoal);
    if ($("#qc-unit-wrap")) $("#qc-unit-wrap").classList.toggle("hidden", !isMeasure);
    else if ($("#qc-unit")) $("#qc-unit").classList.toggle("hidden", !isMeasure);
    if (!isGoal) $("#qc-target").value = "";
    if (!isMeasure && $("#qc-unit")) $("#qc-unit").value = "";
  };
  $("#qc-kind").addEventListener("change", syncQuickCreateKindUI);
  syncQuickCreateKindUI();

  bindUnitAutocomplete("#qc-unit", "#qc-unit-ac");
  bindUnitAutocomplete("#hf-unit", "#hf-unit-ac");

  $("#log-filter-chip")?.addEventListener("click", (e) => {
    if (!e.target.closest("#btn-clear-log-filter")) return;
    const inp = $("#today-search");
    if (inp) inp.value = "";
    state.filterQuery = "";
    state.toggledFocus = [];
    hideFilterAutocomplete("#today-search-ac");
    if (state.todayData) renderToday(state.todayData);
  });

  const qcColorInp = $("#qc-color");
  if (qcColorInp) {
    qcColorInp.addEventListener("input", (e) => {
      qcColorDirty = true;
      syncQuickCreateColor(e.target.value);
    });
    qcColorInp.addEventListener("change", (e) => {
      qcColorDirty = true;
      syncQuickCreateColor(e.target.value);
      rememberHabitColor(e.target.value);
    });
    syncQuickCreateColor();
  }

  function setMobileQuickCreateOpen(open, focusInput = false) {
    const form = $("#quick-create-form");
    const btn = $("#btn-qc-mobile-toggle");
    if (!form) return;
    form.classList.toggle("is-mobile-open", !!open);
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open && focusInput) {
      form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setTimeout(() => $("#qc-name")?.focus(), 40);
    }
  }
  $("#btn-qc-mobile-toggle")?.addEventListener("click", () => {
    const form = $("#quick-create-form");
    const next = !(form && form.classList.contains("is-mobile-open"));
    setMobileQuickCreateOpen(next, next);
  });
  $("#tk-habit")?.addEventListener("change", () => {
    const sel = $("#tk-habit");
    if (sel && sel.value === "__new__") {
      sel.value = "";
      state._pendingTaskHabitSelect = true;
      setMobileQuickCreateOpen(true, true);
    }
  });

  $("#quick-create-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#qc-name").value.trim();
    const kind = $("#qc-kind").value;
    const isGoal = kind === "min" || kind === "max";
    const rawT = $("#qc-target").value.trim();
    const target = isGoal && rawT !== "" ? Number(rawT) : null;
    const target_period = isGoal ? ($("#qc-period").value || "day") : "day";
    const unit = kind === "measure" ? ($("#qc-unit")?.value.trim() || "") : "x";
    const color = normalizeHexColor($("#qc-color")?.value) || getDefaultHabitColor();
    if (!name) return;
    try {
      const created = await api("/api/habits", {
        method: "POST",
        body: JSON.stringify({ name, kind, target, target_period, unit, color }),
      });
      rememberHabitColor(color);
      qcColorDirty = false;
      syncQuickCreateColor(color);
      $("#qc-name").value = "";
      $("#qc-target").value = "";
      if ($("#qc-unit")) $("#qc-unit").value = "";
      $("#qc-period").value = "day";
      syncQuickCreateKindUI();
      setMobileQuickCreateOpen(false, false);
      toast(t("habit_created", { name }));
      await loadToday();
      if (state._pendingTaskHabitSelect && created && created.id) {
        state._pendingTaskHabitSelect = false;
        const habSel = $("#tk-habit");
        if (habSel) habSel.value = created.id;
        $("#task-quick-form")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        $("#tk-title")?.focus();
      }
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Habit cards click delegation (actions + inline measure form + active-start adjust + multi-toggle focus clusters)
  const handleCardAreaSubmit = async (e) => {
    const form = e.target.closest(".hc-measure-form[data-measure-form]");
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.measureForm;
    const inp = form.querySelector(".hc-measure-inp");
    if (!inp) return;
    await logMeasureValue(id, inp.value);
  };
  const handleCardAreaFocusIn = (e) => {
    if (e.target && e.target.classList && e.target.classList.contains("hc-measure-inp")) {
      setTimeout(() => {
        try { e.target.select(); } catch {}
      }, 0);
    }
  };
  const handleCardAreaClick = async (e) => {
    if (e.target.closest(".hc-measure-form")) return;
    const tkChip = e.target.closest("[data-focus-tasks-habit]");
    if (tkChip) {
      e.stopPropagation();
      const hid = tkChip.dataset.focusTasksHabit;
      state.taskFilterHabitId = state.taskFilterHabitId === hid ? null : hid;
      renderTasksPanel();
      const panel = $("#tasks-panel");
      if (panel) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const activeChip = e.target.closest(".active-chip[data-active-id]");
    if (activeChip) {
      e.stopPropagation();
      const id = activeChip.dataset.activeId;
      const h = state.habits.find((x) => x.id === id);
      if (!h || !h.active_since) return;
      const curHHMM = String(h.active_since).slice(11, 16);
      const ans = prompt(t("session_edit_start_prompt", { name: h.name }), curHHMM);
      if (ans === null) return;
      const trimmed = ans.trim();
      try {
        if (trimmed === "") {
          await api(`/api/habits/${encodeURIComponent(id)}/toggle-active`, { method: "POST", body: JSON.stringify({ cancel: true }) });
          toast(t("session_cancelled", { name: h.name }));
        } else if (/^\d{1,2}:\d{2}$/.test(trimmed)) {
          const [hh, mm] = trimmed.split(":").map((x) => x.padStart(2, "0"));
          const dayPrefix = String(h.active_since).slice(0, 10) || localDateISO(new Date());
          await api(`/api/habits/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ active_since: `${dayPrefix}T${hh}:${mm}:00` }),
          });
          toast(t("time_updated", { v: `${hh}:${mm}` }));
        }
        await loadToday();
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
      return;
    }
    const cycleBtn = e.target.closest("[data-cycle-period]");
    if (cycleBtn) {
      const id = cycleBtn.dataset.cyclePeriod;
      const h = ((state.todayData && state.todayData.habits) || []).find((x) => x.id === id);
      if (h) {
        const tKeys = PERIOD_ORDER.filter((p) => habitTargetsMap(h)[p] !== undefined);
        if (tKeys.length > 1) {
          const cur = resolveCardPeriodView(h).activePer;
          const nextPer = tKeys[(tKeys.indexOf(cur) + 1) % tKeys.length];
          state.cardPeriodView[id] = nextPer;
          try {
            localStorage.setItem("daily_card_period_view", JSON.stringify(state.cardPeriodView));
          } catch {}
          renderToday(state.todayData);
        }
      }
      return;
    }
    const jumpBtn = e.target.closest("[data-jump-habit]");
    if (jumpBtn) {
      const targetId = jumpBtn.dataset.jumpHabit;
      if (targetId && ((state.todayData && state.todayData.habits) || []).some((x) => x.id === targetId)) {
        if (!state.toggledFocus.includes(targetId)) {
          state.toggledFocus.push(targetId);
        }
        clearRouteHighlight();
        renderToday(state.todayData);
        requestAnimationFrame(() => {
          const fc = $("#focus-clusters");
          if (fc && !fc.classList.contains("hidden")) {
            fc.scrollIntoView({ behavior: "smooth", block: "start" });
            const targetEl = fc.querySelector(`.habit-card[data-id="${CSS.escape(targetId)}"]`);
            if (targetEl) {
              targetEl.classList.remove("card-pull-pulse");
              void targetEl.offsetWidth;
              targetEl.classList.add("card-pull-pulse");
            }
          }
        });
      }
      return;
    }
    const btn = e.target.closest("button[data-act]");
    if (btn) {
      const id = btn.dataset.id;
      if (btn.dataset.act === "tap") quickTap(id);
      if (btn.dataset.act === "toggle-active") toggleHabitActive(id);
      if (btn.dataset.act === "custom") openCustomLog(id);
      if (btn.dataset.act === "edit") {
        setTab("setup", { editId: id });
      }
      return;
    }
    if (e.target.closest("button, a, input, select, form")) return;
    const card = e.target.closest(".habit-card[data-id]");
    if (card) {
      const id = card.dataset.id;
      const idx = state.toggledFocus.indexOf(id);
      if (idx >= 0) state.toggledFocus.splice(idx, 1);
      else state.toggledFocus.push(id);
      clearRouteHighlight();
      if (state.todayData) renderToday(state.todayData);
    }
  };
  $("#habit-grid").addEventListener("click", handleCardAreaClick);
  $("#habit-grid").addEventListener("submit", handleCardAreaSubmit);
  $("#habit-grid").addEventListener("focusin", handleCardAreaFocusIn);
  $("#focus-clusters").addEventListener("click", handleCardAreaClick);
  $("#focus-clusters").addEventListener("submit", handleCardAreaSubmit);
  $("#focus-clusters").addEventListener("focusin", handleCardAreaFocusIn);
  const dormantWrap = $("#dormant-habits-wrap");
  if (dormantWrap) {
    dormantWrap.addEventListener("submit", handleCardAreaSubmit);
    dormantWrap.addEventListener("focusin", handleCardAreaFocusIn);
    dormantWrap.addEventListener("click", (e) => {
      if (e.target.closest("[data-toggle-dormant]")) {
        state.showDormantToday = !state.showDormantToday;
        if (state.todayData) renderToday(state.todayData);
        return;
      }
      handleCardAreaClick(e);
    });
  }
  const wmBox = $("#week-matrix");
  if (wmBox) {
    wmBox.addEventListener("click", (e) => {
      if (e.target.closest("[data-toggle-inactive-matrix]")) {
        state.showInactiveMatrix = !state.showInactiveMatrix;
        if (state.lastMatrixData) {
          renderWeekMatrix(state.lastMatrixData.dates, state.lastMatrixData.weekMatrix, state.lastMatrixData.endDay);
        }
        return;
      }
      const habitRow = e.target.closest("[data-matrix-habit]");
      if (habitRow && state.lastMatrixData) {
        const hid = habitRow.dataset.matrixHabit;
        state.selectedMatrixHabitId = state.selectedMatrixHabitId === hid ? null : hid;
        renderWeekMatrix(state.lastMatrixData.dates, state.lastMatrixData.weekMatrix, state.lastMatrixData.endDay);
      }
    });
  }
  const rlBox = $("#rhythm-list");
  if (rlBox) {
    rlBox.addEventListener("click", (e) => {
      if (!e.target.closest("[data-toggle-empty-rhythms]")) return;
      state.showEmptyRhythms = !state.showEmptyRhythms;
      renderRhythmsPanel();
    });
  }
  $("#btn-clear-focus").addEventListener("click", () => {
    state.toggledFocus = [];
    if (state.todayData) renderToday(state.todayData);
  });

  $("#habit-grid").addEventListener("pointerover", (e) => {
    if (e.pointerType !== "mouse") return;
    const card = e.target.closest(".habit-card[data-id]");
    clearRouteHighlight();
    if (card) applyRouteHighlight(card.dataset.id);
  });
  $("#habit-grid").addEventListener("pointerleave", clearRouteHighlight);

  // Day log interactions (full editor modal for events & snapshots + quick delete)
  $("#event-list").addEventListener("click", async (e) => {
    const snapDel = e.target.closest("[data-snap-del]");
    if (snapDel) {
      await api(`/api/snapshots/${snapDel.dataset.snapDel}`, { method: "DELETE" });
      toast(t("deleted_snap"));
      await refreshAfterLogMutation();
      return;
    }
    const snapEdit = e.target.closest("[data-snap-edit]");
    if (snapEdit) {
      const sn = state.logSnapsById[Number(snapEdit.dataset.snapEdit)];
      if (sn) openMoodModal(sn);
      return;
    }
    const delBtn = e.target.closest("[data-ev-del]");
    if (delBtn) {
      await api(`/api/events/${delBtn.dataset.evDel}`, { method: "DELETE" });
      toast(t("deleted_entry"));
      await refreshAfterLogMutation();
      return;
    }
    const editBtn = e.target.closest("[data-ev-edit]");
    if (editBtn) {
      const ev = state.logEventsById[Number(editBtn.dataset.evEdit)];
      if (ev) openEditEventModal(ev);
      return;
    }
    const timeEl = e.target.closest("[data-ev-time]");
    if (timeEl) {
      const ev = state.logEventsById[Number(timeEl.dataset.evTime)];
      if (ev) openEditEventModal(ev, "#ee-time");
      return;
    }
    const amtEl = e.target.closest("[data-ev-amt]");
    if (amtEl) {
      const ev = state.logEventsById[Number(amtEl.dataset.evAmt)];
      if (ev) openEditEventModal(ev, "#ee-amount");
      return;
    }
    const noteEl = e.target.closest("[data-ev-note]");
    if (noteEl) {
      const ev = state.logEventsById[Number(noteEl.dataset.evNote)];
      if (ev) openEditEventModal(ev, "#ee-note");
      return;
    }
    const rowToggle = e.target.closest("[data-ev-toggle]");
    if (rowToggle) {
      const evId = String(rowToggle.dataset.evToggle);
      const entryWrap = rowToggle.closest(".ev-entry");
      const wasOpen = entryWrap?.classList.contains("expanded");
      $("#event-list").querySelectorAll(".ev-entry.expanded").forEach((el) => {
        el.classList.remove("expanded");
        el.querySelector(".ev-detail")?.classList.add("hidden");
        const ch = el.querySelector(".ev-chevron");
        if (ch) ch.textContent = "▸";
      });
      if (!wasOpen && entryWrap) {
        state.expandedLogEventId = evId;
        entryWrap.classList.add("expanded");
        entryWrap.querySelector(".ev-detail")?.classList.remove("hidden");
        const ch = entryWrap.querySelector(".ev-chevron");
        if (ch) ch.textContent = "▾";
      } else {
        state.expandedLogEventId = null;
      }
    }
  });

  // Day log event editor modal handlers
  $("#btn-close-ee").addEventListener("click", closeEditEventModal);
  $("#btn-cancel-ee").addEventListener("click", closeEditEventModal);
  $("#edit-event-modal").addEventListener("click", (e) => {
    if (e.target.id === "edit-event-modal") closeEditEventModal();
  });
  ["#ee-start", "#ee-time", "#ee-habit"].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener("change", () => updateEditEventDurationHint(true));
  });
  $("#btn-ee-delete").addEventListener("click", async () => {
    const evId = $("#ee-id").value;
    if (!evId) return;
    try {
      await api(`/api/events/${evId}`, { method: "DELETE" });
      closeEditEventModal();
      toast(t("deleted_entry"));
      await refreshAfterLogMutation();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#ee-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const evId = $("#ee-id").value;
    const habit_id = $("#ee-habit").value;
    const dayIso = $("#ee-date").value || state.day;
    const endHHMM = $("#ee-time").value || "12:00";
    const startHHMM = $("#ee-start").value;
    const amount = Number(String($("#ee-amount").value).replace(",", "."));
    const note = $("#ee-note").value.trim();
    if (Number.isNaN(amount) || amount === 0) {
      toast(t("prompt_amt_err"));
      return;
    }
    const orig = state.editingEvent || {};
    const patch = {
      habit_id,
      amount,
      occurred_at: `${dayIso}T${endHHMM}:00`,
      note,
    };
    if (startHHMM) {
      patch.window_minutes = computeTimeDiffMin(startHHMM, endHHMM);
    } else if (orig.source !== "retro") {
      patch.window_minutes = 0;
    }
    try {
      await api(`/api/events/${evId}`, { method: "PATCH", body: JSON.stringify(patch) });
      closeEditEventModal();
      toast(t("entry_updated"));
      await refreshAfterLogMutation();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Quick-pick existing #tag chips + inline # autocomplete in Todos, Mood, Custom Log, Edit Entry & Retro!
  document.body.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tag-pick]");
    if (!chip) return;
    const inp = $(chip.dataset.tagInput);
    toggleTagInInput(inp, chip.dataset.tagPick);
    renderTagSuggestChips(chip.dataset.tagBox, chip.dataset.tagInput);
  });
  [
    ["#tk-tag-chips", "#tk-title"],
    ["#mood-tag-chips", "#mood-note"],
    ["#cl-tag-chips", "#cl-note"],
    ["#ee-tag-chips", "#ee-note"],
    ["#retro-tag-chips", "#retro-note"],
  ].forEach(([boxSel, inpSel]) => {
    const inp = $(inpSel);
    if (!inp) return;
    inp.addEventListener("input", () => renderTagSuggestChips(boxSel, inpSel));
    attachHashTagAutocomplete(inp, boxSel, inpSel);
  });

  // Custom log modal
  $("#btn-close-cl").addEventListener("click", closeCustomLog);
  $("#btn-cancel-cl").addEventListener("click", closeCustomLog);
  ["#cl-start", "#cl-time"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("input", () => updateCustomLogDurationHint(true));
    el.addEventListener("change", () => updateCustomLogDurationHint(true));
  });
  $("#custom-log-modal").addEventListener("click", (e) => {
    if (e.target.id === "custom-log-modal") closeCustomLog();
    const ago = e.target.closest("[data-ago]");
    if (ago) {
      const mins = Number(ago.dataset.ago);
      const nowDt = new Date();
      const dt = new Date(nowDt.getTime() - mins * 60000);
      const h = state.habits.find((x) => x.id === $("#cl-habit-id").value);
      if (h && h.block_minutes && Number(h.block_minutes) > 0 && $("#cl-start")) {
        $("#cl-start").value = localTimeHHMM(dt);
        $("#cl-time").value = localTimeHHMM(nowDt);
        updateCustomLogDurationHint(true);
      } else {
        $("#cl-time").value = localTimeHHMM(dt);
      }
    }
  });
  $("#cl-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const habit_id = $("#cl-habit-id").value;
    const h = state.habits.find((x) => x.id === habit_id);
    const amount = Number(String($("#cl-amount").value).replace(",", "."));
    const hhmm = $("#cl-time").value;
    const startVal = h && h.block_minutes && $("#cl-start") ? $("#cl-start").value : "";
    const window_minutes = startVal ? computeTimeDiffMin(startVal, hhmm) : 0;
    const note = $("#cl-note").value.trim();
    try {
      await api("/api/events", {
        method: "POST",
        body: JSON.stringify({
          habit_id,
          amount,
          occurred_at: `${state.day}T${hhmm}:00`,
          window_minutes,
          source: "manual",
          note,
        }),
      });
      closeCustomLog();
      toast(t("saved"));
      await loadToday();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Retro modal
  $("#btn-open-retro").addEventListener("click", openRetroModal);
  $("#btn-close-retro").addEventListener("click", closeRetroModal);
  $("#btn-cancel-retro").addEventListener("click", closeRetroModal);
  $("#retro-modal").addEventListener("click", (e) => {
    if (e.target.id === "retro-modal") closeRetroModal();
    const winBtn = e.target.closest("[data-win]");
    if (winBtn) {
      state.retroWindowMin = Number(winBtn.dataset.win);
      $$("#retro-modal [data-win]").forEach((b) => b.classList.toggle("active", b === winBtn));
    }
    const stepBtn = e.target.closest("[data-rstep]");
    if (stepBtn) {
      const id = stepBtn.dataset.rstep;
      const d = Number(stepBtn.dataset.d);
      const h = state.habits.find((x) => x.id === id);
      const step = habitTapStep(h);
      state.retroAmounts[id] = Math.max(0, Math.round(((state.retroAmounts[id] || 0) + d * step) * 1000) / 1000);
      renderRetroRows();
    }
  });
  $("#retro-modal").addEventListener("input", (e) => {
    if (e.target && e.target.id === "retro-new-habit") {
      renderRetroRows();
      return;
    }
    const inp = e.target.closest("[data-rmeas]");
    if (!inp) return;
    const id = inp.dataset.rmeas;
    const raw = inp.value.trim().replace(",", ".");
    const num = raw === "" ? 0 : Number(raw);
    if (raw === "" || !Number.isFinite(num)) delete state.retroAmounts[id];
    else state.retroAmounts[id] = num;
    const row = inp.closest(".retro-row");
    if (row) row.classList.toggle("has-val", raw !== "" && Number.isFinite(num) && num !== 0);
    const chosen = Object.entries(state.retroAmounts).filter(([, v]) => v !== "" && v != null && Number.isFinite(Number(v)) && Number(v) !== 0);
    $("#retro-summary").textContent = chosen.length
      ? chosen
          .map(([hid, v]) => {
            const h = state.habits.find((x) => x.id === hid);
            if (h && h.kind === "measure") return `${fmtNum(v)}${h.unit ? ` ${h.unit}` : ""} ${h.name}`;
            return `${Number(v) > 0 ? "+" : ""}${fmtNum(v)} ${h ? h.name : hid}`;
          })
          .join(" · ")
      : t("retro_pick_hint");
  });
  $("#retro-rows").addEventListener(
    "toggle",
    (e) => {
      const det = e.target;
      if (!det || !det.matches || !det.matches("details.retro-group")) return;
      if (($("#retro-new-habit")?.value || "").trim()) return;
      const gKey = det.dataset.habitGroup ?? "";
      if (det.open) state.closedHabitGroups.delete(gKey);
      else state.closedHabitGroups.add(gKey);
    },
    true
  );
  $("#retro-inline-add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#retro-new-habit").value.trim();
    if (!name) return;
    const existing = state.habits.find((h) => String(h.name || "").trim().toLowerCase() === name.toLowerCase());
    if (existing) {
      if (existing.kind === "measure") {
        const inp = $(`#retro-rows [data-rmeas="${CSS.escape(existing.id)}"]`);
        if (inp) inp.focus();
      } else {
        const step = habitTapStep(existing);
        state.retroAmounts[existing.id] = Math.round(((state.retroAmounts[existing.id] || 0) + step) * 1000) / 1000;
        $("#retro-new-habit").value = "";
        renderRetroRows();
        toast(`+${fmtNum(step)} ${existing.name}`);
      }
      return;
    }
    try {
      const created = await api("/api/habits", {
        method: "POST",
        body: JSON.stringify({ name, kind: "neutral" }),
      });
      state.habits.push(created);
      state.retroAmounts[created.id] = 1;
      $("#retro-new-habit").value = "";
      renderRetroRows();
      toast(t("retro_added_one", { name }));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#btn-submit-retro").addEventListener("click", async () => {
    const items = Object.entries(state.retroAmounts)
      .filter(([, amt]) => amt > 0)
      .map(([habit_id, amount]) => ({ habit_id, amount }));
    if (!items.length) {
      toast(t("retro_need_one"));
      return;
    }
    const hhmm = $("#retro-end-time").value || localTimeHHMM(new Date());
    try {
      await api("/api/events/retro", {
        method: "POST",
        body: JSON.stringify({
          items,
          window_minutes: state.retroWindowMin,
          end_at: `${state.day}T${hhmm}:00`,
          note: $("#retro-note").value.trim(),
        }),
      });
      closeRetroModal();
      toast(t("retro_saved", { n: items.length }));
      if (state.tab === "today") await loadToday();
      if (state.tab === "analysis") await loadAnalysis();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Momentaufnahme (Befinden) modal
  $("#btn-open-mood").addEventListener("click", openMoodModal);
  $("#btn-close-mood").addEventListener("click", closeMoodModal);
  $("#btn-cancel-mood").addEventListener("click", closeMoodModal);
  $("#mood-modal").addEventListener("click", async (e) => {
    if (e.target.id === "mood-modal") {
      closeMoodModal();
      return;
    }
    const mGroupBtn = e.target.closest("[data-mgroup]");
    if (mGroupBtn) {
      const gid = mGroupBtn.dataset.mgroup;
      state.activeMoodGroup = gid;
      if (state.settings) state.settings.active_mood_group = gid;
      syncMoodGroupFormToActive();
      renderMoodModal();
      if (state.lastStateCurves && state.lastStateCurves.length) {
        renderStateCurveSection(state.lastStateCurves);
      }
      api("/api/settings", { method: "PATCH", body: JSON.stringify({ active_mood_group: gid }) })
        .then((upd) => { state.settings = { ...state.settings, ...upd }; })
        .catch(() => {});
      return;
    }
    if (e.target.closest("[data-mgroup-new]")) {
      const det = $("#mood-manage-details");
      if (det) det.open = true;
      resetMoodGroupForm();
      const inp = $("#mg-name");
      if (inp) setTimeout(() => { inp.scrollIntoView({ behavior: "smooth", block: "nearest" }); inp.focus(); }, 30);
      return;
    }
    const mgDimBtn = e.target.closest("[data-mg-dim]");
    if (mgDimBtn) {
      const did = mgDimBtn.dataset.mgDim;
      if (state.mgDraftDims.has(did)) state.mgDraftDims.delete(did);
      else state.mgDraftDims.add(did);
      renderMoodGroupManager();
      return;
    }
    const mgEditBtn = e.target.closest("[data-mg-edit]");
    if (mgEditBtn) {
      const grp = state.moodGroups.find((g) => g.id === mgEditBtn.dataset.mgEdit);
      if (grp) populateMoodGroupForm(grp);
      return;
    }
    const mgDelBtn = e.target.closest("[data-mg-del]");
    if (mgDelBtn) {
      const gid = mgDelBtn.dataset.mgDel;
      const next = state.moodGroups.filter((g) => g.id !== gid);
      const nextAct = state.activeMoodGroup === gid ? (next[0] ? next[0].id : "all") : state.activeMoodGroup;
      await saveMoodGroups(next, nextAct);
      resetMoodGroupForm();
      toast(t("mg_deleted"));
      return;
    }
    const inlineEditBtn = e.target.closest("[data-dim-inline-edit]");
    if (inlineEditBtn) {
      if (state._justDraggedMoodAxis) return;
      const did = inlineEditBtn.dataset.dimInlineEdit;
      const dObj = state.stateDims.find((x) => x.id === did);
      state.editingDimId = did;
      state.editingDimDraft = dObj
        ? { name: dimName(dObj), low_label: dimLow(dObj), high_label: dimHigh(dObj), scale_max: dimScaleMax(dObj) }
        : null;
      const focusTarget = inlineEditBtn.dataset.focus === "low" ? "#dim-edit-low" : "#dim-edit-name";
      renderMoodModal();
      const inp = $(focusTarget);
      if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 15);
      return;
    }
    const scaleStepBtn = e.target.closest("[data-dim-scale-step]");
    if (scaleStepBtn && state.editingDimId) {
      const delta = Number(scaleStepBtn.dataset.dimScaleStep || 0);
      const dObj = state.stateDims.find((x) => x.id === state.editingDimId);
      const curDraft = state.editingDimDraft || {
        name: dObj ? dimName(dObj) : "",
        low_label: dObj ? dimLow(dObj) : "",
        high_label: dObj ? dimHigh(dObj) : "",
        scale_max: dimScaleMax(dObj),
      };
      curDraft.name = $("#dim-edit-name") ? $("#dim-edit-name").value : curDraft.name;
      curDraft.low_label = $("#dim-edit-low") ? $("#dim-edit-low").value : curDraft.low_label;
      curDraft.high_label = $("#dim-edit-high") ? $("#dim-edit-high").value : curDraft.high_label;
      curDraft.scale_max = Math.max(2, Math.min(7, (curDraft.scale_max || 5) + delta));
      state.editingDimDraft = curDraft;
      renderMoodModal();
      return;
    }
    if (e.target.closest("#ma-scale-dec") || e.target.closest("#ma-scale-inc")) {
      const delta = e.target.closest("#ma-scale-inc") ? 1 : -1;
      const hid = $("#ma-scale-max");
      const lbl = $("#ma-scale-lbl");
      const hiInp = $("#ma-high");
      const decBtn = $("#ma-scale-dec");
      const incBtn = $("#ma-scale-inc");
      const next = Math.max(2, Math.min(7, Number((hid && hid.value) || 5) + delta));
      if (hid) hid.value = String(next);
      if (lbl) lbl.textContent = `1–${next}`;
      if (hiInp) hiInp.placeholder = t("ma_high_ph_n", { max: next });
      if (decBtn) decBtn.disabled = next <= 2;
      if (incBtn) incBtn.disabled = next >= 7;
      return;
    }
    if (e.target.closest("[data-dim-edit-cancel]")) {
      state.editingDimId = null;
      state.editingDimDraft = null;
      renderMoodModal();
      return;
    }
    const mBtn = e.target.closest("[data-mdim]");
    if (mBtn) {
      const dimId = mBtn.dataset.mdim;
      const val = Number(mBtn.dataset.mval);
      if (state.moodRatings[dimId] === val) delete state.moodRatings[dimId];
      else state.moodRatings[dimId] = val;
      renderMoodModal();
      return;
    }
    const cBtn = e.target.closest("[data-mcause]");
    if (cBtn) {
      const hid = cBtn.dataset.mcause;
      if (state.moodCauses.has(hid)) state.moodCauses.delete(hid);
      else state.moodCauses.add(hid);
      renderMoodModal();
      return;
    }
    const hideDim = e.target.closest("[data-hide-dim]");
    if (hideDim) {
      await api(`/api/state/dimensions/${encodeURIComponent(hideDim.dataset.hideDim)}`, {
        method: "PATCH",
        body: JSON.stringify({ archived: true }),
      });
      await openMoodModal();
      return;
    }
    const restoreDim = e.target.closest("[data-restore-dim]");
    if (restoreDim) {
      await api(`/api/state/dimensions/${encodeURIComponent(restoreDim.dataset.restoreDim)}`, {
        method: "PATCH",
        body: JSON.stringify({ archived: false }),
      });
      await openMoodModal();
    }
  });
  // Tap directly on any axis color dot to update color immediately
  const moodAxesList = $("#mood-axes-list");
  // Zero-icon whole-card drag reordering for Befinden axes (Mouse: drag card; Touch: hold ~210ms)
  let moodDragRow = null;
  let moodPendingRow = null;
  let moodDragStartOrder = [];
  let moodDragPointerId = null;
  let moodDragStartX = 0;
  let moodDragStartY = 0;
  let moodLastClientY = 0;
  let moodHoldTimer = null;
  let moodAutoScrollRaf = null;

  const stopMoodAutoScroll = () => {
    if (moodAutoScrollRaf != null) {
      cancelAnimationFrame(moodAutoScrollRaf);
      moodAutoScrollRaf = null;
    }
  };

  const clearMoodPendingDrag = () => {
    if (moodHoldTimer) {
      clearTimeout(moodHoldTimer);
      moodHoldTimer = null;
    }
    moodPendingRow = null;
  };

  const updateMoodDragAt = (clientY) => {
    if (!moodDragRow) return;
    const rows = Array.from(moodAxesList.querySelectorAll(".mood-axis[data-dim-id]"));
    for (const r of rows) {
      if (r === moodDragRow) continue;
      const rect = r.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (clientY < mid && r.compareDocumentPosition(moodDragRow) & Node.DOCUMENT_POSITION_FOLLOWING) {
        moodAxesList.insertBefore(moodDragRow, r);
        break;
      } else if (clientY > mid && moodDragRow.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) {
        moodAxesList.insertBefore(moodDragRow, r.nextSibling);
        break;
      }
    }
  };

  const stepMoodAutoScroll = () => {
    if (!moodDragRow) {
      moodAutoScrollRaf = null;
      return;
    }
    const scroller = moodAxesList.closest(".modal-card");
    if (scroller && scroller.scrollHeight > scroller.clientHeight + 2) {
      const sRect = scroller.getBoundingClientRect();
      const edgeZone = Math.min(72, Math.max(48, sRect.height * 0.16));
      let dy = 0;
      if (moodLastClientY < sRect.top + edgeZone && scroller.scrollTop > 0) {
        const t = Math.min(1, Math.max(0, (sRect.top + edgeZone - moodLastClientY) / edgeZone));
        dy = -(3 + 12 * t * t);
      } else if (moodLastClientY > sRect.bottom - edgeZone && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1) {
        const t = Math.min(1, Math.max(0, (moodLastClientY - (sRect.bottom - edgeZone)) / edgeZone));
        dy = 3 + 12 * t * t;
      }
      if (dy !== 0) {
        const prev = scroller.scrollTop;
        scroller.scrollTop += dy;
        if (scroller.scrollTop !== prev) updateMoodDragAt(moodLastClientY);
      }
    }
    moodAutoScrollRaf = requestAnimationFrame(stepMoodAutoScroll);
  };

  const activateMoodAxisDrag = (row, pointerId) => {
    clearMoodPendingDrag();
    moodDragRow = row;
    moodDragStartOrder = Array.from(moodAxesList.querySelectorAll(".mood-axis[data-dim-id]")).map((el) => el.dataset.dimId);
    row.classList.add("is-dragging");
    try { row.setPointerCapture(pointerId); } catch {}
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch {}
    }
    stopMoodAutoScroll();
    moodAutoScrollRaf = requestAnimationFrame(stepMoodAutoScroll);
  };

  const finishMoodAxisDrag = async () => {
    clearMoodPendingDrag();
    stopMoodAutoScroll();
    if (!moodDragRow) return;
    moodDragRow.classList.remove("is-dragging");
    if (moodDragPointerId != null) {
      try { moodDragRow.releasePointerCapture(moodDragPointerId); } catch {}
    }
    moodDragRow = null;
    moodDragPointerId = null;
    state._justDraggedMoodAxis = true;
    setTimeout(() => { state._justDraggedMoodAxis = false; }, 160);

    const newVisOrder = Array.from(moodAxesList.querySelectorAll(".mood-axis[data-dim-id]")).map((el) => el.dataset.dimId);
    const changed = newVisOrder.length === moodDragStartOrder.length && newVisOrder.some((id, i) => id !== moodDragStartOrder[i]);
    if (!changed) return;

    try {
      // Slot the reordered visible axes back into their positions in the global sort_order
      const visSet = new Set(newVisOrder);
      let k = 0;
      const nextGlobalIds = state.stateDims.map((d) => (visSet.has(d.id) ? newVisOrder[k++] : d.id));
      for (const id of newVisOrder) {
        if (!nextGlobalIds.includes(id)) nextGlobalIds.push(id);
      }
      const rankOf = Object.fromEntries(nextGlobalIds.map((id, idx) => [id, idx]));

      // Update local stateDims immediately so re-renders inside saveMoodGroups use the new order
      const dimById = Object.fromEntries(state.stateDims.map((d) => [d.id, d]));
      state.stateDims = nextGlobalIds.map((id, idx) => ({ ...dimById[id], sort_order: idx })).filter((x) => x && x.id);

      // Keep ALL mood groups cleanly aligned with the new axis order (whether dragged in Alle or in a specific group!)
      const activeGrp = state.activeMoodGroup !== "all" ? state.moodGroups.find((g) => g.id === state.activeMoodGroup) : null;
      const nextGroups = state.moodGroups.map((g) => {
        if (activeGrp && g.id === activeGrp.id) {
          const hiddenInGrp = (g.dim_ids || []).filter((id) => !visSet.has(id));
          return { ...g, dim_ids: [...newVisOrder, ...hiddenInGrp] };
        }
        const sortedIds = [...(g.dim_ids || [])].sort((a, b) => (rankOf[a] ?? 9999) - (rankOf[b] ?? 9999));
        return { ...g, dim_ids: sortedIds };
      });

      const tasks = [
        api("/api/state/dimensions/reorder", {
          method: "POST",
          body: JSON.stringify({ dim_ids: nextGlobalIds }),
        }),
      ];
      if (nextGroups.length) {
        tasks.push(saveMoodGroups(nextGroups, state.activeMoodGroup));
      }
      await Promise.all(tasks);

      toast(t("reordered_toast"));
      if (state.tab === "analysis") await loadAnalysis();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
      await openMoodModal();
    }
  };

  moodAxesList.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".mood-axis:not(.is-editing)")) e.preventDefault();
  });
  moodAxesList.addEventListener("touchmove", (e) => {
    if (moodDragRow) {
      e.preventDefault();
      if (e.touches && e.touches[0]) moodLastClientY = e.touches[0].clientY;
    }
  }, { passive: false });
  moodAxesList.addEventListener("pointerdown", (e) => {
    if (state.editingDimId) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.target.closest("button, input, label, a, select, form")) return;
    const row = e.target.closest(".mood-axis[data-dim-id]");
    if (!row || row.classList.contains("is-editing")) return;
    moodPendingRow = row;
    moodDragPointerId = e.pointerId;
    moodDragStartX = e.clientX;
    moodDragStartY = e.clientY;
    moodLastClientY = e.clientY;
    if (e.pointerType === "touch") {
      moodHoldTimer = setTimeout(() => {
        if (moodPendingRow === row) activateMoodAxisDrag(row, e.pointerId);
      }, 210);
    }
  });
  moodAxesList.addEventListener("pointermove", (e) => {
    if (moodPendingRow && !moodDragRow) {
      const dx = Math.abs(e.clientX - moodDragStartX);
      const dy = Math.abs(e.clientY - moodDragStartY);
      if (e.pointerType === "touch") {
        if (dx > 8 || dy > 8) clearMoodPendingDrag();
        return;
      }
      if (dy >= 5) {
        e.preventDefault();
        moodLastClientY = e.clientY;
        activateMoodAxisDrag(moodPendingRow, e.pointerId);
      } else {
        return;
      }
    }
    if (!moodDragRow) return;
    e.preventDefault();
    moodLastClientY = e.clientY;
    updateMoodDragAt(e.clientY);
  });
  moodAxesList.addEventListener("pointerup", finishMoodAxisDrag);
  moodAxesList.addEventListener("pointercancel", finishMoodAxisDrag);

  moodAxesList.addEventListener("change", async (e) => {
    const inp = e.target.closest("[data-dim-color]");
    if (!inp) return;
    const dimId = inp.dataset.dimColor;
    const color = inp.value;
    try {
      const updated = await api(`/api/state/dimensions/${encodeURIComponent(dimId)}`, {
        method: "PATCH",
        body: JSON.stringify({ color }),
      });
      const local = state.stateDims.find((d) => d.id === dimId);
      if (local) local.color = updated.color || color;
      renderMoodModal();
      toast(t("axis_color_saved", { name: dimName(local || { id: dimId, name: dimId }) }));
      if (state.tab === "today") await refreshAfterLogMutation();
      if (state.tab === "analysis") await loadAnalysis();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  // Save inline axis rename, 1..N scale & anchor labels on Enter or Save click
  $("#mood-axes-list").addEventListener("submit", async (e) => {
    const form = e.target.closest("[data-dim-edit-form]");
    if (!form) return;
    e.preventDefault();
    const dimId = form.dataset.dimEditForm;
    const name = ($("#dim-edit-name").value || "").trim();
    const low_label = ($("#dim-edit-low").value || "").trim();
    const high_label = ($("#dim-edit-high").value || "").trim();
    const local = state.stateDims.find((d) => d.id === dimId);
    const oldScale = dimScaleMax(local);
    const scale_max = state.editingDimDraft ? state.editingDimDraft.scale_max : oldScale;
    if (!name) return;
    try {
      const updated = await api(`/api/state/dimensions/${encodeURIComponent(dimId)}`, {
        method: "PATCH",
        body: JSON.stringify({ name, low_label, high_label, scale_max }),
      });
      if (local) {
        local.name = updated.name;
        local.low_label = updated.low_label;
        local.high_label = updated.high_label;
        local.scale_max = dimScaleMax(updated);
      }
      if (state.moodRatings[dimId] != null && scale_max !== oldScale) {
        const norm = Math.max(0, Math.min(1, (Number(state.moodRatings[dimId]) - 1) / Math.max(1, oldScale - 1)));
        state.moodRatings[dimId] = Math.max(1, Math.min(scale_max, Math.round(1 + norm * (scale_max - 1))));
      }
      state.editingDimId = null;
      state.editingDimDraft = null;
      renderMoodModal();
      if (updated.rescaled_snapshots) {
        toast(t("axis_updated_rescaled", { name: updated.name, max: dimScaleMax(updated), n: updated.rescaled_snapshots }));
      } else {
        toast(t("axis_updated", { name: updated.name }));
      }
      if (state.tab === "today") await refreshAfterLogMutation();
      if (state.tab === "analysis") await loadAnalysis();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#btn-cancel-mg").addEventListener("click", resetMoodGroupForm);
  $("#mood-group-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#mg-name").value.trim();
    const orderIdx = Object.fromEntries(state.stateDims.map((d, idx) => [d.id, idx]));
    const dimIds = Array.from(state.mgDraftDims).sort((a, b) => (orderIdx[a] ?? 9999) - (orderIdx[b] ?? 9999));
    if (!name || !dimIds.length) {
      toast(t("mg_need_dims"));
      return;
    }
    const editId = $("#mg-edit-id").value;
    let next;
    let targetId;
    if (editId && state.moodGroups.some((g) => g.id === editId)) {
      targetId = editId;
      next = state.moodGroups.map((g) => (g.id === editId ? { ...g, name, dim_ids: dimIds } : g));
    } else {
      const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `grp-${Date.now()}`;
      targetId = baseSlug;
      let idx = 2;
      while (state.moodGroups.some((g) => g.id === targetId)) targetId = `${baseSlug}-${idx++}`;
      next = [...state.moodGroups, { id: targetId, name, dim_ids: dimIds }];
    }
    try {
      await saveMoodGroups(next, targetId);
      syncMoodGroupFormToActive();
      toast(t("mg_saved", { name }));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#mood-add-axis-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#ma-name").value.trim();
    if (!name) return;
    try {
      const scale_max = Math.max(2, Math.min(7, Number(($("#ma-scale-max") && $("#ma-scale-max").value) || 5)));
      const created = await api("/api/state/dimensions", {
        method: "POST",
        body: JSON.stringify({
          name,
          low_label: $("#ma-low").value.trim(),
          high_label: $("#ma-high").value.trim(),
          color: ($("#ma-color") && $("#ma-color").value) || "",
          scale_max,
        }),
      });
      // Automatically include the newly created axis in the currently active group so it shows up immediately
      if (created && created.id && state.activeMoodGroup && state.activeMoodGroup !== "all") {
        const curGrp = state.moodGroups.find((g) => g.id === state.activeMoodGroup);
        if (curGrp && !curGrp.dim_ids.includes(created.id)) {
          const next = state.moodGroups.map((g) =>
            g.id === curGrp.id ? { ...g, dim_ids: [...g.dim_ids, created.id] } : g
          );
          await saveMoodGroups(next, state.activeMoodGroup).catch(() => {});
        }
      }
      $("#ma-name").value = "";
      $("#ma-low").value = "";
      $("#ma-high").value = "";
      if ($("#ma-scale-max")) $("#ma-scale-max").value = "5";
      if ($("#ma-scale-lbl")) $("#ma-scale-lbl").textContent = "1–5";
      if ($("#ma-high")) $("#ma-high").placeholder = t("ma_high_ph");
      if ($("#ma-scale-dec")) $("#ma-scale-dec").disabled = false;
      if ($("#ma-scale-inc")) $("#ma-scale-inc").disabled = false;
      toast(t("axis_added", { name }));
      await openMoodModal();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#btn-submit-mood").addEventListener("click", async () => {
    const ratings = { ...state.moodRatings };
    const causes = Array.from(state.moodCauses);
    const note = $("#mood-note").value.trim();
    if (!Object.keys(ratings).length && !causes.length && !note) {
      toast(t("snap_need_one"));
      return;
    }
    const dayIso = ($("#mood-date") && $("#mood-date").value) || state.day;
    const hhmm = $("#mood-time").value || localTimeHHMM(new Date());
    const occurred_at = `${dayIso}T${hhmm}:00`;
    if (state.editingSnapId) {
      try {
        await api(`/api/snapshots/${state.editingSnapId}`, {
          method: "PATCH",
          body: JSON.stringify({ ratings, causes, note, occurred_at }),
        });
        closeMoodModal();
        toast(t("snap_updated"));
        await refreshAfterLogMutation();
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
      return;
    }
    const client_uuid = makeUuid();
    const payload = { ratings, causes, note, occurred_at, client_uuid };
    try {
      await api("/api/snapshots", { method: "POST", body: JSON.stringify(payload) });
      closeMoodModal();
      toast(t("snap_saved"));
      await refreshAfterLogMutation();
    } catch {
      const q = loadOfflineSnapshots();
      q.push(payload);
      saveOfflineSnapshots(q);
      closeMoodModal();
      toast(t("offline_snap"));
    }
  });

  // Setup: swatches, weekday pills, form, edit, reorder, delete
  $("#hf-rem-days").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wd]");
    if (btn) btn.classList.toggle("active");
  });
  $("#hf-colors").addEventListener("click", (e) => {
    const sw = e.target.closest(".swatch");
    if (sw) {
      $("#hf-color").value = sw.dataset.color;
      syncActiveColorSwatch();
    }
  });
  $("#hf-color").addEventListener("input", syncActiveColorSwatch);
  $("#hf-color").addEventListener("change", (e) => rememberHabitColor(e.target.value));
  $("#hf-name").addEventListener("input", () => renderHabitNameMatches());
  $("#hf-name").addEventListener("focus", () => renderHabitNameMatches());
  $("#hf-name").addEventListener("blur", () => {
    setTimeout(() => clearHabitNameMatches(), 120);
  });
  $("#hf-name").addEventListener("keydown", async (e) => {
    const items = $$("#hf-name-matches .name-match-item");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!items.length) {
        renderHabitNameMatches({ forceAll: true, autoSelectFirst: true });
      } else {
        hfMatchActiveIdx = (hfMatchActiveIdx + 1) % items.length;
        syncHabitNameMatchActiveUI();
      }
      return;
    }
    if (e.key === "ArrowUp" && items.length) {
      e.preventDefault();
      hfMatchActiveIdx = hfMatchActiveIdx <= 0 ? items.length - 1 : hfMatchActiveIdx - 1;
      syncHabitNameMatchActiveUI();
      return;
    }
    if (e.key === "Escape" && items.length) {
      e.preventDefault();
      clearHabitNameMatches();
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && items.length) {
      const pick =
        hfMatchActiveIdx >= 0 && items[hfMatchActiveIdx]
          ? items[hfMatchActiveIdx]
          : e.key === "Enter"
          ? items.find((el) => el.classList.contains("is-exact"))
          : items[0];
      if (pick) {
        e.preventDefault();
        await selectHabitNameMatch(pick.dataset.matchHabit, pick.dataset.matchArchived === "1");
      }
    }
  });
  $("#hf-name-matches").addEventListener("mousedown", async (e) => {
    const item = e.target.closest("[data-match-habit]");
    if (!item) return;
    e.preventDefault();
    await selectHabitNameMatch(item.dataset.matchHabit, item.dataset.matchArchived === "1");
  });
  $("#hf-kind").addEventListener("change", () => {
    const kind = $("#hf-kind").value;
    const unitInp = $("#hf-unit");
    if (unitInp) {
      if (kind === "measure" && unitInp.value.trim() === "x") unitInp.value = "";
      else if (kind !== "measure" && unitInp.value.trim() === "") unitInp.value = "x";
    }
    syncHabitFormTargetsVisibility();
  });
  $("#hf-group").addEventListener("input", renderHabitGroupChips);
  $("#hf-group-chips").addEventListener("click", (e) => {
    const ch = e.target.closest("[data-hf-group-pick]");
    if (!ch) return;
    const val = ch.dataset.hfGroupPick;
    $("#hf-group").value = $("#hf-group").value.trim().toLowerCase() === val.toLowerCase() ? "" : val;
    renderHabitGroupChips();
  });
  $("#btn-cancel-edit").addEventListener("click", resetHabitForm);
  const setupList = $("#setup-habit-list");
  setupList.addEventListener("click", async (e) => {
    const disBtn = e.target.closest("[data-dissolve-group]");
    if (disBtn) {
      e.preventDefault();
      e.stopPropagation();
      const grpName = disBtn.dataset.dissolveGroup;
      if (!grpName) return;
      const groupUpdates = {};
      for (const h of state.habits) {
        if (String(h.group_name || "").trim() === grpName) groupUpdates[h.id] = "";
      }
      if (!Object.keys(groupUpdates).length) return;
      try {
        await api("/api/habits/reorder", {
          method: "POST",
          body: JSON.stringify({
            habit_ids: state.habits.map((h) => h.id),
            group_updates: groupUpdates,
          }),
        });
        state.habits = state.habits.map((h) => (Object.prototype.hasOwnProperty.call(groupUpdates, h.id) ? { ...h, group_name: "" } : h));
        state.closedHabitGroups.delete(grpName);
        renderSetupHabitList();
        renderHabitGroupChips();
        toast(t("group_dissolved", { name: grpName }));
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
      return;
    }
    if (state._justDraggedHabitGroup && e.target.closest(".habit-group-head")) {
      e.preventDefault();
      return;
    }
    const btn = e.target.closest("[data-setup-edit]");
    if (btn) populateHabitForm(btn.dataset.setupEdit);
  });
  setupList.addEventListener(
    "toggle",
    (e) => {
      const det = e.target;
      if (!det || !det.matches || !det.matches("details.habit-group")) return;
      const gKey = det.dataset.habitGroup ?? "";
      if (det.open) state.closedHabitGroups.delete(gKey);
      else state.closedHabitGroups.add(gKey);
    },
    true
  );

  // Clean zero-icon drag-and-drop for BOTH individual habits (within & across groups!) AND whole group blocks!
  let dragEl = null;
  let dragMode = null; // "row" | "group"
  let pendingEl = null;
  let pendingMode = null;
  let dragStartSnapshot = [];
  let dragPointerId = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragLastClientY = 0;
  let holdTimer = null;
  let dragAutoScrollRaf = null;

  const stopHabitAutoScroll = () => {
    if (dragAutoScrollRaf != null) {
      cancelAnimationFrame(dragAutoScrollRaf);
      dragAutoScrollRaf = null;
    }
  };

  const clearPendingDrag = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    pendingEl = null;
    pendingMode = null;
  };

  const readSetupOrderSnapshot = () =>
    Array.from(setupList.querySelectorAll(".setup-drag-row")).map((el) => {
      const grpBox = el.closest("[data-group-container]");
      return {
        id: el.dataset.habitId,
        group: grpBox ? grpBox.dataset.groupContainer || "" : el.dataset.origGroup || "",
      };
    });

  const updateHabitDragAt = (clientY) => {
    if (!dragEl) return;
    if (dragMode === "group") {
      const grps = Array.from(setupList.querySelectorAll(":scope > details.habit-group"));
      for (const g of grps) {
        if (g === dragEl) continue;
        const rect = g.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (clientY < mid && g.compareDocumentPosition(dragEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
          setupList.insertBefore(dragEl, g);
          break;
        } else if (clientY > mid && dragEl.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING) {
          setupList.insertBefore(dragEl, g.nextSibling);
          break;
        }
      }
      return;
    }

    // Row drag: supports both flat list AND dragging cleanly across collapsible habit groups!
    const groups = Array.from(setupList.querySelectorAll(":scope > details.habit-group"));
    if (groups.length) {
      let targetContainer = null;
      for (const g of groups) {
        const rect = g.getBoundingClientRect();
        if (clientY >= rect.top - 6 && clientY <= rect.bottom + 6) {
          if (!g.open) g.open = true;
          targetContainer = g.querySelector(".habit-group-items");
          break;
        }
      }
      if (!targetContainer) {
        const firstRect = groups[0].getBoundingClientRect();
        const chosen = clientY < firstRect.top ? groups[0] : groups[groups.length - 1];
        if (!chosen.open) chosen.open = true;
        targetContainer = chosen.querySelector(".habit-group-items");
      }
      if (targetContainer) {
        const sibs = Array.from(targetContainer.querySelectorAll(":scope > .setup-drag-row")).filter((r) => r !== dragEl);
        let placed = false;
        for (const r of sibs) {
          const rect = r.getBoundingClientRect();
          if (clientY < rect.top + rect.height / 2) {
            targetContainer.insertBefore(dragEl, r);
            placed = true;
            break;
          }
        }
        if (!placed) targetContainer.appendChild(dragEl);
      }
      return;
    }

    const rows = Array.from(setupList.querySelectorAll(".setup-drag-row"));
    for (const r of rows) {
      if (r === dragEl) continue;
      const rect = r.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (clientY < mid && r.compareDocumentPosition(dragEl) & Node.DOCUMENT_POSITION_FOLLOWING) {
        setupList.insertBefore(dragEl, r);
        break;
      } else if (clientY > mid && dragEl.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) {
        setupList.insertBefore(dragEl, r.nextSibling);
        break;
      }
    }
  };

  const stepHabitAutoScroll = () => {
    if (!dragEl) {
      dragAutoScrollRaf = null;
      return;
    }
    const topbarEl = document.querySelector(".topbar");
    const topEdge = topbarEl ? Math.max(0, topbarEl.getBoundingClientRect().bottom) : 0;
    const mnavEl = document.querySelector(".mobile-nav");
    const mnavRect = mnavEl ? mnavEl.getBoundingClientRect() : null;
    const bottomEdge = mnavRect && mnavRect.height > 0 ? mnavRect.top : window.innerHeight;
    const edgeZone = Math.min(92, Math.max(64, (bottomEdge - topEdge) * 0.16));
    const listRect = setupList.getBoundingClientRect();

    let dy = 0;
    if (dragLastClientY < topEdge + edgeZone) {
      if (window.scrollY > 0 && listRect.top < topEdge + 16) {
        const t = Math.min(1, Math.max(0, (topEdge + edgeZone - dragLastClientY) / edgeZone));
        dy = -(3 + 15 * t * t);
      }
    } else if (dragLastClientY > bottomEdge - edgeZone) {
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      if (window.scrollY < maxScroll - 1 && listRect.bottom > bottomEdge - 16) {
        const t = Math.min(1, Math.max(0, (dragLastClientY - (bottomEdge - edgeZone)) / edgeZone));
        dy = 3 + 15 * t * t;
      }
    }

    if (dy !== 0) {
      const prevY = window.scrollY;
      window.scrollBy(0, dy);
      if (window.scrollY !== prevY) {
        updateHabitDragAt(dragLastClientY);
      }
    }
    dragAutoScrollRaf = requestAnimationFrame(stepHabitAutoScroll);
  };

  const activateHabitDrag = (el, mode, pointerId) => {
    clearPendingDrag();
    dragEl = el;
    dragMode = mode;
    dragStartSnapshot = readSetupOrderSnapshot();
    el.classList.add("is-dragging");
    try { el.setPointerCapture(pointerId); } catch {}
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch {}
    }
    stopHabitAutoScroll();
    dragAutoScrollRaf = requestAnimationFrame(stepHabitAutoScroll);
  };

  const finishHabitDrag = async () => {
    clearPendingDrag();
    stopHabitAutoScroll();
    if (!dragEl) return;
    const wasGroup = dragMode === "group";
    dragEl.classList.remove("is-dragging");
    if (dragPointerId != null) {
      try { dragEl.releasePointerCapture(dragPointerId); } catch {}
    }
    dragEl = null;
    dragMode = null;
    dragPointerId = null;
    if (wasGroup) {
      state._justDraggedHabitGroup = true;
      setTimeout(() => { state._justDraggedHabitGroup = false; }, 160);
    }

    const nowSnap = readSetupOrderSnapshot();
    const orderChanged =
      nowSnap.length === dragStartSnapshot.length &&
      nowSnap.some((x, i) => x.id !== dragStartSnapshot[i].id || x.group !== dragStartSnapshot[i].group);
    if (!orderChanged) return;

    const newOrder = nowSnap.map((x) => x.id);
    const byIdMap = Object.fromEntries(state.habits.map((h) => [h.id, h]));
    const groupUpdates = {};
    for (const item of nowSnap) {
      const prevG = (byIdMap[item.id] && byIdMap[item.id].group_name) || "";
      if (item.group !== prevG) groupUpdates[item.id] = item.group;
    }

    try {
      await api("/api/habits/reorder", {
        method: "POST",
        body: JSON.stringify({
          habit_ids: newOrder,
          group_updates: Object.keys(groupUpdates).length ? groupUpdates : undefined,
        }),
      });
      state.habits = newOrder
        .map((id, i) => {
          const base = byIdMap[id];
          if (!base) return null;
          const nextG = Object.prototype.hasOwnProperty.call(groupUpdates, id) ? groupUpdates[id] : base.group_name || "";
          return { ...base, sort_order: i, group_name: nextG };
        })
        .filter(Boolean);
      renderSetupHabitList();
      renderHabitGroupChips();
      renderRollupList();
      toast(t("reordered_toast"));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
      await loadSetup();
    }
  };

  setupList.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".setup-drag-row, .habit-group-head")) e.preventDefault();
  });
  setupList.addEventListener("touchmove", (e) => {
    if (dragEl) {
      e.preventDefault();
      if (e.touches && e.touches[0]) dragLastClientY = e.touches[0].clientY;
    }
  }, { passive: false });
  setupList.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.target.closest("button, a, input, select")) return;
    const grpHead = e.target.closest(".habit-group-head");
    const row = !grpHead ? e.target.closest(".setup-drag-row") : null;
    const targetEl = grpHead ? grpHead.closest("details.habit-group") : row;
    const mode = grpHead ? "group" : row ? "row" : null;
    if (!targetEl || !mode) return;
    pendingEl = targetEl;
    pendingMode = mode;
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragLastClientY = e.clientY;
    if (e.pointerType === "touch") {
      holdTimer = setTimeout(() => {
        if (pendingEl === targetEl) activateHabitDrag(targetEl, mode, e.pointerId);
      }, 210);
    }
  });
  setupList.addEventListener("pointermove", (e) => {
    if (pendingEl && !dragEl) {
      const dx = Math.abs(e.clientX - dragStartX);
      const dy = Math.abs(e.clientY - dragStartY);
      if (e.pointerType === "touch") {
        if (dx > 8 || dy > 8) clearPendingDrag();
        return;
      }
      if (dy >= 5) {
        e.preventDefault();
        dragLastClientY = e.clientY;
        activateHabitDrag(pendingEl, pendingMode, e.pointerId);
      } else {
        return;
      }
    }
    if (!dragEl) return;
    e.preventDefault();
    dragLastClientY = e.clientY;
    updateHabitDragAt(e.clientY);
  });
  setupList.addEventListener("pointerup", finishHabitDrag);
  setupList.addEventListener("pointercancel", finishHabitDrag);
  window.addEventListener("blur", () => {
    finishHabitDrag();
    finishMoodAxisDrag();
  });
  $("#archive-habit-list").addEventListener("click", async (e) => {
    const unarch = e.target.closest("[data-unarchive-id]");
    if (!unarch) return;
    await api(`/api/habits/${encodeURIComponent(unarch.dataset.unarchiveId)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: false }),
    });
    toast(t("habit_restored"));
    await loadSetup();
  });

  // Device sync, JSON Backup/Restore, CSV standalone & Legal modal
  $("#btn-export-csv").addEventListener("click", (e) => {
    if (!isStandaloneBrowserMode()) return;
    e.preventDefault();
    const csv = window.DailyLocalEngine.exportCsv();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `daily_features_${localDateISO(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $("#btn-export-json").addEventListener("click", async () => {
    try {
      let rawJson = "";
      if (isStandaloneBrowserMode()) {
        rawJson = window.DailyLocalEngine.exportJson();
      } else {
        const snap = await api("/api/sync", { method: "POST", body: JSON.stringify({ device_id: getDeviceId(), mutations: {} }) });
        rawJson = JSON.stringify(snap, null, 2);
      }
      const blob = new Blob([rawJson], { type: "application/json;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `daily_backup_${localDateISO(new Date())}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast(t("backup_saved"));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  $("#inp-import-json").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (isStandaloneBrowserMode()) {
        window.DailyLocalEngine.importJson(text);
        toast(t("backup_restored"));
      } else {
        const parsed = JSON.parse(text);
        await api("/api/sync", {
          method: "POST",
          body: JSON.stringify({
            device_id: getDeviceId(),
            mutations: {
              habits: parsed.habits || [],
              edges: parsed.edges || [],
              events: (parsed.events || []).filter((ev) => !ev.deleted_at),
              snapshots: (parsed.snapshots || []).filter((s) => !s.deleted_at),
            },
          }),
        });
        toast(t("backup_merged"));
      }
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    } finally {
      e.target.value = "";
    }
  });

  $("#btn-open-legal").addEventListener("click", () => $("#legal-modal").classList.remove("hidden"));
  $("#btn-close-legal").addEventListener("click", () => $("#legal-modal").classList.add("hidden"));
  $("#legal-modal").addEventListener("click", (e) => {
    if (e.target.id === "legal-modal") $("#legal-modal").classList.add("hidden");
  });

  // Avoid self-routing when user manually changes source dropdown
  $("#rf-source").addEventListener("change", () => {
    if ($("#rf-source").value === $("#rf-target").value) {
      $("#rf-target").value = pickDefaultRouteTarget($("#rf-source").value);
    }
  });
  $("#hyp-source").addEventListener("change", () => {
    if ($("#hyp-source").value === $("#hyp-target").value) {
      $("#hyp-target").value = pickDefaultRouteTarget($("#hyp-source").value);
    }
  });

  // AES-256-GCM E2EE Vault Sync controls (works in BOTH standalone PWA & local Python/TabPFN server!)
  $("#e2ee-provider").addEventListener("change", (e) => syncE2EEFieldsUI(e.target.value));

  $("#btn-e2ee-create-gist").addEventListener("click", async () => {
    const tok = $("#e2ee-token").value.trim();
    if (!tok) {
      toast(t("sync_need_token"));
      return;
    }
    if (state.e2eeActive && !confirm(t("sync_confirm_new_gist"))) {
      return;
    }
    try {
      if (isStandaloneBrowserMode()) {
        const res = await window.DailyE2EE.createGistVaultFromBrowser(tok);
        renderE2EEPanel(res);
      } else {
        const res = await api("/api/e2ee/gist/create", {
          method: "POST",
          body: JSON.stringify({ auth_token: tok, key_b64u: null }),
        });
        renderE2EEPanel(res);
      }
      toast(t("sync_started"));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  const saveE2EEConfigAndSync = async () => {
    const provider = $("#e2ee-provider").value;
    const key_b64u =
      $("#e2ee-key").value.trim() || (window.DailyE2EE ? window.DailyE2EE.generateKeyB64u() : "");
    const payload = {
      enabled: true,
      provider,
      gist_id: $("#e2ee-gist-id").value.trim(),
      endpoint_url: $("#e2ee-url").value.trim(),
      auth_token: provider === "gist" ? $("#e2ee-token").value.trim() : $("#e2ee-url-token").value.trim(),
      key_b64u,
    };
    try {
      if (isStandaloneBrowserMode()) {
        const saved = window.DailyE2EE.saveCfg(payload);
        await window.DailyE2EE.syncBrowserVault();
        renderE2EEPanel(window.DailyE2EE.loadCfg());
      } else {
        const saved = await api("/api/e2ee/config", { method: "PATCH", body: JSON.stringify(payload) });
        await api("/api/e2ee/sync", { method: "POST" });
        const fresh = await api("/api/e2ee/config");
        renderE2EEPanel(fresh || saved);
      }
      toast(t("sync_ready"));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  };
  $("#btn-e2ee-save").addEventListener("click", saveE2EEConfigAndSync);
  $("#btn-e2ee-save-adv").addEventListener("click", saveE2EEConfigAndSync);
  $("#btn-e2ee-join").addEventListener("click", async () => {
    const raw = ($("#e2ee-join-link").value || "").trim();
    const parsed = window.DailyE2EE ? window.DailyE2EE.parsePairingString(raw) : null;
    if (!parsed) {
      toast(t("sync_join_invalid"));
      return;
    }
    try {
      if (window.location && (window.location.hostname.endsWith("aethelburg.network") || window.location.hostname.endsWith("github.io"))) {
        localStorage.removeItem("daily_server_url");
      }
      if (isStandaloneBrowserMode()) {
        window.DailyE2EE.saveCfg(parsed);
        await window.DailyE2EE.syncBrowserVault();
      } else {
        await api("/api/e2ee/config", { method: "PATCH", body: JSON.stringify(parsed) });
        await api("/api/e2ee/sync", { method: "POST" });
      }
      $("#e2ee-join-link").value = "";
      toast(t("paired_ok"));
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }), { durationMs: 7000 });
    }
  });

  async function runE2EESyncInteractive() {
    try {
      if (isStandaloneBrowserMode()) {
        const r = await window.DailyE2EE.syncBrowserVault();
        if (r.skipped) {
          toast(t("sync_not_setup"));
          return false;
        }
        if (r.offline) {
          toast(t("sync_offline"));
          return false;
        }
        toast(t("synced_ok"));
        return true;
      }
      const r = await api("/api/e2ee/sync", { method: "POST" });
      const tot = Object.values(r.merged || {}).reduce((a, b) => a + b, 0);
      toast(t("synced_merged", { n: tot }));
      return true;
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
      return false;
    }
  }

  $("#btn-e2ee-sync").addEventListener("click", async () => {
    if (await runE2EESyncInteractive()) {
      if (state.tab === "today") await loadToday();
      if (state.tab === "setup") await loadSetup();
    }
  });
  $("#btn-e2ee-rotate").addEventListener("click", async () => {
    if (!confirm(t("confirm_rotate_key"))) return;
    try {
      if (isStandaloneBrowserMode()) {
        // Pull latest with old key first, then switch key & push fresh ciphertext (skipPull=true)
        try { await window.DailyE2EE.syncBrowserVault(); } catch {}
        const freshKey = window.DailyE2EE.generateKeyB64u();
        window.DailyE2EE.saveCfg({ key_b64u: freshKey });
        await window.DailyE2EE.syncBrowserVault({ skipPull: true });
        renderE2EEPanel(window.DailyE2EE.loadCfg());
      } else {
        const fresh = await api("/api/e2ee/rotate", { method: "POST" });
        renderE2EEPanel(fresh);
      }
      toast(t("key_rotated"));
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  $("#btn-copy-e2ee-pair").addEventListener("click", async () => {
    const url = $("#e2ee-pair-url").value;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast(t("link_copied"));
    } catch {
      $("#e2ee-pair-url").select();
      document.execCommand("copy");
      toast(t("link_copied"));
    }
  });

  // Auto-select read-only pairing links on click for quick copy
  ["#e2ee-pair-url", "#sync-pair-url"].forEach((sel) => {
    const inp = $(sel);
    if (inp) inp.addEventListener("focus", () => inp.select());
  });
  $("#btn-copy-pair").addEventListener("click", async () => {
    const url = $("#sync-pair-url").value;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast(t("link_copied"));
    } catch {
      $("#sync-pair-url").select();
      document.execCommand("copy");
      toast(t("link_copied"));
    }
  });
  $("#btn-save-remote").addEventListener("click", async () => {
    const srv = $("#sync-custom-server").value.trim().replace(/\/+$/, "");
    const tok = $("#sync-custom-token").value.trim();
    if (srv) localStorage.setItem("daily_server_url", srv);
    else localStorage.removeItem("daily_server_url");
    if (tok) localStorage.setItem("daily_sync_token", tok);
    else localStorage.removeItem("daily_sync_token");
    toast(t("server_saved"));
    await flushOfflineQueue(false);
    await loadSetup();
  });
  $("#btn-sync-now").addEventListener("click", async () => {
    if (isStandaloneBrowserMode()) {
      await runE2EESyncInteractive();
      if (state.tab === "today") await loadToday();
      if (state.tab === "setup") await loadSetup();
      return;
    }
    const flushed = await flushOfflineQueue(false);
    let synced = !!flushed;
    try {
      const e2 = await api("/api/e2ee/config");
      if (e2.enabled && e2.key_b64u) {
        await runE2EESyncInteractive();
        synced = true;
      }
    } catch {}
    if (!synced) {
      try {
        await api("/api/sync", { method: "POST", body: JSON.stringify({ device_id: getDeviceId(), mutations: {} }) });
        toast(t("synced_ok"));
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
    }
    if (state.tab === "today") await loadToday();
    if (state.tab === "setup") await loadSetup();
  });
  $("#sync-pill").addEventListener("click", async () => {
    await flushOfflineQueue(false);
    if (state.tab === "today") await loadToday();
  });
  let lastAutoSyncAt = 0;
  async function autoBackgroundSync(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - lastAutoSyncAt < 15000) return;
    if (!navigator.onLine) return;
    lastAutoSyncAt = nowMs;
    try {
      if (isStandaloneBrowserMode()) {
        if (window.DailyE2EE && window.DailyE2EE.loadCfg().enabled) {
          const r = await window.DailyE2EE.syncBrowserVault();
          if (r && r.ok) {
            if (state.tab === "today") await loadToday();
            if (state.tab === "analysis") await loadAnalysis();
          }
        }
      } else {
        const n = await flushOfflineQueue(true);
        const cfg = await api("/api/e2ee/config").catch(() => null);
        let merged = 0;
        if (cfg && cfg.enabled && cfg.key_b64u) {
          const r = await api("/api/e2ee/sync", { method: "POST" }).catch(() => null);
          if (r && r.merged) merged = Object.values(r.merged).reduce((a, b) => a + b, 0);
        }
        if ((n || merged) && state.tab === "today") await loadToday();
      }
    } catch {}
  }

  window.addEventListener("online", async () => {
    updateSyncPill();
    await autoBackgroundSync(true);
  });
  window.addEventListener("offline", updateSyncPill);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (syncClockDayRollover() && state.tab === "today") {
        loadToday();
      }
      autoBackgroundSync(false);
    }
  });
  window.addEventListener("focus", () => {
    if (syncClockDayRollover() && state.tab === "today") loadToday();
  });
  window.addEventListener("pageshow", () => {
    if (syncClockDayRollover() && state.tab === "today") loadToday();
  });
  setInterval(() => {
    if (syncClockDayRollover() && state.tab === "today") loadToday();
  }, 60 * 1000);
  $("#habit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("#hf-id").value;
    const cleanName = $("#hf-name").value.trim();
    // If user typed an exact existing card name while in "Create" mode and hit Enter, open it for editing instead of failing!
    if (!id && cleanName) {
      const exactAct = (state.habits || []).find((h) => String(h.name || "").toLowerCase() === cleanName.toLowerCase());
      if (exactAct) {
        populateHabitForm(exactAct.id);
        return;
      }
      const exactArch = (state.archivedHabits || []).find((h) => String(h.name || "").toLowerCase() === cleanName.toLowerCase());
      if (exactArch) {
        await selectHabitNameMatch(exactArch.id, true);
        return;
      }
    }
    const kind = $("#hf-kind").value;
    const targetsMap = kind !== "measure" ? readHabitFormTargetsUI() : {};
    const tKeys = PERIOD_ORDER.filter((p) => targetsMap[p] !== undefined);
    const primaryPeriod = tKeys.length ? tKeys[0] : "day";
    const primaryTarget = tKeys.length ? targetsMap[primaryPeriod] : null;
    const rawB = $("#hf-block-min").value.trim();
    const rawS = ($("#hf-step") ? $("#hf-step").value : "1").trim().replace(",", ".");
    const parsedStep = Number(rawS);
    const rawUnit = $("#hf-unit").value.trim();
    const payload = {
      name: cleanName,
      kind,
      target: primaryTarget,
      target_period: primaryPeriod,
      targets: targetsMap,
      clear_target: kind === "measure" || tKeys.length === 0,
      unit: kind === "measure" ? rawUnit : rawUnit || "x",
      tap_step: Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1,
      color: $("#hf-color").value,
      block_minutes: rawB !== "" ? Number(rawB) : null,
      clear_block_minutes: rawB === "",
      group_name: ($("#hf-group") ? $("#hf-group").value : "").trim(),
      nudge_enabled: $("#hf-nudge-enabled").checked,
      nudge_lead_min: Number($("#hf-nudge-lead").value || 20),
      nudge_alternatives: $("#hf-nudge-alts").value.trim(),
      reminder_time: $("#hf-rem-time").value.trim(),
      reminder_days: getReminderDaysCSV(),
    };
    const existingGroupsLower = new Set(
      state.habits.map((h) => String(h.group_name || "").trim().toLowerCase()).filter(Boolean)
    );
    const isBrandNewGroup = !!payload.group_name && !existingGroupsLower.has(payload.group_name.toLowerCase());
    try {
      let savedId = id;
      if (id) {
        await api(`/api/habits/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast(t("habit_updated", { name: payload.name }));
      } else {
        delete payload.clear_target;
        delete payload.clear_block_minutes;
        const created = await api("/api/habits", { method: "POST", body: JSON.stringify(payload) });
        savedId = created && created.id ? created.id : "";
        toast(t("habit_created", { name: payload.name }));
      }
      // Always place a brand-new named group cleanly ABOVE "Ohne Gruppe"
      if (isBrandNewGroup && savedId) {
        const currentIds = state.habits.map((h) => h.id).filter((x) => x !== savedId);
        const firstUngroupedIdx = currentIds.findIndex((hid) => {
          const hh = state.habits.find((x) => x.id === hid);
          return !hh || !String(hh.group_name || "").trim();
        });
        const nextOrder = [...currentIds];
        if (firstUngroupedIdx >= 0) nextOrder.splice(firstUngroupedIdx, 0, savedId);
        else nextOrder.push(savedId);
        await api("/api/habits/reorder", { method: "POST", body: JSON.stringify({ habit_ids: nextOrder }) }).catch(() => {});
      }
      rememberHabitColor(payload.color);
      resetHabitForm();
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#btn-delete-habit").addEventListener("click", () => {
    const id = $("#hf-id").value;
    if (id) openDeleteHabitModal(id);
  });
  $("#btn-close-dh").addEventListener("click", closeDeleteHabitModal);
  $("#delete-habit-modal").addEventListener("click", (e) => {
    if (e.target.id === "delete-habit-modal") closeDeleteHabitModal();
  });
  $("#btn-confirm-merge").addEventListener("click", async () => {
    const srcId = $("#dh-habit-id").value;
    const targetId = $("#dh-target-select").value;
    const tagNotes = $("#dh-tag-notes").checked;
    if (!srcId || !targetId) return;
    try {
      const res = await api(`/api/habits/${encodeURIComponent(srcId)}/merge`, {
        method: "POST",
        body: JSON.stringify({ target_id: targetId, tag_notes: tagNotes }),
      });
      closeDeleteHabitModal();
      resetHabitForm();
      toast(t("habit_merged", { src: res.source_name, dst: res.target_name, n: res.moved_events }));
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });
  $("#btn-confirm-archive").addEventListener("click", async () => {
    const id = $("#dh-habit-id").value;
    if (!id) return;
    await api(`/api/habits/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: true }),
    });
    closeDeleteHabitModal();
    resetHabitForm();
    toast(t("habit_archived"));
    await loadSetup();
  });
  $("#btn-confirm-hard-delete").addEventListener("click", async () => {
    const id = $("#dh-habit-id").value;
    if (!id || !confirm(t("confirm_hard_delete"))) return;
    await api(`/api/habits/${encodeURIComponent(id)}`, { method: "DELETE" });
    closeDeleteHabitModal();
    resetHabitForm();
    toast(t("habit_deleted"));
    await loadSetup();
  });

  // Routing & Hypotheses forms (create or edit in place!)
  const graphPanel = $("#routing-graph-panel");
  if (graphPanel) {
    graphPanel.addEventListener("toggle", () => {
      localStorage.setItem("daily_graph_open", graphPanel.open ? "1" : "0");
      if (graphPanel.open) {
        renderRoutingGraph(0.65);
        setTimeout(() => {
          if (routingGraph) routingGraph.fit();
        }, 380);
      }
    });
  }
  const btnGraphHyps = $("#btn-graph-hyps");
  if (btnGraphHyps) {
    btnGraphHyps.addEventListener("click", () => {
      graphShowHyps = !graphShowHyps;
      btnGraphHyps.classList.toggle("active", graphShowHyps);
      if (routingGraph) routingGraph.setOptions({ showHyps: graphShowHyps });
    });
  }
  const btnGraphLinked = $("#btn-graph-linked");
  if (btnGraphLinked) {
    btnGraphLinked.addEventListener("click", () => {
      graphOnlyLinked = !graphOnlyLinked;
      btnGraphLinked.classList.toggle("active", graphOnlyLinked);
      if (routingGraph) routingGraph.setOptions({ onlyConnected: graphOnlyLinked });
    });
  }
  const btnGraphFit = $("#btn-graph-fit");
  if (btnGraphFit) btnGraphFit.addEventListener("click", () => routingGraph && routingGraph.fit());
  const btnGraphReheat = $("#btn-graph-reheat");
  if (btnGraphReheat) btnGraphReheat.addEventListener("click", () => routingGraph && routingGraph.reheat());
  const btnGraphZIn = $("#btn-graph-zoom-in");
  if (btnGraphZIn) btnGraphZIn.addEventListener("click", () => routingGraph && routingGraph.zoomBy(1.22));
  const btnGraphZOut = $("#btn-graph-zoom-out");
  if (btnGraphZOut) btnGraphZOut.addEventListener("click", () => routingGraph && routingGraph.zoomBy(1 / 1.22));

  $("#btn-cancel-rollup").addEventListener("click", resetRollupForm);
  $("#rf-source").addEventListener("change", () => syncRollupExistingMatch({ autofill: true }));
  $("#rf-target").addEventListener("change", () => syncRollupExistingMatch({ autofill: true }));
  $("#btn-cancel-hyp").addEventListener("click", () => {
    resetHypForm();
    $("#hyp-note").value = "";
  });
  $("#rollup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const editId = $("#rf-edit-id").value;
    const source_id = $("#rf-source").value;
    const target_id = $("#rf-target").value;
    const sign = Number($("#rf-sign").value);
    const weight = Math.abs(Number($("#rf-weight").value || 1)) * sign;
    const payload = { source_id, target_id, relation_type: "rollup", weight, context_window: "any" };
    try {
      if (editId) {
        await api(`/api/edges/${editId}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast(t("edge_updated"));
      } else {
        await api("/api/edges", { method: "POST", body: JSON.stringify(payload) });
        toast(t("edge_saved"));
      }
      state.openRouteClusters.add(target_id);
      if (state.routeClustersAllOpen === false) state.routeClustersAllOpen = null;
      resetRollupForm();
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Live-Routing cluster accordion state, expand/collapse-all & quick filter
  const rollupListEl = $("#rollup-list");
  if (rollupListEl) {
    rollupListEl.addEventListener(
      "toggle",
      (e) => {
        const det = e.target;
        if (!det || !det.matches || !det.matches("details.route-cluster")) return;
        const tid = det.dataset.routeTarget;
        if (!tid) return;
        if (state.routeClustersAllOpen === true) {
          rollupListEl.querySelectorAll("details.route-cluster").forEach((d) => {
            if (d.dataset.routeTarget) state.openRouteClusters.add(d.dataset.routeTarget);
          });
        }
        state.routeClustersAllOpen = null;
        if (det.open) state.openRouteClusters.add(tid);
        else state.openRouteClusters.delete(tid);
        const btn = $("#btn-toggle-all-routes");
        if (btn) {
          const allOpen = Array.from(rollupListEl.querySelectorAll("details.route-cluster")).every((d) => d.open);
          btn.textContent = t(allOpen ? "route_collapse_all" : "route_expand_all");
        }
      },
      true
    );
    rollupListEl.addEventListener("input", (e) => {
      if (e.target && e.target.id === "route-filter-input") {
        state.routeFilterQuery = e.target.value || "";
        renderRollupList();
      }
    });
    rollupListEl.addEventListener("focusin", (e) => {
      if (e.target && e.target.id === "route-filter-input" && e.target.value.trim()) {
        routeAcIdx = renderFilterAutocomplete("#route-filter-input", "#route-filter-ac", "routes", -1);
      }
    });
    rollupListEl.addEventListener("focusout", (e) => {
      if (e.target && e.target.id === "route-filter-input") {
        setTimeout(() => hideFilterAutocomplete("#route-filter-ac"), 120);
      }
    });
    rollupListEl.addEventListener("keydown", (e) => {
      if (!e.target || e.target.id !== "route-filter-input") return;
      const items = $$("#route-filter-ac .ac-item");
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!items.length) {
          routeAcIdx = renderFilterAutocomplete("#route-filter-input", "#route-filter-ac", "routes", 0, { forceAll: true, autoSelectFirst: true });
        } else {
          routeAcIdx = (routeAcIdx + 1) % items.length;
          items.forEach((el, i) => el.classList.toggle("is-active", i === routeAcIdx));
        }
        return;
      }
      if (e.key === "ArrowUp" && items.length) {
        e.preventDefault();
        routeAcIdx = routeAcIdx <= 0 ? items.length - 1 : routeAcIdx - 1;
        items.forEach((el, i) => el.classList.toggle("is-active", i === routeAcIdx));
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && items.length && routeAcIdx >= 0 && items[routeAcIdx]) {
        e.preventDefault();
        const chosen = items[routeAcIdx];
        if (chosen.dataset.acEdge) {
          const edge = (state.edges || []).find((x) => String(x.id) === String(chosen.dataset.acEdge));
          hideFilterAutocomplete("#route-filter-ac");
          if (edge) populateRollupForm(edge);
          return;
        }
        const val = chosen.dataset.acVal || "";
        state.routeFilterQuery = val;
        renderRollupList({ keepAcClosed: true });
        return;
      }
      if (e.key === "Escape") {
        if (items.length) {
          hideFilterAutocomplete("#route-filter-ac");
        } else if (state.routeFilterQuery) {
          state.routeFilterQuery = "";
          renderRollupList({ keepAcClosed: true });
        }
      }
    });
    rollupListEl.addEventListener("mousedown", (e) => {
      const edgeItem = e.target.closest("#route-filter-ac .ac-item[data-ac-edge]");
      if (edgeItem) {
        e.preventDefault();
        const edge = (state.edges || []).find((x) => String(x.id) === String(edgeItem.dataset.acEdge));
        hideFilterAutocomplete("#route-filter-ac");
        if (edge) populateRollupForm(edge);
        return;
      }
      const item = e.target.closest("#route-filter-ac .ac-item[data-ac-val]");
      if (!item) return;
      e.preventDefault();
      state.routeFilterQuery = item.dataset.acVal || "";
      renderRollupList({ keepAcClosed: true });
    });
    rollupListEl.addEventListener("click", (e) => {
      if (e.target && e.target.id === "btn-clear-graph-focus") {
        state.graphFocusHabitId = null;
        if (routingGraph) routingGraph.clearSelection();
        renderRollupList();
        return;
      }
      if (e.target && e.target.id === "btn-toggle-all-routes") {
        const allOpen = Array.from(rollupListEl.querySelectorAll("details.route-cluster")).every((d) => d.open);
        state.routeClustersAllOpen = !allOpen;
        if (allOpen) state.openRouteClusters.clear();
        renderRollupList();
      }
    });
  }

  $("#hyp-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const editId = $("#hyp-edit-id").value;
    const source_id = $("#hyp-source").value;
    const target_id = $("#hyp-target").value;
    const weight = Number($("#hyp-sign").value);
    const context_window = $("#hyp-window").value;
    const note = $("#hyp-note").value.trim();
    const payload = { source_id, target_id, relation_type: "hypothesis", weight, context_window, note };
    try {
      if (editId) {
        await api(`/api/edges/${editId}`, { method: "PATCH", body: JSON.stringify(payload) });
        toast(t("hyp_updated"));
      } else {
        await api("/api/edges", { method: "POST", body: JSON.stringify(payload) });
        toast(t("hyp_saved"));
      }
      $("#hyp-note").value = "";
      resetHypForm();
      await loadSetup();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  const handleEdgeClick = async (e) => {
    const del = e.target.closest("[data-del-edge]");
    if (del) {
      const delId = String(del.dataset.delEdge || "");
      await api(`/api/edges/${delId}`, { method: "DELETE" });
      if (String($("#rf-edit-id")?.value || "") === delId) resetRollupForm();
      if (String($("#hyp-edit-id")?.value || "") === delId) resetHypForm();
      toast(t("edge_removed"));
      await loadSetup();
      return;
    }
    const editRollup = e.target.closest("[data-edit-rollup]");
    if (editRollup) {
      const edge = state.edges.find((x) => String(x.id) === String(editRollup.dataset.editRollup));
      if (edge) populateRollupForm(edge);
      return;
    }
    const editHyp = e.target.closest("[data-edit-hyp]");
    if (editHyp) {
      const edge = state.edges.find((x) => String(x.id) === String(editHyp.dataset.editHyp));
      if (edge) populateHypForm(edge);
      return;
    }
  };
  $("#rollup-list").addEventListener("click", handleEdgeClick);
  $("#hyp-list").addEventListener("click", handleEdgeClick);

  // Decoupled mode switches:
  // 1) Notification trigger mode (only affects nudge pings — never alters Today routing!)
  const nudgeSwitch = $("#nudge-mode-switch");
  if (nudgeSwitch) {
    nudgeSwitch.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-nudge-mode]");
      if (!btn) return;
      const mode = btn.dataset.nudgeMode;
      syncNudgeModeUI(mode);
      try {
        state.settings = await api("/api/settings", {
          method: "PATCH",
          body: JSON.stringify({ nudge_mode: mode }),
        });
        toast(mode === "tabpfn" ? t("mode_ai_toast") : t("mode_manual_toast"));
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
    });
  }
  // Toggleable 24h Rhythm legend (Ist-Peaks / Prognose morgen — same calm grammar as Befinden legend)
  const rhythmLegend = $("#rhythm-legend");
  if (rhythmLegend) {
    rhythmLegend.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rline]");
      if (!btn) return;
      if (btn.dataset.rline === "obs") {
        state.showRhythmObs = !state.showRhythmObs;
        localStorage.setItem("daily_rhythm_show_obs", state.showRhythmObs ? "1" : "0");
      } else if (btn.dataset.rline === "ai") {
        state.showRhythmAi = !state.showRhythmAi;
        localStorage.setItem("daily_rhythm_show_ai", state.showRhythmAi ? "1" : "0");
      }
      renderRhythmsPanel();
    });
  }

  // 7-day matrix week-by-week paging
  $("#btn-matrix-prev").addEventListener("click", () => {
    const base = state.matrixEndDay || localDateISO(new Date());
    loadWeekMatrix(shiftDate(base, -7));
  });
  $("#btn-matrix-next").addEventListener("click", () => {
    if (!state.matrixEndDay) return;
    loadWeekMatrix(shiftDate(state.matrixEndDay, +7));
  });
  $("#btn-matrix-now").addEventListener("click", () => loadWeekMatrix(null));

  const stateGroupPills = $("#state-group-pills");
  if (stateGroupPills) {
    stateGroupPills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sgroup]");
      if (!btn) return;
      const gid = btn.dataset.sgroup;
      state.activeMoodGroup = gid;
      if (state.settings) state.settings.active_mood_group = gid;
      renderStateCurveSection(state.lastStateCurves);
      api("/api/settings", { method: "PATCH", body: JSON.stringify({ active_mood_group: gid }) })
        .then((upd) => { state.settings = { ...(state.settings || {}), ...upd }; })
        .catch(() => {});
    });
  }
  $("#state-axis-pills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-scurve]");
    if (!btn) return;
    state.selectedStateCurveId = btn.dataset.scurve;
    renderStateCurveSection(state.lastStateCurves);
  });
  $("#state-tag-pills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-chart-tag]");
    if (!btn) return;
    const tg = btn.dataset.chartTag;
    state.selectedChartTag = state.selectedChartTag === tg ? null : tg;
    renderStateCurveSection(state.lastStateCurves);
  });
  $("#state-zoom-switch").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-szoom]");
    if (!btn) return;
    state.stateZoom = btn.dataset.szoom;
    localStorage.setItem("daily_state_zoom", state.stateZoom);
    const nowHr = state.lastTimelineMeta && state.lastTimelineMeta.now_hr != null ? Number(state.lastTimelineMeta.now_hr) : 12;
    const p = getPresetChartView(state.stateZoom, nowHr);
    state.chartView = clampChartView(p.startHr, p.endHr);
    renderStateCurveSection(state.lastStateCurves);
  });
  $("#btn-chart-now").addEventListener("click", () => {
    const nowHr = state.lastTimelineMeta && state.lastTimelineMeta.now_hr != null ? Number(state.lastTimelineMeta.now_hr) : 12;
    const span = state.chartView ? state.chartView.endHr - state.chartView.startHr : 14 * 24;
    state.chartView = clampChartView(nowHr - span * 0.78, nowHr + span * 0.22);
    renderStateCurveSection(state.lastStateCurves);
  });
  $("#state-legend").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sline]");
    if (!btn) return;
    if (btn.dataset.sline === "tabpfn") {
      state.showTabpfnLine = !state.showTabpfnLine;
      localStorage.setItem("daily_show_tabpfn", state.showTabpfnLine ? "1" : "0");
    } else if (btn.dataset.sline === "ode") {
      state.showOdeLine = !state.showOdeLine;
      localStorage.setItem("daily_show_ode", state.showOdeLine ? "1" : "0");
    }
    renderStateCurveSection(state.lastStateCurves);
  });

  // Smooth continuous wheel zoom (anchored at cursor X) + horizontal trackpad pan
  const chartHost = $("#state-curve-chart");
  chartHost.addEventListener(
    "wheel",
    (e) => {
      if (!state.lastStateCurves.length || !state.chartView) return;
      e.preventDefault();
      const rect = chartHost.getBoundingClientRect();
      const frac = rect.width > 0 ? Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width)) : 0.5;
      const { startHr, endHr } = state.chartView;
      const span = endHr - startHr;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const shift = (dx / Math.max(200, rect.width)) * span * 0.85;
        state.chartView = clampChartView(startHr + shift, endHr + shift);
      } else {
        const anchorHr = startHr + frac * span;
        const factor = Math.exp(Math.max(-180, Math.min(180, e.deltaY)) * 0.0018);
        const nextSpan = Math.max(CHART_MIN_SPAN_HR, Math.min(CHART_MAX_SPAN_HR, span * factor));
        state.chartView = clampChartView(anchorHr - frac * nextSpan, anchorHr + (1 - frac) * nextSpan);
      }
      renderStateCurveSection(state.lastStateCurves);
    },
    { passive: false }
  );

  // Smooth click-drag / swipe panning across the continuous timeline
  let chartDrag = null;
  chartHost.addEventListener("click", (e) => {
    if (e.target.closest("[data-ro-clear]")) {
      clearChartHover();
      return;
    }
    const habBtn = e.target.closest("[data-chart-habit]");
    if (!habBtn) return;
    const hid = habBtn.dataset.chartHabit;
    state.selectedChartHabitId = state.selectedChartHabitId === hid ? null : hid;
    renderStateCurveSection(state.lastStateCurves);
  });
  chartHost.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !state.chartView || !state.lastStateCurves.length) return;
    if (e.target.closest("#state-pin-legend, button")) return;
    const wrap = e.target.closest("[data-pan-chart]");
    if (!wrap) return;
    chartDrag = {
      pointerId: e.pointerId,
      pointerType: e.pointerType || "mouse",
      startX: e.clientX,
      moved: false,
      origStart: state.chartView.startHr,
      origEnd: state.chartView.endHr,
      width: Math.max(180, wrap.getBoundingClientRect().width),
    };
    wrap.classList.add("is-dragging");
    try { chartHost.setPointerCapture(e.pointerId); } catch {}
  });
  chartHost.addEventListener("pointermove", (e) => {
    if (!chartDrag || e.pointerId !== chartDrag.pointerId) return;
    const dx = e.clientX - chartDrag.startX;
    if (Math.abs(dx) >= 6) chartDrag.moved = true;
    if (!chartDrag.moved) return;
    const span = chartDrag.origEnd - chartDrag.origStart;
    const shiftHr = -(dx / chartDrag.width) * span;
    state.chartView = clampChartView(chartDrag.origStart + shiftHr, chartDrag.origEnd + shiftHr);
    renderStateCurveSection(state.lastStateCurves);
  });
  const endChartDrag = (e) => {
    if (!chartDrag || e.pointerId !== chartDrag.pointerId) return;
    const wasTap = !chartDrag.moved;
    const isTouch = (e.pointerType || chartDrag.pointerType) !== "mouse";
    chartDrag = null;
    const wrap = chartHost.querySelector("[data-pan-chart]");
    if (wrap) wrap.classList.remove("is-dragging");
    try { chartHost.releasePointerCapture(e.pointerId); } catch {}
    if (wasTap) updateChartHoverAtClientX(e.clientX, { isTouch });
  };
  chartHost.addEventListener("pointerup", endChartDrag);
  chartHost.addEventListener("pointercancel", endChartDrag);

  // 2-finger pinch zoom on touchscreens
  let pinchState = null;
  chartHost.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2 && state.chartView) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const rect = chartHost.getBoundingClientRect();
      pinchState = {
        dist: Math.max(10, Math.hypot(dx, dy)),
        frac: rect.width > 0 ? Math.max(0.05, Math.min(0.95, (midX - rect.left) / rect.width)) : 0.5,
        origStart: state.chartView.startHr,
        origEnd: state.chartView.endHr,
      };
    }
  }, { passive: true });
  chartHost.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && pinchState) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const curDist = Math.max(10, Math.hypot(dx, dy));
      const span = pinchState.origEnd - pinchState.origStart;
      const anchor = pinchState.origStart + pinchState.frac * span;
      const nextSpan = Math.max(CHART_MIN_SPAN_HR, Math.min(CHART_MAX_SPAN_HR, span * (pinchState.dist / curDist)));
      state.chartView = clampChartView(anchor - pinchState.frac * nextSpan, anchor + (1 - pinchState.frac) * nextSpan);
      renderStateCurveSection(state.lastStateCurves);
    }
  }, { passive: false });
  chartHost.addEventListener("touchend", () => { pinchState = null; });

  // Double-click zooms in 2x at clicked position
  chartHost.addEventListener("dblclick", (e) => {
    if (!state.chartView || !state.lastStateCurves.length) return;
    if (e.target.closest("#state-pin-legend, button")) return;
    const rect = chartHost.getBoundingClientRect();
    const frac = rect.width > 0 ? Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width)) : 0.5;
    const span = state.chartView.endHr - state.chartView.startHr;
    const anchor = state.chartView.startHr + frac * span;
    const nextSpan = Math.max(CHART_MIN_SPAN_HR, span * 0.5);
    state.chartView = clampChartView(anchor - frac * nextSpan, anchor + (1 - frac) * nextSpan);
    renderStateCurveSection(state.lastStateCurves);
  });

  // Live hover crosshair + crisp top readout bar (zero layout shift!)
  const interpSeriesAt = (pts, hr) => {
    if (!pts || !pts.length) return null;
    if (hr < pts[0][0] || hr > pts[pts.length - 1][0]) return null;
    let lo = 0, hi = pts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid][0] <= hr) lo = mid;
      else hi = mid;
    }
    const a = pts[lo], b = pts[hi];
    const dt = b[0] - a[0];
    const f = dt > 1e-6 ? Math.max(0, Math.min(1, (hr - a[0]) / dt)) : 0;
    return {
      v: a[1] + (b[1] - a[1]) * f,
      conf: (a[2] ?? 1) + ((b[2] ?? 1) - (a[2] ?? 1)) * f,
    };
  };
  const clearChartHover = () => {
    const g = state._chartGeom;
    const hoverEl = $("#state-chart-hover");
    const roEl = $("#state-chart-readout");
    if (hoverEl) hoverEl.innerHTML = "";
    if (roEl && g) {
      roEl.innerHTML = `<span>${esc(g.anchorTxt)}</span><span class="mono">${esc(g.rightSummary)}</span>`;
    }
  };
  const updateChartHoverAtClientX = (clientX, opts = {}) => {
    const g = state._chartGeom;
    const svg = chartHost.querySelector(".state-chart-svg");
    if (!g || !svg) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((clientX - rect.left) / rect.width) * g.W;
    if (svgX < g.padL || svgX > g.W - g.padR) {
      clearChartHover();
      return;
    }
    const isTouch = !!opts.isTouch;
    let hr = g.vStart + ((svgX - g.padL) / g.plotW) * g.span;
    const sMax = g.scaleMax || dimScaleMax(g.cur);
    const xOf = (tHr) => g.padL + ((tHr - g.vStart) / g.span) * g.plotW;
    const yOf = (v) => g.padT + ((sMax - Math.max(1, Math.min(sMax, v))) / Math.max(1, sMax - 1)) * g.plotH;

    // Snap softly to a nearby observed snapshot dot (wider tolerance on touch!)
    let snappedDot = null;
    let bestPx = isTouch ? 24 : 14;
    for (const pt of g.visActual || []) {
      const dist = Math.abs(xOf(pt.t) - svgX);
      if (dist < bestPx) {
        bestPx = dist;
        snappedDot = pt;
      }
    }
    // Find nearest habit pin / aggregated bar for instant name + amount readout (thumb-friendly on mobile!)
    let nearPin = null;
    let bestPinPx = isTouch ? Math.max(26, g.pinHitPx || 14) : g.pinHitPx || 14;
    for (const pin of g.renderedPins || []) {
      const dist = Math.abs(pin.cx - svgX);
      if (dist < bestPinPx) {
        bestPinPx = dist;
        nearPin = pin;
      }
    }
    if (snappedDot && (!nearPin || bestPx <= bestPinPx)) hr = snappedDot.t;
    else if (nearPin && isTouch) hr = nearPin.tCenter;
    const cx = xOf(hr);
    const tl = (g.cur && g.cur.timeline) || {};
    const odePt = state.showOdeLine ? interpSeriesAt(tl.ode, hr) : null;
    const tpPt = state.showTabpfnLine ? interpSeriesAt(tl.tabpfn, hr) : null;

    const ac = g.axisColor || "#368470";
    let markers = `<line x1="${cx.toFixed(1)}" y1="${g.padT}" x2="${cx.toFixed(1)}" y2="${g.padT + g.plotH}" stroke="var(--text-2)" stroke-width="1" opacity="0.32" />`;
    if (nearPin) {
      const hw = Math.max(5, (nearPin.barW || 4) + 4);
      const hh = (nearPin.barH || 12) + 4;
      const yTopPin = g.padT + g.plotH - hh;
      markers += `<rect x="${(nearPin.cx - hw / 2).toFixed(1)}" y="${yTopPin.toFixed(1)}" width="${hw.toFixed(1)}" height="${hh.toFixed(1)}" rx="2.5" fill="none" stroke="var(--text)" stroke-width="1.35" opacity="0.65" />`;
    }
    if (odePt) {
      markers += `<circle cx="${cx.toFixed(1)}" cy="${yOf(odePt.v).toFixed(1)}" r="4" fill="${esc(ac)}" stroke="var(--surface)" stroke-width="1.8" />`;
    }
    if (tpPt) {
      markers += `<circle cx="${cx.toFixed(1)}" cy="${yOf(tpPt.v).toFixed(1)}" r="3.8" fill="color-mix(in srgb, var(--text) 62%, transparent)" stroke="var(--surface)" stroke-width="1.8" />`;
    }
    if (snappedDot) {
      markers += `<circle cx="${cx.toFixed(1)}" cy="${yOf(snappedDot.v).toFixed(1)}" r="7.5" fill="none" stroke="${esc(ac)}" stroke-width="1.6" opacity="0.6" />`;
    }
    const hoverEl = $("#state-chart-hover");
    if (hoverEl) hoverEl.innerHTML = markers;

    const dt = new Date(g.originMs + hr * 3600000);
    const p2 = (n) => String(n).padStart(2, "0");
    const tsStr = `${dt.toLocaleDateString(getLocale(), { weekday: "short", day: "2-digit", month: "2-digit" })} ${p2(dt.getHours())}:${p2(dt.getMinutes())}`;
    const isFut = hr > g.nowHr + 0.1;
    const pills = [`<span class="ro-pill"><strong>${esc(tsStr)}</strong></span>`];
    if (snappedDot) {
      pills.push(`<span class="ro-pill"><span class="dot-obs" style="background:${esc(ac)}"></span>${fmtNum(snappedDot.v)}/${sMax}${snappedDot.note ? ` <span class="muted">${esc(snappedDot.note.slice(0, 32))}</span>` : ""}</span>`);
    }
    if (odePt) {
      const cTxt = isFut ? ` <span class="muted">(${Math.round(odePt.conf * 100)}%)</span>` : "";
      pills.push(`<span class="ro-pill"><span class="line-ode" style="border-top-color:${esc(ac)}"></span>ODE ${fmtNum(odePt.v)}${cTxt}</span>`);
    }
    if (tpPt) {
      const cTxt = isFut ? ` <span class="muted">(${Math.round(tpPt.conf * 100)}%)</span>` : "";
      pills.push(`<span class="ro-pill"><span class="line-ai"></span>TabPFN ${fmtNum(tpPt.v)}${cTxt}</span>`);
    }
    if (nearPin && nearPin.items && nearPin.items.length) {
      const topPinItems = nearPin.items.slice(0, 3);
      topPinItems.forEach((it) => {
        const valTxt = it.displayVal || `+${fmtNum(it.amount)}`;
        pills.push(`<span class="ro-pill ro-pin"><span class="chip-dot" style="background:${esc(it.color)}"></span>${esc(it.habit_name)} ${esc(valTxt)}</span>`);
      });
      if (nearPin.items.length > 3) {
        pills.push(`<span class="ro-pill muted">+${nearPin.items.length - 3}</span>`);
      }
    }
    if (isTouch) {
      pills.push(`<button type="button" class="ro-clear" data-ro-clear="1" aria-label="Schließen">×</button>`);
    }
    const roEl = $("#state-chart-readout");
    if (roEl) roEl.innerHTML = `<span class="ro-live">${pills.join("")}</span>`;
  };
  chartHost.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    if (chartDrag && chartDrag.moved) return;
    if (e.target.closest("#state-pin-legend")) return;
    updateChartHoverAtClientX(e.clientX, { isTouch: false });
  });
  chartHost.addEventListener("pointerleave", (e) => {
    if (e.pointerType !== "mouse") return;
    clearChartHover();
  });

  // Re-render crisp 1:1 SVG dimensions on window resize
  let chartResizeTimer = null;
  window.addEventListener("resize", () => {
    if (state.tab !== "analysis" || !state.lastStateCurves.length) return;
    clearTimeout(chartResizeTimer);
    chartResizeTimer = setTimeout(() => renderStateCurveSection(state.lastStateCurves), 80);
  });

  $("#ai-assumptions-list").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-adopt-ai]");
    if (!btn) return;
    try {
      await api("/api/edges", {
        method: "POST",
        body: JSON.stringify({
          source_id: btn.dataset.src,
          target_id: btn.dataset.dst,
          relation_type: "hypothesis",
          weight: Number(btn.dataset.dir),
          context_window: btn.dataset.win,
          note: `${t("ai_assump_badge")} (Δ ${btn.dataset.delta})`,
        }),
      });
      toast(t("ai_adopted_toast"));
      await loadAnalysis();
    } catch (err) {
      toast(t("err_prefix", { msg: err.message }));
    }
  });

  // Browser / iOS Home-Screen PWA Web Notifications helper (uses Service Worker showNotification on iOS/Android!)
  async function sendBrowserNotification(title, body, opts = {}) {
    if (typeof Notification === "undefined") {
      const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
      return { ok: false, reason: isIOS ? "ios_homescreen" : "unsupported" };
    }
    let perm = Notification.permission;
    if (perm === "default" && opts.requestPermission) {
      try {
        perm = await Notification.requestPermission();
      } catch {
        return { ok: false, reason: "denied" };
      }
    }
    if (perm !== "granted") {
      return { ok: false, reason: "denied" };
    }
    const nOpts = {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: opts.tag || "daily-nudge",
    };
    if ("serviceWorker" in navigator) {
      try {
        const reg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((_, rej) => setTimeout(() => rej(new Error("sw-timeout")), 2500)),
        ]);
        if (reg && typeof reg.showNotification === "function") {
          await reg.showNotification(title, nOpts);
          return { ok: true };
        }
      } catch {}
    }
    try {
      new Notification(title, nOpts);
      return { ok: true };
    } catch {
      return { ok: false, reason: "unsupported" };
    }
  }

  function evaluateBrowserNudges() {
    if (!isStandaloneBrowserMode() || !window.DailyLocalEngine) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const db = window.DailyLocalEngine.getRawDB();
      const s = db.settings || {};
      if (s.notifications_enabled !== "1") return;
      const now = new Date();
      const hr = now.getHours();
      const qStart = Number(s.quiet_hours_start ?? 23);
      const qEnd = Number(s.quiet_hours_end ?? 8);
      const inQuiet = qStart === qEnd ? false : qStart > qEnd ? hr >= qStart || hr < qEnd : hr >= qStart && hr < qEnd;
      if (inQuiet) return;

      const todayIso = localDateISO(now);
      const nowMin = hr * 60 + now.getMinutes();
      const todayWd = (now.getDay() + 6) % 7; // Mon=0..Sun=6
      const firedKey = "daily_fired_nudges_v1";
      let fired = {};
      try { fired = JSON.parse(localStorage.getItem(firedKey) || "{}"); } catch { fired = {}; }
      // Prune previous days
      for (const k of Object.keys(fired)) {
        if (!k.includes(todayIso)) delete fired[k];
      }
      const markAndPing = (key, title, body) => {
        if (fired[key]) return;
        fired[key] = Date.now();
        localStorage.setItem(firedKey, JSON.stringify(fired));
        sendBrowserNotification(title, body, { tag: key });
      };

      const todaySummary = window.DailyLocalEngine.request(`/api/today?day=${todayIso}`, { method: "GET" });
      const cardsById = Object.fromEntries((todaySummary.habits || []).map((c) => [c.id, c]));
      const followupOn = s.followup_enabled !== "0";
      const taskNudgesOn = s.task_nudges_enabled !== "0";
      const openTasksRes = window.DailyLocalEngine.request("/api/tasks?include_done=false", { method: "GET" });
      const openTasks = (openTasksRes && openTasksRes.tasks) || [];

      // 1. Fixed anchor reminders + quiet +45m follow-up (with unblocked habit tasks as concrete options!)
      for (const h of todaySummary.habits || []) {
        if (h.kind === "min" && h.status === "met") continue;
        const rTimes = String(h.reminder_time || "").split(",").map((x) => x.trim()).filter(Boolean);
        if (!rTimes.length) continue;
        const days = new Set(String(h.reminder_days || "0,1,2,3,4,5,6").split(",").map((x) => x.trim()).filter(Boolean));
        if (days.size && !days.has(String(todayWd))) continue;
        const taskOpts = taskNudgesOn
          ? openTasks.filter((tk) => tk.habit_id === h.id && !tk.is_blocked).slice(0, 2).map((tk) => tk.title)
          : [];
        const altParts = [...taskOpts, ...String(h.nudge_alternatives || "").split(/[,;]/).map((x) => x.trim()).filter(Boolean)];
        const optBody = altParts.length ? `Optionen: ${altParts.slice(0, 3).join(" · ")}` : `Kurzer Impuls für ${h.name}`;
        for (const ts of rTimes) {
          const m = ts.match(/^(\d{1,2}):(\d{2})$/);
          if (!m) continue;
          const anchorMin = Number(m[1]) * 60 + Number(m[2]);
          if (Math.abs(nowMin - anchorMin) <= 1) {
            markAndPing(
              `anchor:${todayIso}:${h.id}:${ts}`,
              `Daily · ${h.name} (${ts})`,
              optBody
            );
          }
          const fuMin = anchorMin + 45;
          const card = cardsById[h.id] || {};
          if (followupOn && fuMin < 1440 && Math.abs(nowMin - fuMin) <= 1 && Number(card.direct || 0) <= 0 && Number(card.effective || 0) <= 0) {
            markAndPing(
              `followup:${todayIso}:${h.id}:${ts}`,
              `Daily · Kurzer Check: ${h.name}?`,
              `Hast du um ${ts} „${h.name}“ gemacht? Kurz abhaken.`
            );
          }
        }
      }

      // 1b. Calm real-deadline reminder (<= 3 days, unblocked open tasks only, max 1/day)
      if (taskNudgesOn) {
        const d0 = new Date(`${todayIso}T00:00:00`).getTime();
        for (const tk of openTasks) {
          if (tk.is_blocked || !tk.due_date) continue;
          const d1 = new Date(`${tk.due_date}T00:00:00`).getTime();
          const daysLeft = Math.round((d1 - d0) / 86400000);
          if (!Number.isFinite(daysLeft) || daysLeft > 3) continue;
          const lbl = daysLeft <= 0 ? "Frist heute" : daysLeft === 1 ? "Frist morgen" : `Frist in ${daysLeft} Tagen`;
          const ctx = tk.habit_name ? ` (${tk.habit_name})` : "";
          markAndPing(`task_due:${todayIso}:${tk.id}`, `Daily · ${lbl}${ctx}`, tk.title);
        }
      }

      // 2. Idle check-in reminder (after checkin_interval_hours since last event)
      const intervalH = Math.max(1, Number(s.checkin_interval_hours || 3));
      const liveEvs = (db.events || []).filter((ev) => !ev.deleted_at);
      if (liveEvs.length) {
        const lastIso = liveEvs.reduce((acc, ev) => (ev.occurred_at > acc ? ev.occurred_at : acc), "");
        const lastMs = lastIso ? new Date(lastIso).getTime() : 0;
        if (lastMs && now.getTime() - lastMs >= intervalH * 3600 * 1000) {
          const slot = Math.floor(hr / intervalH);
          markAndPing(
            `idle:${todayIso}:${slot}`,
            `Daily Check-in · letzte ${intervalH}h`,
            `Was ging die letzten ${intervalH} Stunden? Kurz in 10 Sek. nachtragen.`
          );
        }
      }
    } catch {}
  }

  // Settings & Test-Ping (Setup)
  $("#btn-save-settings").addEventListener("click", async () => {
    const enabled = $("#set-notif").checked;
    state.settings = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({
        checkin_interval_hours: Number($("#set-interval").value || 3),
        quiet_hours_start: Number($("#set-qstart").value || 23),
        quiet_hours_end: Number($("#set-qend").value || 8),
        notifications_enabled: enabled ? 1 : 0,
        followup_enabled: $("#set-followup").checked ? 1 : 0,
        task_nudges_enabled: $("#set-task-nudges") && !$("#set-task-nudges").checked ? 0 : 1,
      }),
    });
    if (enabled && isStandaloneBrowserMode() && typeof Notification !== "undefined" && Notification.permission === "default") {
      try { await Notification.requestPermission(); } catch {}
    }
    toast(t("settings_saved"));
  });
  $("#btn-test-nudge").addEventListener("click", async () => {
    const mode = state.settings.nudge_mode || "observed";
    const lbl = mode === "tabpfn" ? t("notif_ai") : t("notif_obs");
    if (!isStandaloneBrowserMode()) {
      const res = await api("/api/nudge/test", { method: "POST" });
      if (res.sent) {
        toast(t("ping_sent", { lbl }));
        return;
      }
    }
    const r = await sendBrowserNotification(`Daily · Test-Impuls (${lbl})`, t("ping_body"), {
      requestPermission: true,
      tag: `daily-test-${Date.now()}`,
    });
    if (r.ok) {
      toast(t("ping_sent", { lbl }));
    } else if (r.reason === "ios_homescreen") {
      toast(t("ping_ios_homescreen"), { durationMs: 6500 });
    } else if (r.reason === "denied") {
      toast(t("ping_denied"), { durationMs: 6500 });
    } else {
      toast(t("ping_unavail"), { durationMs: 5000 });
    }
  });

  // ---- Tasks ("Offene Zettel") Event Bindings ----
  const tkPrioBtn = $("#tk-prio-btn");
  if (tkPrioBtn) {
    tkPrioBtn.addEventListener("click", () => {
      const next = tkPrioBtn.dataset.active === "1" ? "0" : "1";
      tkPrioBtn.dataset.active = next;
      tkPrioBtn.classList.toggle("active", next === "1");
    });
  }
  const tkForm = $("#task-quick-form");
  if (tkForm) {
    tkForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const titleInp = $("#tk-title");
      const title = (titleInp.value || "").trim();
      if (!title) return;
      const rawHab = ($("#tk-habit") && $("#tk-habit").value) || null;
      const habit_id = rawHab && rawHab !== "__new__" ? rawHab : null;
      const priority = tkPrioBtn && tkPrioBtn.dataset.active === "1" ? 1 : 0;
      const due_date = ($("#tk-due") && $("#tk-due").value) || "";
      const blocked_by_task_id = ($("#tk-blocker") && $("#tk-blocker").value) || null;
      const editingId = state.editingTaskId;
      try {
        if (editingId) {
          await api(`/api/tasks/${encodeURIComponent(editingId)}`, {
            method: "PATCH",
            body: JSON.stringify({ title, habit_id, priority, due_date, blocked_by_task_id }),
          });
        } else {
          await api("/api/tasks", {
            method: "POST",
            body: JSON.stringify({ title, habit_id, priority, due_date, blocked_by_task_id }),
          });
        }
        resetTaskQuickForm();
        await loadToday();
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
    });
    tkForm.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.editingTaskId) {
        e.preventDefault();
        resetTaskQuickForm();
        renderTasksPanel();
      }
    });
  }
  const tkEditCancelBtn = $("#tk-edit-cancel");
  if (tkEditCancelBtn) {
    tkEditCancelBtn.addEventListener("click", () => {
      resetTaskQuickForm();
      renderTasksPanel();
    });
  }
  const tkPanel = $("#tasks-panel");
  if (tkPanel) {
    tkPanel.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const sel = e.target.closest("[data-tk-select]");
      if (!sel) return;
      e.preventDefault();
      selectTaskForEdit(sel.dataset.tkSelect);
    });
    tkPanel.addEventListener("click", async (e) => {
      if (e.target.closest("#btn-clear-task-filter")) {
        state.taskFilterHabitId = null;
        renderTasksPanel();
        return;
      }
      const pillBtn = e.target.closest("[data-tk-pill]");
      if (pillBtn) {
        state.taskFilterHabitId = pillBtn.dataset.tkPill || null;
        if (state.filterQuery.trim()) {
          state.filterQuery = "";
          const sInp = $("#today-search");
          if (sInp) sInp.value = "";
          hideFilterAutocomplete("#today-search-ac");
          if (state.todayData) renderToday(state.todayData);
        } else {
          renderTasksPanel();
        }
        return;
      }
      if (e.target.closest("[data-tk-toggle-more]")) {
        state.showAllTasks = !state.showAllTasks;
        renderTasksPanel();
        return;
      }
      const filtHab = e.target.closest("[data-tk-filter-hab]");
      if (filtHab) {
        const hid = filtHab.dataset.tkFilterHab;
        state.taskFilterHabitId = state.taskFilterHabitId === hid ? null : hid;
        if (state.filterQuery.trim()) {
          state.filterQuery = "";
          const sInp = $("#today-search");
          if (sInp) sInp.value = "";
          hideFilterAutocomplete("#today-search-ac");
          if (state.todayData) renderToday(state.todayData);
        } else {
          renderTasksPanel();
        }
        return;
      }
      const compBtn = e.target.closest("[data-tk-complete]");
      if (compBtn) {
        if (compBtn.disabled) return;
        compBtn.disabled = true;
        const tid = compBtn.dataset.tkComplete;
        syncClockDayRollover();
        const occurred_at = `${state.day}T${localTimeHHMM(new Date())}:00`;
        try {
          const res = await api(`/api/tasks/${encodeURIComponent(tid)}/complete`, {
            method: "POST",
            body: JSON.stringify({ log_habit: true, occurred_at }),
          });
          const tk = res.task || {};
          if (tk.id) {
            state.tasks = (state.tasks || []).map((x) => (x.id === tk.id ? tk : x));
          }
          state.analysisBoard = null;
          state.logWindowKey = null;
          state.logWindowData = null;
          state.autoLogKey = null;
          state.autoLogData = null;
          const unlockedNames = (res.unlocked || []).map((x) => x.title).join(", ");
          const unlockSuffix = unlockedNames ? t("tk_unlocked_suffix", { names: unlockedNames }) : "";
          if (res.event && tk.habit_name) {
            toast(`${t("tk_done_logged_toast", { step: fmtNum(res.event.amount || 1), habit: tk.habit_name })}${unlockSuffix}`, { durationMs: unlockedNames ? 5200 : 3200 });
          } else {
            toast(`${t("tk_done_toast", { title: tk.title || "" })}${unlockSuffix}`, { durationMs: unlockedNames ? 5200 : 3000 });
          }
          await loadToday();
        } catch (err) {
          compBtn.disabled = false;
          toast(t("err_prefix", { msg: err.message }));
        }
        return;
      }
      const prereqBtn = e.target.closest("[data-tk-prereq-toggle]");
      if (prereqBtn) {
        const tid = prereqBtn.dataset.tkPrereqToggle;
        state.addingPrereqForTaskId = state.addingPrereqForTaskId === tid ? null : tid;
        renderTasksPanel();
        const inp = tkPanel.querySelector(".tk-prereq-inp");
        if (inp) inp.focus();
        return;
      }
      if (e.target.closest("[data-tk-prereq-cancel]")) {
        state.addingPrereqForTaskId = null;
        renderTasksPanel();
        return;
      }
      const prioBtn = e.target.closest("[data-tk-toggle-prio]");
      if (prioBtn) {
        const tid = prioBtn.dataset.tkTogglePrio;
        const cur = (state.tasks || []).find((x) => x.id === tid);
        if (!cur) return;
        const nextPrio = cur.priority ? 0 : 1;
        try {
          await api(`/api/tasks/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            body: JSON.stringify({ priority: nextPrio }),
          });
          if (state.editingTaskId === tid && tkPrioBtn) {
            tkPrioBtn.dataset.active = String(nextPrio);
            tkPrioBtn.classList.toggle("active", nextPrio === 1);
          }
          await loadToday();
        } catch (err) {
          toast(t("err_prefix", { msg: err.message }));
        }
        return;
      }
      const unblockBtn = e.target.closest("[data-tk-unblock]");
      if (unblockBtn) {
        const tid = unblockBtn.dataset.tkUnblock;
        try {
          await api(`/api/tasks/${encodeURIComponent(tid)}`, {
            method: "PATCH",
            body: JSON.stringify({ blocked_by_task_id: null }),
          });
          if (state.editingTaskId === tid && $("#tk-blocker")) {
            $("#tk-blocker").value = "";
          }
          await loadToday();
        } catch (err) {
          toast(t("err_prefix", { msg: err.message }));
        }
        return;
      }
      const reopenBtn = e.target.closest("[data-tk-reopen]");
      if (reopenBtn) {
        if (reopenBtn.disabled) return;
        reopenBtn.disabled = true;
        const tid = reopenBtn.dataset.tkReopen;
        syncClockDayRollover();
        try {
          const updatedTk = await api(`/api/tasks/${encodeURIComponent(tid)}/reopen`, { method: "POST" });
          if (updatedTk && updatedTk.id) {
            state.tasks = (state.tasks || []).map((x) => (x.id === updatedTk.id ? updatedTk : x));
          }
          state.analysisBoard = null;
          state.logWindowKey = null;
          state.logWindowData = null;
          state.autoLogKey = null;
          state.autoLogData = null;
          await loadToday();
        } catch (err) {
          reopenBtn.disabled = false;
          toast(t("err_prefix", { msg: err.message }));
        }
        return;
      }
      const delBtn = e.target.closest("[data-tk-del]");
      if (delBtn) {
        const tid = delBtn.dataset.tkDel;
        try {
          await api(`/api/tasks/${encodeURIComponent(tid)}`, { method: "DELETE" });
          await loadToday();
        } catch (err) {
          toast(t("err_prefix", { msg: err.message }));
        }
        return;
      }
      const selTitle = e.target.closest("[data-tk-select]");
      if (selTitle) {
        selectTaskForEdit(selTitle.dataset.tkSelect);
        return;
      }
      const rowMain = e.target.closest('.task-row[data-tk-editable="1"] .task-row-main');
      if (rowMain && !e.target.closest("button, input, select, a, form")) {
        const row = rowMain.closest(".task-row");
        if (row && row.dataset.taskId) selectTaskForEdit(row.dataset.taskId);
      }
    });
    tkPanel.addEventListener("submit", async (e) => {
      const pf = e.target.closest("[data-tk-prereq-form]");
      if (!pf) return;
      e.preventDefault();
      const parentId = pf.dataset.tkPrereqForm;
      const inp = pf.querySelector(".tk-prereq-inp");
      const title = (inp && inp.value || "").trim();
      if (!title) return;
      const parent = (state.tasks || []).find((x) => x.id === parentId);
      try {
        const created = await api("/api/tasks", {
          method: "POST",
          body: JSON.stringify({ title, habit_id: (parent && parent.habit_id) || null, priority: (parent && parent.priority) || 0 }),
        });
        await api(`/api/tasks/${encodeURIComponent(parentId)}`, {
          method: "PATCH",
          body: JSON.stringify({ blocked_by_task_id: created.id }),
        });
        state.addingPrereqForTaskId = null;
        await loadToday();
      } catch (err) {
        toast(t("err_prefix", { msg: err.message }));
      }
    });
  }

  setInterval(refreshActiveSessionBadges, 30 * 1000);
  if (isStandaloneBrowserMode()) {
    setInterval(evaluateBrowserNudges, 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        refreshActiveSessionBadges();
        evaluateBrowserNudges();
      }
    });
  }

  // Instant DE / EN language toggle (re-renders active view immediately without page reload)
  $("#btn-lang").addEventListener("click", async () => {
    if (!window.DailyI18n) return;
    window.DailyI18n.toggleLang();
    if (state.tab === "today") {
      $("#day-title-label").textContent = formatDayHeadline(state.day);
      if (state.todayData) renderToday(state.todayData);
    } else if (state.tab === "setup") {
      await loadSetup();
    } else if (state.tab === "analysis") {
      await loadAnalysis();
    }
  });

  // Global keyboard shortcuts (1/2/3 tabs, R retro check-in, M Momentaufnahme, ESC close modals)
  window.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select";
    if (e.key === "Escape") {
      if (state.editingDimId) {
        state.editingDimId = null;
        renderMoodModal();
        return;
      }
      closeRetroModal();
      closeCustomLog();
      closeEditEventModal();
      closeMoodModal();
      closeDeleteHabitModal();
      $("#legal-modal").classList.add("hidden");
      return;
    }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "1") setTab("today");
    if (e.key === "2") setTab("setup");
    if (e.key === "3") setTab("analysis");
    if (e.key.toLowerCase() === "r") {
      e.preventDefault();
      openRetroModal();
    }
    if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      openMoodModal();
    }
  });
}

capturePairingParams();
const pairedE2EE = window.DailyE2EE ? window.DailyE2EE.captureHashPairing() : null;
if (window.DailyI18n) window.DailyI18n.applyDom();
initTheme();
bindEvents();
updateSyncPill();
if ("serviceWorker" in navigator && (window.location.protocol === "http:" || window.location.protocol === "https:")) {
  const hadController = !!navigator.serviceWorker.controller;
  let _swReloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || _swReloaded) return;
    _swReloaded = true;
    window.location.reload();
  });
  navigator.serviceWorker
    .register("/sw.js")
    .then((reg) => {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    })
    .catch(() => {});
}
async function applyPairedE2EE(cfg) {
  if (!cfg) return;
  try {
    if (isStandaloneBrowserMode()) {
      await window.DailyE2EE.syncBrowserVault();
    } else {
      await api("/api/e2ee/config", { method: "PATCH", body: JSON.stringify(cfg) });
      await api("/api/e2ee/sync", { method: "POST" });
    }
    toast(t("paired_ok"));
  } catch (err) {
    toast(t("err_prefix", { msg: err.message || String(err) }), { durationMs: 7000 });
    const statusEl = $("#e2ee-status-line");
    if (statusEl) statusEl.innerHTML = `<strong class="neg">${esc(t("err_prefix", { msg: err.message || String(err) }))}</strong>`;
  }
}

window.addEventListener("hashchange", async () => {
  const nextPaired = window.DailyE2EE ? window.DailyE2EE.captureHashPairing() : null;
  if (!nextPaired) return;
  await applyPairedE2EE(nextPaired);
  if (state.tab === "today") await loadToday();
  else if (state.tab === "setup") await loadSetup();
  else if (state.tab === "analysis") await loadAnalysis();
});

(async () => {
  if (pairedE2EE) {
    await applyPairedE2EE(pairedE2EE);
  } else if (isStandaloneBrowserMode() && window.DailyE2EE && window.DailyE2EE.loadCfg().enabled) {
    window.DailyE2EE.syncBrowserVault()
      .then(() => {
        if (state.tab === "today") loadToday();
        else if (state.tab === "setup") loadSetup();
      })
      .catch((err) => {
        if (navigator.onLine) toast(t("err_prefix", { msg: err.message || String(err) }), { durationMs: 6000 });
      });
  }
  loadToday();
})();
