// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 Niklas Herlyn
/* Daily Standalone Browser Engine — 100% Local-First in Browser (localStorage, Zero Server, Zero Tracking).
 * Activates automatically on static hosts (e.g. daily.aethelburg.network / github.io) when no custom server URL is set.
 * Mirrors the FastAPI backend API surface so the exact same UI runs serverlessly on any phone or desktop.
 */
(function () {
  const DB_KEY = "daily_standalone_db_v1";
  const DEFAULT_DIMS = [
    { id: "stimmung", name: "Stimmung", low_label: "melancholisch", high_label: "leicht / gut", color: "#368470", scale_max: 5, sort_order: 0, archived: 0 },
    { id: "mental-fit", name: "Mental fit", low_label: "leer / neblig", high_label: "wach / klar", color: "#3d6b7d", scale_max: 5, sort_order: 1, archived: 0 },
    { id: "stress", name: "Stress", low_label: "entspannt", high_label: "unter Druck", color: "#c85a44", scale_max: 5, sort_order: 2, archived: 0 },
    { id: "anspannung", name: "Anspannung", low_label: "locker", high_label: "angespannt", color: "#b4783c", scale_max: 5, sort_order: 3, archived: 0 },
    { id: "antrieb", name: "Antrieb / Offenheit", low_label: "blockiert", high_label: "offen / bereit", color: "#6e68a8", scale_max: 5, sort_order: 4, archived: 0 },
    { id: "kraempfe", name: "Krämpfe", low_label: "keine", high_label: "stark", color: "#a85d73", scale_max: 5, sort_order: 5, archived: 0 },
  ];
  const DEFAULT_DIM_COLOR_MAP = Object.fromEntries(DEFAULT_DIMS.map((d) => [d.id, d.color]));
  function makeDefaultMoodGroups(dims) {
    const everyday = (dims || []).filter((d) => !d.archived && d.id !== "kraempfe").map((d) => d.id);
    return [
      { id: "alltag", name: "Alltag", dim_ids: everyday.length ? everyday : ["stimmung", "mental-fit", "stress", "anspannung", "antrieb"] },
      { id: "zyklus", name: "Zyklus", dim_ids: ["stimmung", "stress", "antrieb", "kraempfe"] },
    ];
  }

  function nowIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function todayStr() {
    return nowIso().slice(0, 10);
  }

  function shiftDayStr(iso, deltaDays) {
    const [y, m, d] = String(iso || todayStr()).slice(0, 10).split("-").map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    const p = (n) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  }

  function slugify(name) {
    return (
      String(name || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || `h-${Math.random().toString(36).slice(2, 8)}`
    );
  }

  function classifyWindow(iso) {
    const hr = Number(String(iso || "").slice(11, 13)) || 0;
    if (hr >= 5 && hr < 12) return "morning";
    if (hr >= 12 && hr < 17) return "afternoon";
    if (hr >= 17 && hr < 22) return "evening";
    return "night";
  }

  function extractNoteTags(note) {
    const out = new Set();
    if (!note) return out;
    const re = /(?:^|[^\w])#([a-zA-Z0-9äöüÄÖÜß_-]{2,24})/g;
    let m;
    while ((m = re.exec(String(note))) !== null) {
      out.add(m[1].toLowerCase());
    }
    return out;
  }

  function computeTagStats(db, limit = 24, daysWindow = 60) {
    const cutoff = daysWindow > 0 ? shiftDayStr(todayStr(), -(daysWindow - 1)) : "";
    const byDay = {};
    const lastSeen = {};
    for (const obj of [...(db.events || []), ...(db.snapshots || [])]) {
      if (obj.deleted_at || !obj.note) continue;
      const tags = extractNoteTags(obj.note);
      if (!tags.size) continue;
      const d = String(obj.occurred_at || "").slice(0, 10);
      if (d.length !== 10 || (cutoff && d < cutoff)) continue;
      byDay[d] ||= new Set();
      tags.forEach((t) => {
        byDay[d].add(t);
        if (!lastSeen[t] || d > lastSeen[t]) lastSeen[t] = d;
      });
    }
    const counts = {};
    for (const set of Object.values(byDay)) {
      for (const t of set) counts[t] = (counts[t] || 0) + 1;
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1] || (lastSeen[b[0]] || "").localeCompare(lastSeen[a[0]] || "") || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([tag, days]) => ({ tag, days, ai_active: days >= 2, last_day: lastSeen[tag] || "" }));
  }

  function loadDB() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed.state_dimensions) parsed.state_dimensions = DEFAULT_DIMS.map((d) => ({ ...d, created_at: nowIso() }));
        if (!parsed.snapshots) parsed.snapshots = [];
        if (!Array.isArray(parsed.tasks)) parsed.tasks = [];
        if (!parsed.settings) parsed.settings = { checkin_interval_hours: "3", notifications_enabled: "1", quiet_hours_start: "23", quiet_hours_end: "8", nudge_mode: "observed", followup_enabled: "1", task_nudges_enabled: "1" };
        if (parsed.settings.followup_enabled === undefined) parsed.settings.followup_enabled = "1";
        if (parsed.settings.task_nudges_enabled === undefined) parsed.settings.task_nudges_enabled = "1";
        if (!parsed.next_id) parsed.next_id = 100;
        // Backfill client_uuid & updated_at on any legacy local records so E2EE CRDT merge NEVER skips them
        let migrated = false;
        for (const ev of parsed.events || []) {
          if (!ev.client_uuid) {
            ev.client_uuid = `loc-bf-${ev.id || 0}-${Math.random().toString(36).slice(2, 9)}`;
            migrated = true;
          }
          if (!ev.updated_at) {
            ev.updated_at = ev.created_at || nowIso();
            migrated = true;
          }
        }
        for (const sn of parsed.snapshots || []) {
          if (!sn.client_uuid) {
            sn.client_uuid = `sn-bf-${sn.id || 0}-${Math.random().toString(36).slice(2, 9)}`;
            migrated = true;
          }
          if (!sn.updated_at) {
            sn.updated_at = sn.created_at || nowIso();
            migrated = true;
          }
        }
        for (const dm of parsed.state_dimensions || []) {
          if (!dm.color) {
            dm.color = DEFAULT_DIM_COLOR_MAP[dm.id] || "#3d6b7d";
            migrated = true;
          }
          if (!dm.scale_max || Number(dm.scale_max) < 2) {
            dm.scale_max = 5;
            migrated = true;
          }
          if (!dm.updated_at) {
            dm.updated_at = dm.created_at || nowIso();
            migrated = true;
          }
        }
        for (const h of parsed.habits || []) {
          if (!h.targets || typeof h.targets !== "object" || h.targets_json === undefined) {
            const norm = normalizeHabitTargets({
              targets: h.targets,
              targets_json: h.targets_json,
              target: h.target,
              target_period: h.target_period,
              kind: h.kind,
            });
            h.targets = norm.targets;
            h.targets_json = norm.targets_json;
            h.target = norm.target;
            h.target_period = norm.target_period;
            migrated = true;
          }
        }
        for (const ed of parsed.edges || []) {
          if (!ed.updated_at) {
            ed.updated_at = ed.created_at || nowIso();
            migrated = true;
          }
          if (ed.deleted_at === undefined) {
            ed.deleted_at = null;
            migrated = true;
          }
        }
        if (parsed.settings.mood_groups_seeded !== "1") {
          const tsMg = nowIso();
          if (!(parsed.state_dimensions || []).some((d) => d.id === "kraempfe")) {
            parsed.state_dimensions.push({ ...DEFAULT_DIMS[5], created_at: tsMg, updated_at: tsMg });
          }
          if (!parsed.settings.mood_groups) {
            parsed.settings.mood_groups = JSON.stringify(makeDefaultMoodGroups(parsed.state_dimensions));
          }
          if (!parsed.settings.active_mood_group) parsed.settings.active_mood_group = "alltag";
          if (!parsed.settings.mood_groups_updated_at) parsed.settings.mood_groups_updated_at = tsMg;
          parsed.settings.mood_groups_seeded = "1";
          migrated = true;
        }
        if (migrated) saveDB(parsed);
        if (Array.isArray(parsed.state_dimensions)) {
          parsed.state_dimensions.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
        }
        return parsed;
      }
    } catch {}
    const tsFresh = nowIso();
    const freshDims = DEFAULT_DIMS.map((d) => ({ ...d, created_at: tsFresh, updated_at: tsFresh }));
    const fresh = {
      version: 1,
      next_id: 1,
      habits: [],
      edges: [],
      events: [],
      snapshots: [],
      tasks: [],
      state_dimensions: freshDims,
      settings: {
        checkin_interval_hours: "3",
        notifications_enabled: "1",
        quiet_hours_start: "23",
        quiet_hours_end: "8",
        nudge_mode: "observed",
        routing_mode: "observed",
        followup_enabled: "1",
        task_nudges_enabled: "1",
        mood_groups: JSON.stringify(makeDefaultMoodGroups(freshDims)),
        active_mood_group: "alltag",
        mood_groups_updated_at: tsFresh,
        mood_groups_seeded: "1",
      },
    };
    saveDB(fresh);
    return fresh;
  }

  function saveDB(db) {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  }

  const PERIOD_ORDER = ["day", "24h", "week", "month"];

  function parseTargetsMap(raw) {
    if (raw == null) return {};
    let obj = raw;
    if (typeof raw === "string") {
      const s = raw.trim();
      if (!s) return {};
      try { obj = JSON.parse(s); } catch { return {}; }
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const clean = {};
    for (const per of PERIOD_ORDER) {
      if (obj[per] == null || obj[per] === "") continue;
      const num = Number(obj[per]);
      if (!Number.isFinite(num) || num < 0) continue;
      clean[per] = Math.round(num * 10000) / 10000;
    }
    return clean;
  }

  function normalizeHabitTargets({ targets, targets_json, target, target_period = "day", kind = "neutral" } = {}) {
    const cleanPeriod = PERIOD_ORDER.includes(target_period) ? target_period : "day";
    if (kind === "measure") {
      return { targets: {}, target: null, target_period: "day", targets_json: "{}" };
    }
    let cleanMap = {};
    if (targets !== undefined && targets !== null) {
      cleanMap = parseTargetsMap(targets);
    } else if (typeof targets_json === "string" && targets_json.trim() && targets_json.trim() !== "{}") {
      cleanMap = parseTargetsMap(targets_json);
    }
    if ((targets === undefined || targets === null) && !Object.keys(cleanMap).length && target != null && target !== "") {
      const num = Number(target);
      if (Number.isFinite(num) && num >= 0) {
        cleanMap[cleanPeriod] = Math.round(num * 10000) / 10000;
      }
    }
    const orderedKeys = PERIOD_ORDER.filter((p) => cleanMap[p] !== undefined);
    const primaryPeriod = orderedKeys.length ? orderedKeys[0] : cleanPeriod;
    const primaryTarget = orderedKeys.length ? cleanMap[primaryPeriod] : null;
    return {
      targets: cleanMap,
      target: primaryTarget,
      target_period: primaryPeriod,
      targets_json: JSON.stringify(cleanMap),
    };
  }

  function evalSingleStatus(kind, target, eff) {
    if (target == null || kind === "neutral" || kind === "measure") return "neutral";
    const t = Number(target);
    if (kind === "min") return eff >= t ? "met" : eff > 0 ? "in_progress" : "pending";
    if (eff > t) return "exceeded";
    if (t > 0 && eff >= t * 0.8) return "warning";
    return "within_limit";
  }

  function evalStatus(h, eff) {
    return evalSingleStatus(h.kind, h.target, eff);
  }

  function evalMultiGoal(h, effByPeriod) {
    const kind = h.kind || "neutral";
    const targets = {};
    if (kind !== "measure") {
      const rawMap = h.targets && typeof h.targets === "object" ? h.targets : parseTargetsMap(h.targets_json);
      if (Object.keys(rawMap).length) {
        for (const p of PERIOD_ORDER) {
          if (rawMap[p] != null) targets[p] = Number(rawMap[p]);
        }
      } else if (h.target != null) {
        const perFb = PERIOD_ORDER.includes(h.target_period) ? h.target_period : "day";
        targets[perFb] = Number(h.target);
      }
    }
    const fallbackPer = PERIOD_ORDER.includes(h.target_period) ? h.target_period : "day";
    const fallbackEff = Math.round(Number(effByPeriod[fallbackPer] ?? effByPeriod.day ?? 0) * 100) / 100;
    const orderedKeys = PERIOD_ORDER.filter((p) => targets[p] !== undefined);

    if (!orderedKeys.length || kind === "neutral" || kind === "measure") {
      return {
        targets,
        period_effectives: {},
        window_statuses: {},
        active_target_period: fallbackPer,
        active_target: null,
        period_effective: fallbackEff,
        status: "neutral",
      };
    }

    const period_effectives = {};
    const window_statuses = {};
    for (const p of orderedKeys) {
      const eVal = Math.round(Number(effByPeriod[p] ?? effByPeriod.day ?? 0) * 100) / 100;
      period_effectives[p] = eVal;
      window_statuses[p] = evalSingleStatus(kind, targets[p], eVal);
    }

    let bestP = orderedKeys[0];
    let overallStatus = window_statuses[bestP];

    if (kind === "max") {
      const sevRank = { exceeded: 3, warning: 2, within_limit: 1 };
      const scoreOf = (p) => {
        const st = window_statuses[p];
        const t = targets[p];
        const e = period_effectives[p];
        const ratio = t > 0 ? Math.max(0, e) / t : e > 0 ? Infinity : 0;
        return [sevRank[st] || 0, ratio, -PERIOD_ORDER.indexOf(p)];
      };
      bestP = orderedKeys[0];
      let bestScore = scoreOf(bestP);
      for (let i = 1; i < orderedKeys.length; i++) {
        const cand = orderedKeys[i];
        const sc = scoreOf(cand);
        if (
          sc[0] > bestScore[0] ||
          (sc[0] === bestScore[0] && sc[1] > bestScore[1]) ||
          (sc[0] === bestScore[0] && sc[1] === bestScore[1] && sc[2] > bestScore[2])
        ) {
          bestP = cand;
          bestScore = sc;
        }
      }
      overallStatus = window_statuses[bestP];
    } else {
      // kind === "min"
      const unmet = orderedKeys.filter((p) => window_statuses[p] !== "met");
      if (!unmet.length) {
        overallStatus = "met";
        bestP = orderedKeys[0];
      } else {
        overallStatus = orderedKeys.some((p) => period_effectives[p] > 0) ? "in_progress" : "pending";
        bestP = unmet[0];
      }
    }

    return {
      targets,
      period_effectives,
      window_statuses,
      active_target_period: bestP,
      active_target: targets[bestP],
      period_effective: period_effectives[bestP],
      status: overallStatus,
    };
  }

  function computeRollups(direct, habitsById, edges, maxDepth = 8) {
    const adj = {};
    for (const e of edges) {
      if (e.relation_type === "rollup") (adj[e.source_id] ||= []).push(e);
    }
    const routed = {};
    const contribMap = {};
    const contribVia = {};
    Object.keys(habitsById).forEach((hid) => {
      routed[hid] = 0;
      contribMap[hid] = {};
      contribVia[hid] = {};
    });

    function dfs(originId, curId, val, path, depth) {
      if (depth >= maxDepth || Math.abs(val) < 1e-9) return;
      for (const edge of adj[curId] || []) {
        const nxt = edge.target_id;
        if (path.has(nxt) || !habitsById[nxt]) continue;
        const w = Number(edge.weight);
        // Prevent double-negative sign reversals (- x - = +) conjuring phantom positive progress
        if (val < 0 && w < 0) continue;
        const delta = val * w;
        routed[nxt] = (routed[nxt] || 0) + delta;
        contribMap[nxt][originId] = (contribMap[nxt][originId] || 0) + delta;
        if (curId !== originId) {
          (contribVia[nxt][originId] ||= new Set()).add(habitsById[curId].name);
        }
        const nextPath = new Set(path);
        nextPath.add(nxt);
        dfs(originId, nxt, delta, nextPath, depth + 1);
      }
    }

    for (const [srcId, dval] of Object.entries(direct)) {
      if (Math.abs(dval) > 1e-9 && habitsById[srcId]) {
        dfs(srcId, srcId, dval, new Set([srcId]), 0);
      }
    }

    const contributors = {};
    for (const hid of Object.keys(habitsById)) {
      contributors[hid] = Object.entries(contribMap[hid] || {})
        .filter(([, d]) => Math.abs(d) > 1e-6)
        .map(([fromId, delta]) => ({
          from_id: fromId,
          from_name: habitsById[fromId].name,
          delta: Math.round(delta * 100) / 100,
          is_ai: false,
          via: Array.from(contribVia[hid]?.[fromId] || []).sort(),
        }))
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
      routed[hid] = Math.round((routed[hid] || 0) * 100) / 100;
    }
    return { routed, contributors };
  }

  function enrichEdges(db) {
    const byId = Object.fromEntries(db.habits.map((h) => [h.id, h]));
    return db.edges
      .filter((e) => !e.deleted_at && byId[e.source_id] && byId[e.target_id])
      .map((e) => ({
        ...e,
        source_name: byId[e.source_id].name,
        target_name: byId[e.target_id].name,
      }));
  }

  function enrichEvent(ev, byId) {
    const h = byId[ev.habit_id] || {};
    return {
      ...ev,
      habit_name: h.name || ev.habit_id,
      habit_unit: h.unit || "x",
      habit_kind: h.kind || "neutral",
      habit_color: h.color || "#2563eb",
    };
  }

  function computeHabitAffinities(activeIds, liveEvents, targetDay, daysWindow = 60, maxPerHabit = 6) {
    if (!activeIds || !activeIds.size || !liveEvents || !liveEvents.length) return {};
    const startIso = shiftDayStr(targetDay, -(Math.max(1, daysWindow) - 1));
    const observedDays = new Set();
    const daysByH = {};
    const eventCountByH = {};
    const timesByH = {};
    const dayTimesByH = {};
    const dayTimeline = {};

    for (const ev of liveEvents) {
      const hid = ev.habit_id;
      if (!activeIds.has(hid) || Number(ev.amount) <= 0) continue;
      const rawTs = String(ev.occurred_at || "");
      const ed = rawTs.slice(0, 10);
      if (ed.length !== 10 || ed < startIso || ed > targetDay) continue;
      observedDays.add(ed);
      (daysByH[hid] ||= new Set()).add(ed);
      eventCountByH[hid] = (eventCountByH[hid] || 0) + 1;
      if (rawTs.length >= 16) {
        const hh = parseInt(rawTs.slice(11, 13), 10);
        const mm = parseInt(rawTs.slice(14, 16), 10);
        if (Number.isFinite(hh) && Number.isFinite(mm)) {
          const mins = hh * 60 + mm;
          (timesByH[hid] ||= []).push(mins);
          dayTimesByH[hid] ||= {};
          (dayTimesByH[hid][ed] ||= []).push(mins);
          (dayTimeline[ed] ||= []).push([mins, hid]);
        }
      }
    }

    const nDays = observedDays.size;
    if (nDays < 4) return {};

    const afterDays = {};
    for (const [ed, items] of Object.entries(dayTimeline)) {
      if (items.length < 2) continue;
      items.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < items.length; i++) {
        const [tA, hA] = items[i];
        for (let j = i + 1; j < items.length; j++) {
          const [tB, hB] = items[j];
          const dt = tB - tA;
          if (dt > 180) break;
          if (dt >= 1 && hB !== hA) {
            afterDays[hA] ||= {};
            (afterDays[hA][hB] ||= new Set()).add(ed);
          }
        }
      }
    }

    const eligible = Array.from(activeIds).filter((hid) => (daysByH[hid] ? daysByH[hid].size : 0) >= 2);
    const medTimeByH = {};
    for (const hid of eligible) {
      const tsList = (timesByH[hid] || []).slice().sort((a, b) => a - b);
      medTimeByH[hid] = tsList.length ? tsList[Math.floor(tsList.length / 2)] : null;
    }
    const allObsArr = Array.from(observedDays);

    const out = {};
    for (const hA of eligible) {
      const dA = daysByH[hA];
      const nA = dA.size;
      const nonADays = allObsArr.filter((ed) => !dA.has(ed));
      const nWithoutA = nonADays.length;
      const medTA = medTimeByH[hA];
      const matches = [];
      const afterMapA = afterDays[hA] || {};
      for (const hB of eligible) {
        if (hB === hA) continue;
        const dB = daysByH[hB];
        const nB = dB.size;
        const seqCnt = afterMapA[hB] ? afterMapA[hB].size : 0;
        const seqRate = seqCnt / nA;
        const uni3h = Math.min(1.0, ((eventCountByH[hB] || 0) / nDays) * (3.0 / 12.0));
        let baseAfter = uni3h;
        if (nWithoutA >= 2 && medTA != null) {
          const dtB = dayTimesByH[hB] || {};
          let ctrlHits = 0;
          for (const ed of nonADays) {
            const arr = dtB[ed];
            if (arr && arr.some((tb) => tb - medTA >= 1 && tb - medTA <= 180)) ctrlHits++;
          }
          baseAfter = Math.max(ctrlHits / nWithoutA, uni3h * 0.5);
        }
        const seqLift = seqRate - baseAfter;
        if (seqCnt >= 2 && seqRate >= 0.35 && seqLift >= 0.25 && uni3h < 0.85) {
          matches.push({
            id: hB,
            kind: "after",
            score: Math.round(seqLift * (1 + 0.08 * Math.min(seqCnt, 6)) * 1000) / 1000,
            count: seqCnt,
            rate: Math.round(seqRate * 100) / 100,
          });
          continue;
        }
        if (nWithoutA >= 2) {
          let bothCnt = 0;
          dA.forEach((d) => { if (dB.has(d)) bothCnt++; });
          if (bothCnt >= 2) {
            const pWith = bothCnt / nA;
            const pWithout = (nB - bothCnt) / nWithoutA;
            const dayLift = pWith - pWithout;
            if (pWith >= 0.45 && dayLift >= 0.25) {
              matches.push({
                id: hB,
                kind: "together",
                score: Math.round(dayLift * 0.85 * (1 + 0.05 * Math.min(bothCnt, 6)) * 1000) / 1000,
                count: bothCnt,
                rate: Math.round(pWith * 100) / 100,
              });
            }
          }
        }
      }
      if (matches.length) {
        matches.sort((a, b) => b.score - a.score || b.count - a.count || a.id.localeCompare(b.id));
        out[hA] = matches.slice(0, maxPerHabit);
      }
    }
    return out;
  }

  function computeToday(db, targetDay) {
    const day = targetDay || todayStr();
    const allHabits = [...db.habits].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    const activeHabits = allHabits.filter((h) => !h.archived);
    const byId = Object.fromEntries(allHabits.map((h) => [h.id, h]));
    const activeIds = new Set(activeHabits.map((h) => h.id));
    const edges = enrichEdges(db);
    const liveEvents = db.events.filter((ev) => !ev.deleted_at);

    const lastUsed = {};
    const lastValAt = {};
    const lastValByH = {};
    for (const ev of liveEvents) {
      const amt = Number(ev.amount);
      if (!lastValAt[ev.habit_id] || ev.occurred_at >= lastValAt[ev.habit_id]) {
        lastValAt[ev.habit_id] = ev.occurred_at;
        lastValByH[ev.habit_id] = Math.round(amt * 100) / 100;
      }
      if (amt > 0 && (!lastUsed[ev.habit_id] || ev.occurred_at > lastUsed[ev.habit_id])) {
        lastUsed[ev.habit_id] = ev.occurred_at;
      }
    }

    const dayEvents = liveEvents
      .filter((ev) => ev.occurred_at.slice(0, 10) === day)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id)
      .map((ev) => enrichEvent(ev, byId));

    const direct = {};
    const counts = {};
    allHabits.forEach((h) => { direct[h.id] = 0; counts[h.id] = 0; });
    for (const ev of dayEvents) {
      if (direct[ev.habit_id] != null) {
        direct[ev.habit_id] += Number(ev.amount);
        counts[ev.habit_id] += 1;
      }
    }
    for (const h of allHabits) {
      if (h.kind === "measure" && counts[h.id] > 0) {
        direct[h.id] = Math.round((direct[h.id] / counts[h.id]) * 100) / 100;
      }
    }

    const { routed, contributors } = computeRollups(direct, byId, edges);

    // Period rollups (rolling 24h / 7-day / 30-day windows) for habits with any non-daily target window
    const h24EffMap = {};
    const weekEffMap = {};
    const monthEffMap = {};
    const hasNonDaily = activeHabits.some(
      (h) =>
        (h.target_period || "day") !== "day" ||
        Object.keys(h.targets || {}).some((k) => k !== "day")
    );
    if (hasNonDaily) {
      const [yy, mm, dd] = day.split("-").map(Number);
      const p2 = (n) => String(n).padStart(2, "0");
      const toIso = (dt) => `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`;
      const toIsoSec = (dt) => `${toIso(dt)}T${p2(dt.getHours())}:${p2(dt.getMinutes())}:${p2(dt.getSeconds())}`;
      const isToday = day === todayStr();
      const nowMs = Date.now();
      const h24Start = isToday ? toIsoSec(new Date(nowMs - 24 * 3600000)) : null;
      const wStartTs = isToday ? toIsoSec(new Date(nowMs - 7 * 24 * 3600000)) : null;
      const mStartTs = isToday ? toIsoSec(new Date(nowMs - 30 * 24 * 3600000)) : null;
      const wStart = toIso(new Date(yy, mm - 1, dd - 6));
      const wEnd = day;
      const mStart = toIso(new Date(yy, mm - 1, dd - 29));
      const mEnd = day;

      const h24Dir = {};
      const h24Cnt = {};
      const wDir = {};
      const wCnt = {};
      const mDir = {};
      const mCnt = {};
      allHabits.forEach((h) => { h24Dir[h.id] = 0; h24Cnt[h.id] = 0; wDir[h.id] = 0; wCnt[h.id] = 0; mDir[h.id] = 0; mCnt[h.id] = 0; });
      for (const ev of liveEvents) {
        if (wDir[ev.habit_id] == null) continue;
        const rawTs = String(ev.occurred_at || "");
        const ed = rawTs.slice(0, 10);
        const ts19 = rawTs.length >= 19 ? rawTs.slice(0, 19) : rawTs.length === 16 ? `${rawTs}:00` : rawTs;
        const amt = Number(ev.amount);
        if (h24Start && ts19 >= h24Start && ed <= day) { h24Dir[ev.habit_id] += amt; h24Cnt[ev.habit_id] += 1; }
        if ((wStartTs && ts19 >= wStartTs && ed <= day) || (!wStartTs && ed >= wStart && ed <= wEnd)) {
          wDir[ev.habit_id] += amt; wCnt[ev.habit_id] += 1;
        }
        if ((mStartTs && ts19 >= mStartTs && ed <= day) || (!mStartTs && ed >= mStart && ed <= mEnd)) {
          mDir[ev.habit_id] += amt; mCnt[ev.habit_id] += 1;
        }
      }
      for (const h of allHabits) {
        if (h.kind === "measure") {
          if (h24Cnt[h.id] > 0) h24Dir[h.id] = Math.round((h24Dir[h.id] / h24Cnt[h.id]) * 100) / 100;
          if (wCnt[h.id] > 0) wDir[h.id] = Math.round((wDir[h.id] / wCnt[h.id]) * 100) / 100;
          if (mCnt[h.id] > 0) mDir[h.id] = Math.round((mDir[h.id] / mCnt[h.id]) * 100) / 100;
        }
      }
      const h24Routed = h24Start ? computeRollups(h24Dir, byId, edges).routed : {};
      const wRouted = computeRollups(wDir, byId, edges).routed;
      const mRouted = computeRollups(mDir, byId, edges).routed;
      for (const h of activeHabits) {
        if (h24Start) h24EffMap[h.id] = Math.round((h24Dir[h.id] + (h24Routed[h.id] || 0)) * 100) / 100;
        weekEffMap[h.id] = Math.round((wDir[h.id] + (wRouted[h.id] || 0)) * 100) / 100;
        monthEffMap[h.id] = Math.round((mDir[h.id] + (mRouted[h.id] || 0)) * 100) / 100;
      }
    }

    const outMap = {};
    for (const e of edges) {
      if (e.relation_type === "rollup" && activeIds.has(e.target_id)) {
        (outMap[e.source_id] ||= []).push({
          id: e.id,
          target_id: e.target_id,
          target_name: e.target_name,
          weight: e.weight,
          is_ai: false,
        });
      }
    }

    // Fast cadence & current time-of-day fit signals for Smart ("Jetzt") Today sorting
    const [tY, tM, tD] = day.split("-").map(Number);
    const targetDayMs = Date.UTC(tY, tM - 1, tD);
    const nowHrCur = new Date().getHours();
    const dayDiff = (aIso, bIso) => {
      const [ay, am, ad] = aIso.split("-").map(Number);
      const [by, bm, bd] = bIso.split("-").map(Number);
      return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
    };
    const histDaysByH = {};
    const histHoursByH = {};
    const histTotalByH = {};
    for (const ev of liveEvents) {
      if (Number(ev.amount) <= 0 || !activeIds.has(ev.habit_id)) continue;
      const ts = String(ev.occurred_at || "");
      if (ts.length < 13) continue;
      (histDaysByH[ev.habit_id] ||= new Set()).add(ts.slice(0, 10));
      const hh = parseInt(ts.slice(11, 13), 10);
      if (hh >= 0 && hh <= 23) {
        (histHoursByH[ev.habit_id] ||= new Array(24).fill(0))[hh] += 1;
      }
      histTotalByH[ev.habit_id] = (histTotalByH[ev.habit_id] || 0) + 1;
    }

    const cards = activeHabits.map((h) => {
      const dVal = Math.round((direct[h.id] || 0) * 100) / 100;
      const rVal = Math.round((routed[h.id] || 0) * 100) / 100;
      const eff = Math.round((dVal + rVal) * 100) / 100;
      const per = h.target_period || "day";
      const effByPeriod = {
        day: eff,
        "24h": h24EffMap[h.id] != null ? h24EffMap[h.id] : eff,
        week: weekEffMap[h.id] != null ? weekEffMap[h.id] : eff,
        month: monthEffMap[h.id] != null ? monthEffMap[h.id] : eff,
      };
      const goalEval = evalMultiGoal(h, effByPeriod);
      const pEff = goalEval.period_effective;

      const sortedDays = Array.from(histDaysByH[h.id] || []).sort();
      let daysSinceLast = null;
      let medianInterval = null;
      if (sortedDays.length) {
        const pastOrToday = sortedDays.filter((d) => d <= day);
        const refLast = pastOrToday.length ? pastOrToday[pastOrToday.length - 1] : sortedDays[sortedDays.length - 1];
        daysSinceLast = Math.max(0, dayDiff(refLast, day));
        if (sortedDays.length >= 2) {
          const gaps = [];
          for (let i = 1; i < sortedDays.length; i++) gaps.push(dayDiff(sortedDays[i - 1], sortedDays[i]));
          gaps.sort((a, b) => a - b);
          const mid = Math.floor(gaps.length / 2);
          medianInterval = gaps.length % 2 === 1 ? gaps[mid] : Math.round(((gaps[mid - 1] + gaps[mid]) / 2) * 100) / 100;
        }
      }
      let daysSinceCreated = 0;
      const cStr = String(h.created_at || "");
      if (cStr.length >= 10) {
        const [cy, cm, cd] = cStr.slice(0, 10).split("-").map(Number);
        if (cy && cm && cd) daysSinceCreated = Math.max(0, Math.round((targetDayMs - Date.UTC(cy, cm - 1, cd)) / 86400000));
      }
      let hourFit = 0;
      const hHist = histHoursByH[h.id];
      if (hHist) {
        const sm = hHist.map((_, hr) =>
          hHist[hr] +
          0.65 * (hHist[(hr + 23) % 24] + hHist[(hr + 1) % 24]) +
          0.3 * (hHist[(hr + 22) % 24] + hHist[(hr + 2) % 24])
        );
        const mxS = Math.max(...sm);
        if (mxS > 0) hourFit = Math.round((sm[nowHrCur] / mxS) * 1000) / 1000;
      }

      return {
        ...h,
        target_period: per,
        targets: goalEval.targets,
        active_target_period: goalEval.active_target_period,
        active_target: goalEval.active_target,
        period_effectives: goalEval.period_effectives,
        window_statuses: goalEval.window_statuses,
        direct: dVal,
        routed: rVal,
        effective: eff,
        period_effective: pEff,
        event_count: counts[h.id] || 0,
        total_events: histTotalByH[h.id] || 0,
        days_since_last: daysSinceLast,
        median_interval_days: medianInterval,
        days_since_created: daysSinceCreated,
        hour_fit: hourFit,
        last_used_at: lastUsed[h.id] || null,
        last_value: lastValByH[h.id] !== undefined ? lastValByH[h.id] : null,
        status: goalEval.status,
        contributors: contributors[h.id] || [],
        routes_to: outMap[h.id] || [],
      };
    });

    const daySnaps = db.snapshots
      .filter((s) => !s.deleted_at && s.occurred_at.slice(0, 10) === day)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));

    return {
      day,
      routing_mode: "observed",
      active_edges: edges.filter((e) => e.relation_type === "rollup" && activeIds.has(e.source_id) && activeIds.has(e.target_id)),
      affinities: computeHabitAffinities(activeIds, liveEvents, day),
      habits: cards,
      events: dayEvents,
      snapshots: daySnaps,
      state_dimensions: db.state_dimensions.filter((d) => !d.archived),
    };
  }

  function computeLocalPatterns(db, dayStr) {
    const day = (dayStr || todayStr()).slice(0, 10);
    const activeHabits = db.habits.filter((h) => !h.archived);
    const byId = Object.fromEntries(activeHabits.map((h) => [h.id, h]));
    const activeIds = new Set(activeHabits.map((h) => h.id));
    const liveEvents = db.events.filter((ev) => !ev.deleted_at);
    const manualRollups = new Set(
      db.edges
        .filter((e) => e.relation_type === "rollup")
        .map((e) => `${e.source_id}=>${e.target_id}`)
    );
    const affs = computeHabitAffinities(activeIds, liveEvents, day);
    const candidates = [];
    for (const [srcId, list] of Object.entries(affs)) {
      if (!byId[srcId]) continue;
      for (const m of list || []) {
        if (m.kind !== "after" || Number(m.count || 0) < 2 || Number(m.score || 0) < 0.35) continue;
        if (!byId[m.id] || manualRollups.has(`${srcId}=>${m.id}`)) continue;
        candidates.push({
          id: null,
          source_id: srcId,
          target_id: m.id,
          source_name: byId[srcId].name,
          target_name: byId[m.id].name,
          relation_type: "pattern",
          weight: Math.round(Number(m.score || 0) * 100) / 100,
          delta: Math.round(Number(m.score || 0) * 100) / 100,
          context_window: "any",
          is_ai: true,
          prior_weight: null,
          ai_window: "any",
        });
      }
    }
    candidates.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
    const perSrc = {};
    const picked = [];
    for (const c of candidates) {
      if (picked.length >= 8) break;
      if ((perSrc[c.source_id] || 0) >= 2) continue;
      perSrc[c.source_id] = (perSrc[c.source_id] || 0) + 1;
      picked.push(c);
    }
    return {
      day,
      engine: "local",
      engine_label: "Lokal",
      patterns: picked,
    };
  }

  function computeAnalysis(db) {
    const allHabits = [...db.habits].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    const activeHabits = allHabits.filter((h) => !h.archived);
    const byId = Object.fromEntries(allHabits.map((h) => [h.id, h]));
    const activeById = Object.fromEntries(activeHabits.map((h) => [h.id, h]));
    const edges = enrichEdges(db);
    const liveEvents = db.events.filter((ev) => !ev.deleted_at);

    const byDayDirect = {};
    const byDayCounts = {};
    const byDayWindows = {};
    for (const ev of liveEvents) {
      if (!byId[ev.habit_id]) continue;
      const dStr = ev.occurred_at.slice(0, 10);
      byDayDirect[dStr] ||= {};
      byDayCounts[dStr] ||= {};
      byDayDirect[dStr][ev.habit_id] = (byDayDirect[dStr][ev.habit_id] || 0) + Number(ev.amount);
      byDayCounts[dStr][ev.habit_id] = (byDayCounts[dStr][ev.habit_id] || 0) + 1;
      if (Number(ev.amount) > 0) {
        byDayWindows[dStr] ||= {};
        (byDayWindows[dStr][ev.habit_id] ||= new Set()).add("any");
        byDayWindows[dStr][ev.habit_id].add(classifyWindow(ev.occurred_at));
      }
    }

    const observedDays = Object.keys(byDayDirect).sort();
    const byDayEff = {};
    for (const dStr of observedDays) {
      const direct = {};
      allHabits.forEach((h) => {
        const rawV = byDayDirect[dStr][h.id] || 0;
        const cnt = (byDayCounts[dStr] && byDayCounts[dStr][h.id]) || 0;
        direct[h.id] = h.kind === "measure" && cnt > 0 ? Math.round((rawV / cnt) * 100) / 100 : rawV;
      });
      const { routed } = computeRollups(direct, byId, edges);
      byDayEff[dStr] = {};
      allHabits.forEach((h) => {
        byDayEff[dStr][h.id] = Math.round((direct[h.id] + (routed[h.id] || 0)) * 100) / 100;
      });
    }

    // Last 7 days matrix
    const now = new Date();
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const p = (n) => String(n).padStart(2, "0");
      last7.push(`${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`);
    }
    const weekMatrix = activeHabits.map((h) => ({
      habit_id: h.id,
      name: h.name,
      kind: h.kind,
      target: h.target,
      unit: h.unit,
      color: h.color,
      days: last7.map((dStr) => {
        const eff = (byDayEff[dStr] && byDayEff[dStr][h.id]) || 0;
        return { day: dStr, effective: eff, status: evalStatus(h, eff) };
      }),
    }));

    // 24h Rhythms + local browser tomorrow forecast (multi-modal peaks: up to 3, >= 3h apart)
    const extractPeaks24 = (scores, rawVals = null, minSep = 3, relThresh = 0.52, minAbs = 0.14, maxPeaks = 3) => {
      const top = Math.max(...scores);
      if (top < minAbs) return [];
      const cut = Math.max(minAbs, top * relThresh);
      const cands = [];
      for (let hr = 0; hr < 24; hr++) {
        if (rawVals && rawVals[hr] <= 0) continue;
        const v = scores[hr];
        if (v < cut) continue;
        const pv = scores[(hr + 23) % 24], nv = scores[(hr + 1) % 24];
        if (v >= pv && v >= nv && (v > pv || v > nv || v === top)) cands.push([v, hr]);
      }
      cands.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      const picked = [];
      for (const [, hr] of cands) {
        if (picked.every((p) => Math.min((hr - p + 24) % 24, (p - hr + 24) % 24) >= minSep)) {
          picked.push(hr);
          if (picked.length >= maxPeaks) break;
        }
      }
      return picked.sort((a, b) => a - b);
    };
    const rhythms = [];
    const tomorrow = {};
    for (const h of activeHabits) {
      const hist = new Array(24).fill(0);
      const minsByHr = {};
      for (const ev of liveEvents) {
        if (ev.habit_id === h.id && Number(ev.amount) > 0) {
          const hr = Number(ev.occurred_at.slice(11, 13)) || 0;
          const mn = Number(ev.occurred_at.slice(14, 16)) || 0;
          hist[hr] += 1;
          (minsByHr[hr] ||= []).push(mn);
        }
      }
      const total = hist.reduce((a, b) => a + b, 0);
      const pad = (n) => String(n).padStart(2, "0");
      let peakHr = null;
      let peakMin = 0;
      let peakHours = [];
      let peakTimes = [];
      if (total >= 1) {
        const scores = hist.map((_, hr) => hist[hr] + 0.35 * hist[(hr + 23) % 24] + 0.35 * hist[(hr + 1) % 24]);
        peakHours = extractPeaks24(scores, hist, 3, 0.52, 0.5, 3);
        if (!peakHours.length) {
          let best = -1;
          for (let hr = 0; hr < 24; hr++) {
            if (hist[hr] > 0 && scores[hr] > best) { best = scores[hr]; peakHours = [hr]; }
          }
        }
        peakHr = peakHours.reduce((best, hr) => (scores[hr] > scores[best] ? hr : best), peakHours[0]);
        peakTimes = peakHours.map((hr) => {
          const ms = minsByHr[hr];
          const mm = ms ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : 0;
          return `${pad(hr)}:${pad(mm)}`;
        });
        if (minsByHr[peakHr]) {
          peakMin = Math.round(minsByHr[peakHr].reduce((a, b) => a + b, 0) / minsByHr[peakHr].length);
        }
      }
      rhythms.push({
        habit_id: h.id,
        habit_name: h.name,
        kind: h.kind,
        color: h.color,
        total_events: total,
        hours: hist,
        peak_hour: peakHr,
        peak_time: peakHr != null ? `${pad(peakHr)}:${pad(peakMin)}` : null,
        peak_hours: peakHours,
        peak_times: peakTimes,
        nudge_enabled: !!h.nudge_enabled,
      });

      // Rolling next-24h browser forecast: hr >= nowHr => later today (damped if already satisfied today); hr < nowHr => tomorrow
      const nowHrCur = now.getHours();
      const todayIsoNow = todayStr();
      const todayDoneCount = liveEvents.filter((ev) => ev.habit_id === h.id && Number(ev.amount) > 0 && ev.occurred_at.slice(0, 10) === todayIsoNow).length;
      const activeDaysForH = new Set(liveEvents.filter((ev) => ev.habit_id === h.id && Number(ev.amount) > 0).map((ev) => ev.occurred_at.slice(0, 10))).size;
      const avgDailyFreq = activeDaysForH > 0 ? total / activeDaysForH : 1;
      const todayDamp = todayDoneCount >= Math.max(1, avgDailyFreq) ? 0.45 : 1.0;

      const smooth = hist.map((_, hr) => 0.15 + hist[hr] + 0.45 * hist[(hr + 23) % 24] + 0.45 * hist[(hr + 1) % 24]);
      const smMax = Math.max(1, ...smooth);
      const scopes24 = Array.from({ length: 24 }, (_, hr) => (hr >= nowHrCur ? "today" : "tomorrow"));
      const probs = total > 0
        ? smooth.map((v, hr) => {
            const baseP = v / (smMax * 1.15);
            const adj = hr >= nowHrCur ? baseP * todayDamp : baseP;
            return Math.round(Math.max(0.03, Math.min(0.95, adj)) * 1000) / 1000;
          })
        : new Array(24).fill(0.05);
      const aiPeak = total > 0 ? probs.indexOf(Math.max(...probs)) : null;
      const aiPeakHrs = total > 0 ? extractPeaks24(probs, null, 3, 0.58, 0.14, 3) : [];
      if (aiPeak != null && !aiPeakHrs.length) aiPeakHrs.push(aiPeak);
      tomorrow[h.id] = {
        habit_id: h.id,
        now_hour: nowHrCur,
        ai_hours: probs,
        ai_scopes: scopes24,
        ai_peak_hour: aiPeak,
        ai_peak_time: aiPeak != null ? `${pad(aiPeak)}:00` : null,
        ai_peaks: aiPeakHrs.map((hr) => ({
          hour: hr,
          time: `${pad(hr)}:00`,
          prob: probs[hr],
          pct: Math.round(probs[hr] * 100),
          scope: scopes24[hr],
        })),
      };
    }

    // Hypotheses & simple calibration
    function evalPair(srcId, dstId, win, expSign, note = "", edgeId = null) {
      const wVals = [];
      const woVals = [];
      const dstIsMeasure = activeById[dstId] && activeById[dstId].kind === "measure";
      for (const dStr of observedDays) {
        if (dstIsMeasure && !((byDayCounts[dStr] && byDayCounts[dStr][dstId]) > 0)) continue;
        const hasSrc = !!(byDayWindows[dStr] && byDayWindows[dStr][srcId] && byDayWindows[dStr][srcId].has(win));
        const val = (byDayEff[dStr] && byDayEff[dStr][dstId]) || 0;
        (hasSrc ? wVals : woVals).push(val);
      }
      const avgW = wVals.length ? Math.round((wVals.reduce((a, b) => a + b, 0) / wVals.length) * 100) / 100 : null;
      const avgWo = woVals.length ? Math.round((woVals.reduce((a, b) => a + b, 0) / woVals.length) * 100) / 100 : null;
      const delta = avgW != null && avgWo != null ? Math.round((avgW - avgWo) * 100) / 100 : null;
      let verdict = "collecting";
      if (wVals.length >= 2 && woVals.length >= 2 && delta != null) {
        if (Math.abs(delta) < 0.15) verdict = "neutral";
        else if (expSign == null || Math.abs(expSign) < 1e-6) verdict = delta > 0 ? "positive" : "negative";
        else verdict = delta * expSign > 0 ? "confirmed" : "surprising";
      }
      return {
        edge_id: edgeId,
        source_id: srcId,
        source_name: activeById[srcId].name,
        target_id: dstId,
        target_name: activeById[dstId].name,
        context_window: win,
        expected_weight: expSign,
        note,
        days_with: wVals.length,
        days_without: woVals.length,
        avg_with: avgW,
        avg_without: avgWo,
        delta,
        verdict,
      };
    }

    const hyps = [];
    const rollupPairs = new Set();
    const hypPairs = new Set();
    for (const e of edges) {
      if (!activeById[e.source_id] || !activeById[e.target_id]) continue;
      if (e.relation_type === "rollup") rollupPairs.add(`${e.source_id}::${e.target_id}`);
      if (e.relation_type === "hypothesis") {
        hypPairs.add(`${e.source_id}::${e.target_id}::${e.context_window}`);
        hyps.push(evalPair(e.source_id, e.target_id, e.context_window, Number(e.weight), e.note || "", e.id));
      }
    }

    const discovered = [];
    if (observedDays.length >= 3) {
      for (const s of activeHabits) {
        for (const t of activeHabits) {
          if (s.id === t.id || rollupPairs.has(`${s.id}::${t.id}`) || hypPairs.has(`${s.id}::${t.id}::any`)) continue;
          const r = evalPair(s.id, t.id, "any", null);
          if ((r.verdict === "positive" || r.verdict === "negative") && Math.abs(r.delta || 0) >= 0.35) {
            discovered.push(r);
          }
        }
      }
      discovered.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    }

    const calibration = [];
    const errs = [];
    for (const h of activeHabits) {
      const vals = observedDays.map((d) => (byDayEff[d] && byDayEff[d][h.id]) || 0);
      const actual = vals.length ? vals[vals.length - 1] : 0;
      const pred = vals.length > 1 ? Math.round((vals.slice(0, -1).reduce((a, b) => a + b, 0) / (vals.length - 1)) * 100) / 100 : (h.target ? h.target * 0.5 : 0);
      const err = Math.round(Math.abs(pred - actual) * 100) / 100;
      if (vals.length) errs.push(err);
      calibration.push({
        habit_id: h.id,
        habit_name: h.name,
        color: h.color,
        ai_predicted: pred,
        actual,
        error: err,
      });
    }

    // Multi-Scale Befinden Curves (24h Today + 14 Days + 8 Weeks) with Browser Liquid Relaxation ODE ("Uhrwerk")
    const pad2 = (n) => String(n).padStart(2, "0");
    const fmtIso = (dt) => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    const isoWeekNum = (dt) => {
      const tmp = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
      const dayNum = tmp.getUTCDay() || 7;
      tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
      return Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
    };

    const curveDates = [];
    for (let i = 13; i >= -1; i--) {
      curveDates.push(fmtIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));
    }
    const todayIsoLocal = fmtIso(now);
    const todayMidnightHr = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0).getTime() / 3600000;
    const h24Offsets = Array.from({ length: 49 }, (_, i) => i * 0.5);
    const h24TimesHr = h24Offsets.map((off) => todayMidnightHr + off);

    const habitIdsList = activeHabits.map((h) => h.id);
    const hidToCol = Object.fromEntries(habitIdsList.map((id, idx) => [id, idx]));
    const parsedEvs = [];
    for (const ev of liveEvents) {
      if (hidToCol[ev.habit_id] == null || Number(ev.amount) <= 0) continue;
      const ms = new Date(ev.occurred_at).getTime();
      if (Number.isNaN(ms)) continue;
      const hObj = activeById[ev.habit_id];
      parsedEvs.push({
        tHr: ms / 3600000,
        col: hidToCol[ev.habit_id],
        hid: ev.habit_id,
        amt: Number(ev.amount),
        iso: ev.occurred_at,
        name: hObj.name,
        color: hObj.color,
      });
    }
    parsedEvs.sort((a, b) => a.tHr - b.tHr);

    const todayHabitTicks = parsedEvs
      .filter((e) => e.iso.slice(0, 10) === todayIsoLocal)
      .map((e) => ({
        hour: Math.round((e.tHr - todayMidnightHr) * 100) / 100,
        time: e.iso.slice(11, 16),
        habit_id: e.hid,
        habit_name: e.name,
        color: e.color,
        amount: Math.round(e.amt * 100) / 100,
      }));

    function buildPhiJS(qHours, tauH) {
      const p = 1 + habitIdsList.length;
      const maxDt = tauH * 5.0;
      return qHours.map((tq) => {
        const row = new Array(p).fill(0);
        row[0] = 1.0;
        for (const ev of parsedEvs) {
          const dt = tq - ev.tHr;
          if (dt < 0) break;
          if (dt <= maxDt) row[1 + ev.col] += ev.amt * Math.exp(-dt / tauH);
        }
        return row;
      });
    }

    function solveLinSys(mat, rhs) {
      const n = rhs.length;
      const M = mat.map((r, i) => [...r, rhs[i]]);
      for (let col = 0; col < n; col++) {
        let piv = col;
        for (let r = col + 1; r < n; r++) {
          if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
        }
        if (Math.abs(M[piv][col]) < 1e-10) return null;
        if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
        const div = M[col][col];
        for (let j = col; j <= n; j++) M[col][j] /= div;
        for (let r = 0; r < n; r++) {
          if (r === col) continue;
          const fac = M[r][col];
          for (let j = col; j <= n; j++) M[r][j] -= fac * M[col][j];
        }
      }
      return M.map((r) => r[n]);
    }

    function fitLiquidOdeJS(dimSnaps) {
      const p = 1 + habitIdsList.length;
      const theta0 = new Array(p).fill(0);
      if (!dimSnaps.length) return { tau: 6.0, theta: theta0 };
      const ys = dimSnaps.map((s) => s.val);
      const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
      theta0[0] = meanY;
      if (dimSnaps.length < 2) return { tau: 6.0, theta: theta0 };

      const qTimes = dimSnaps.map((s) => s.tHr);
      let bestTau = 6.0;
      let bestTheta = theta0;
      let bestErr = Infinity;
      const lam = 1.8;

      for (const tauCand of [2.0, 6.0, 18.0, 48.0]) {
        const Phi = buildPhiJS(qTimes, tauCand);
        const A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => (i === j && i > 0 ? lam : 0)));
        const b = new Array(p).fill(0);
        for (let k = 0; k < Phi.length; k++) {
          const row = Phi[k];
          for (let i = 0; i < p; i++) {
            b[i] += row[i] * ys[k];
            for (let j = 0; j < p; j++) A[i][j] += row[i] * row[j];
          }
        }
        const th = solveLinSys(A, b);
        if (!th) continue;
        let mse = 0;
        for (let k = 0; k < Phi.length; k++) {
          let pred = 0;
          for (let i = 0; i < p; i++) pred += Phi[k][i] * th[i];
          mse += Math.pow(ys[k] - pred, 2);
        }
        mse /= Phi.length;
        if (mse < bestErr) {
          bestErr = mse;
          bestTau = tauCand;
          bestTheta = th;
        }
      }
      return { tau: bestTau, theta: bestTheta };
    }

    function evalOdeJS(qHours, tauH, theta, scaleMax = 5) {
      const Phi = buildPhiJS(qHours, tauH);
      return Phi.map((row) => {
        let v = 0;
        for (let i = 0; i < theta.length; i++) v += row[i] * theta[i];
        return Math.round(Math.max(1, Math.min(scaleMax, v)) * 100) / 100;
      });
    }

    const d14EvalHours = curveDates.map((dStr) => {
      const [yy, mm, dd] = dStr.split("-").map(Number);
      return new Date(yy, mm - 1, dd, 18, 0, 0).getTime() / 3600000;
    });
    const curWd = (now.getDay() + 6) % 7;
    const curWeekMon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - curWd);
    const w8Starts = [];
    const w8Labels = [];
    for (let i = 7; i >= 0; i--) {
      const ws = new Date(curWeekMon.getFullYear(), curWeekMon.getMonth(), curWeekMon.getDate() - i * 7);
      w8Starts.push(ws);
      w8Labels.push(`KW ${pad2(isoWeekNum(ws))}`);
    }

    const snapAcc = {};
    const snapsByDim = {};
    for (const s of db.snapshots.filter((x) => !x.deleted_at)) {
      const d = s.occurred_at.slice(0, 10);
      const ms = new Date(s.occurred_at).getTime();
      snapAcc[d] ||= {};
      for (const [k, v] of Object.entries(s.ratings || {})) {
        if (v != null) {
          (snapAcc[d][k] ||= []).push(Number(v));
          if (!Number.isNaN(ms)) {
            (snapsByDim[k] ||= []).push({ tHr: ms / 3600000, val: Number(v), iso: s.occurred_at, note: s.note || "" });
          }
        }
      }
    }

    // Continuous pan/zoom timeline grid (-56d .. +7d relative to today 00:00 in hours)
    const nowRelHrJS = Math.max(0, Math.min(24, Math.round(((now.getTime() / 3600000) - todayMidnightHr) * 100) / 100));
    const tlRelHrsJS = [];
    for (let h = -56 * 24; h < -3 * 24; h += 6) tlRelHrsJS.push(h);
    for (let h = -3 * 24; h <= 3 * 24; h += 1) tlRelHrsJS.push(h);
    for (let h = 3 * 24 + 6; h <= 7 * 24; h += 6) tlRelHrsJS.push(h);
    const tlAbsHrsJS = tlRelHrsJS.map((off) => todayMidnightHr + off);
    const tlDayOffsetsJS = Array.from({ length: 64 }, (_, i) => i - 56);
    const tlDatesJS = tlDayOffsetsJS.map((off) => fmtIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + off)));

    const allHabitTicksJS = parsedEvs
      .map((e) => ({
        t: Math.round((e.tHr - todayMidnightHr) * 100) / 100,
        ts: e.iso.slice(0, 16),
        habit_id: e.hid,
        habit_name: e.name,
        color: e.color,
        amount: Math.round(e.amt * 100) / 100,
      }))
      .filter((e) => e.t >= -60 * 24 && e.t <= 24);

    const tagDaysJS = {};
    for (const obj of [...liveEvents, ...db.snapshots.filter((x) => !x.deleted_at)]) {
      if (!obj.note) continue;
      const d = String(obj.occurred_at || "").slice(0, 10);
      if (d.length !== 10) continue;
      for (const tg of extractNoteTags(obj.note)) {
        tagDaysJS[tg] ||= [];
        if (!tagDaysJS[tg].includes(d)) tagDaysJS[tg].push(d);
      }
    }
    Object.values(tagDaysJS).forEach((arr) => arr.sort());
    const timelineMetaJS = {
      origin_day: todayIsoLocal,
      now_hr: nowRelHrJS,
      habit_ticks: allHabitTicksJS,
      tag_days: tagDaysJS,
    };

    const stateCurves = db.state_dimensions
      .filter((d) => !d.archived)
      .map((dim) => {
        const sMax = Math.max(2, Math.min(10, Math.round(Number(dim.scale_max || 5))));
        const dimSnaps = (snapsByDim[dim.id] || []).sort((a, b) => a.tHr - b.tHr);
        const actual14 = curveDates.map((dStr) => {
          const vals = snapAcc[dStr] && snapAcc[dStr][dim.id];
          return vals && vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
        });
        const ratedPts = actual14.map((v, idx) => (v != null ? [idx, v] : null)).filter(Boolean);
        let tabpfn14 = new Array(curveDates.length).fill(null);
        if (ratedPts.length === 1) {
          tabpfn14 = new Array(curveDates.length).fill(ratedPts[0][1]);
        } else if (ratedPts.length >= 2) {
          const meanV = ratedPts.reduce((a, [, v]) => a + v, 0) / ratedPts.length;
          tabpfn14 = curveDates.map((_, idx) => {
            let num = 0.15 * meanV;
            let den = 0.15;
            for (const [ri, rv] of ratedPts) {
              const w = Math.exp(-Math.pow((idx - ri) / 2.6, 2));
              num += w * rv;
              den += w;
            }
            return Math.round(Math.max(1, Math.min(sMax, num / den)) * 100) / 100;
          });
        } else if (dimSnaps.length) {
          const meanAll = Math.round((dimSnaps.reduce((a, s) => a + s.val, 0) / dimSnaps.length) * 100) / 100;
          tabpfn14 = new Array(curveDates.length).fill(meanAll);
        }

        const { tau: tauH, theta } = fitLiquidOdeJS(dimSnaps);
        const ode24 = dimSnaps.length ? evalOdeJS(h24TimesHr, tauH, theta, sMax) : [];
        const ode14 = dimSnaps.length ? evalOdeJS(d14EvalHours, tauH, theta, sMax) : new Array(curveDates.length).fill(null);
        const actual24 = dimSnaps
          .filter((s) => s.iso.slice(0, 10) === todayIsoLocal)
          .map((s) => ({
            hour: Math.round((s.tHr - todayMidnightHr) * 100) / 100,
            time: s.iso.slice(11, 16),
            value: Math.round(s.val * 100) / 100,
            note: s.note,
          }));
        const todayTp = tabpfn14.length >= 2 ? tabpfn14[tabpfn14.length - 2] : null;
        let tabpfn24 = [];
        if (actual24.length >= 2) {
          const mean24 = actual24.reduce((a, p) => a + p.value, 0) / actual24.length;
          tabpfn24 = h24Offsets.map((hr) => {
            let num = 0.12 * mean24;
            let den = 0.12;
            for (const p of actual24) {
              const w = Math.exp(-Math.pow((hr - p.hour) / 2.8, 2));
              num += w * p.value;
              den += w;
            }
            return Math.round(Math.max(1, Math.min(sMax, num / den)) * 100) / 100;
          });
        } else if (todayTp != null) {
          tabpfn24 = new Array(h24Offsets.length).fill(todayTp);
        }

        const w8Actual = [];
        const w8Tabpfn = [];
        const w8Ode = [];
        for (const ws of w8Starts) {
          const wVals = [];
          const wHrs = [];
          for (let k = 0; k < 7; k++) {
            const dDt = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + k);
            const dIso = fmtIso(dDt);
            const vs = snapAcc[dIso] && snapAcc[dIso][dim.id];
            if (vs && vs.length) wVals.push(vs.reduce((a, b) => a + b, 0) / vs.length);
            wHrs.push(new Date(dDt.getFullYear(), dDt.getMonth(), dDt.getDate(), 18, 0, 0).getTime() / 3600000);
          }
          w8Actual.push(wVals.length ? Math.round((wVals.reduce((a, b) => a + b, 0) / wVals.length) * 100) / 100 : null);
          if (dimSnaps.length) {
            const ov = evalOdeJS(wHrs, tauH, theta, sMax);
            w8Ode.push(Math.round((ov.reduce((a, b) => a + b, 0) / ov.length) * 100) / 100);
            w8Tabpfn.push(wVals.length ? w8Actual[w8Actual.length - 1] : todayTp);
          } else {
            w8Ode.push(null);
            w8Tabpfn.push(null);
          }
        }

        // Continuous pan/zoom timeline series for browser standalone mode
        const tlActualJS = dimSnaps
          .map((s) => ({
            t: Math.round((s.tHr - todayMidnightHr) * 100) / 100,
            v: Math.round(s.val * 100) / 100,
            ts: s.iso.slice(0, 16),
            note: s.note,
          }))
          .filter((s) => s.t >= -60 * 24 && s.t <= 24);
        let odeTimelineJS = [];
        if (dimSnaps.length) {
          const fitVals = evalOdeJS(dimSnaps.map((s) => s.tHr), tauH, theta, sMax);
          const meanRes = dimSnaps.reduce((acc, s, i) => acc + Math.abs(s.val - fitVals[i]), 0) / dimSnaps.length;
          const odeErr = Math.max(0.22, Math.min(1.2, meanRes * 1.25));
          const odeTlVals = evalOdeJS(tlAbsHrsJS, tauH, theta, sMax);
          const decayH = Math.max(18, tauH * 2.2);
          odeTimelineJS = tlRelHrsJS.map((relH, idx) => {
            if (relH <= nowRelHrJS) return [Math.round(relH * 100) / 100, odeTlVals[idx], 1, 0];
            const dh = relH - nowRelHrJS;
            const conf = Math.round(Math.max(0.08, Math.exp(-dh / decayH)) * 1000) / 1000;
            const spread = Math.round(Math.min(1.5, (odeErr + 0.35) * (1 - conf)) * 100) / 100;
            return [Math.round(relH * 100) / 100, odeTlVals[idx], conf, spread];
          });
        }
        let tabpfnTimelineJS = [];
        if (dimSnaps.length) {
          const dayMeans = tlDatesJS.map((dStr) => {
            const vs = snapAcc[dStr] && snapAcc[dStr][dim.id];
            return vs && vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
          });
          const ratedIdx = dayMeans.map((v, i) => (v != null ? [i, v] : null)).filter(Boolean);
          const meanAll = dimSnaps.reduce((a, s) => a + s.val, 0) / dimSnaps.length;
          const dataStrength = Math.min(1, ratedIdx.length / 14);
          tabpfnTimelineJS = tlDayOffsetsJS.map((dOff, idx) => {
            let num = 0.2 * meanAll;
            let den = 0.2;
            for (const [ri, rv] of ratedIdx) {
              const w = Math.exp(-Math.pow((idx - ri) / 3.0, 2));
              num += w * rv;
              den += w;
            }
            const pv = Math.round(Math.max(1, Math.min(sMax, num / den)) * 100) / 100;
            const relH = dOff * 24 + 18;
            if (relH <= nowRelHrJS) return [relH, pv, 1, 0];
            const dh = relH - nowRelHrJS;
            const conf = Math.round(Math.max(0.08, (0.35 + 0.65 * dataStrength) * Math.exp(-dh / 72)) * 1000) / 1000;
            const spread = Math.round(Math.min(1.6, 0.85 * (1 - conf)) * 100) / 100;
            return [relH, pv, conf, spread];
          });
        }

        return {
          id: dim.id,
          name: dim.name,
          low_label: dim.low_label || "",
          high_label: dim.high_label || "",
          color: dim.color || DEFAULT_DIM_COLOR_MAP[dim.id] || "#3d6b7d",
          scale_max: sMax,
          rated_count: dimSnaps.length,
          ode_tau_hours: tauH,
          dates: curveDates,
          actual: actual14,
          ai_curve: tabpfn14,
          timeline: {
            actual: tlActualJS,
            ode: odeTimelineJS,
            tabpfn: tabpfnTimelineJS,
          },
          h24: {
            hours: h24Offsets,
            actual: actual24,
            tabpfn: tabpfn24,
            ode: ode24,
            habit_ticks: todayHabitTicks,
          },
          d14: {
            dates: curveDates,
            actual: actual14,
            tabpfn: tabpfn14,
            ode: ode14,
          },
          w8: {
            labels: w8Labels,
            actual: w8Actual,
            tabpfn: w8Tabpfn,
            ode: w8Ode,
          },
        };
      });

      const tagStats = computeTagStats(db);
      const liveSnapsCount = db.snapshots.filter((x) => !x.deleted_at).length;

      // Per-habit empirical counterfactuals ("With vs. Without" on Mood dimensions + non-rollup habits)
      const activeDims = db.state_dimensions.filter((d) => !d.archived);
      const habitCounterfactuals = {};
      for (const s of activeHabits) {
        const sId = s.id;
        let nWithAny = 0;
        for (const dStr of observedDays) {
          if (byDayWindows[dStr] && byDayWindows[dStr][sId] && byDayWindows[dStr][sId].has("any")) nWithAny += 1;
        }
        const nWithoutAny = observedDays.length - nWithAny;
        const effects = [];

        // Mood / State dimensions on rated days
        for (const dim of activeDims) {
          const wVals = [];
          const woVals = [];
          for (const dStr of observedDays) {
            const vs = snapAcc[dStr] && snapAcc[dStr][dim.id];
            if (!vs || !vs.length) continue;
            const dayMean = vs.reduce((a, b) => a + b, 0) / vs.length;
            const hasS = !!(byDayWindows[dStr] && byDayWindows[dStr][sId] && byDayWindows[dStr][sId].has("any"));
            (hasS ? wVals : woVals).push(dayMean);
          }
          if (wVals.length >= 2 && woVals.length >= 2) {
            const avgW = Math.round((wVals.reduce((a, b) => a + b, 0) / wVals.length) * 100) / 100;
            const avgWo = Math.round((woVals.reduce((a, b) => a + b, 0) / woVals.length) * 100) / 100;
            const delta = Math.round((avgW - avgWo) * 100) / 100;
            if (Math.abs(delta) >= 0.25) {
              effects.push({
                source_id: sId,
                source_name: s.name,
                target_id: `state:${dim.id}`,
                target_name: dim.name,
                is_state_target: true,
                context_window: "any",
                avg_with: avgW,
                avg_without: avgWo,
                delta,
                days_with: wVals.length,
                days_without: woVals.length,
                source_kind: "empirical",
              });
            }
          }
        }

        // Non-rollup habits (best time-window or "any")
        if (observedDays.length >= 4) {
          for (const tHab of activeHabits) {
            if (tHab.id === sId || rollupPairs.has(`${sId}::${tHab.id}`)) continue;
            let bestEff = null;
            let bestScore = 0;
            for (const win of ["morning", "afternoon", "evening", "night", "any"]) {
              const r = evalPair(sId, tHab.id, win, null);
              if (r.verdict !== "positive" && r.verdict !== "negative") continue;
              const dVal = Math.abs(r.delta || 0);
              if (dVal < 0.30) continue;
              const sc = dVal * (win !== "any" ? 1.1 : 1.0);
              if (sc > bestScore) {
                bestScore = sc;
                bestEff = {
                  source_id: sId,
                  source_name: r.source_name,
                  target_id: tHab.id,
                  target_name: r.target_name,
                  is_state_target: false,
                  context_window: win,
                  avg_with: r.avg_with,
                  avg_without: r.avg_without,
                  delta: r.delta,
                  days_with: r.days_with,
                  days_without: r.days_without,
                  source_kind: "empirical",
                };
              }
            }
            if (bestEff) effects.push(bestEff);
          }
        }

        effects.sort((a, b) => Math.abs(b.delta) * (b.is_state_target ? 1.3 : 1.0) - Math.abs(a.delta) * (a.is_state_target ? 1.3 : 1.0));
        habitCounterfactuals[sId] = {
          days_with: nWithAny,
          days_without: nWithoutAny,
          effects: effects.slice(0, 4),
        };
      }

      return {
      observed_days: observedDays.length,
      last7_dates: last7,
      week_matrix: weekMatrix,
      rhythms,
      hypotheses: hyps,
      discovered: discovered.slice(0, 5),
      habit_counterfactuals: habitCounterfactuals,
      ai: {
        engine: "browser-local",
        engine_label: "Lokal im Browser",
        status: "ready",
        observed_days: observedDays.length,
        nudge_mode: db.settings.nudge_mode || "observed",
        tomorrow,
        calibration,
        overall_mae: errs.length ? Math.round((errs.reduce((a, b) => a + b, 0) / errs.length) * 100) / 100 : null,
        assumptions: [],
        state_curves: stateCurves,
        timeline_meta: timelineMetaJS,
        live_nudges: {},
        feature_audit: {
          habits_count: allHabits.length,
          state_dims_count: db.state_dimensions.filter((d) => !d.archived).length,
          observed_days: observedDays.length,
          events_count: liveEvents.length,
          snapshots_count: liveSnapsCount,
          active_tags: tagStats.filter((x) => x.ai_active),
          pending_tags: tagStats.filter((x) => !x.ai_active),
        },
      },
    };
  }

  function exportCsv(db) {
    const activeHabits = db.habits.filter((h) => !h.archived);
    const byId = Object.fromEntries(db.habits.map((h) => [h.id, h]));
    const dims = db.state_dimensions.filter((d) => !d.archived);
    const edges = enrichEdges(db);
    const byDayDirect = {};
    const byDayCounts = {};
    const byDayWins = {};
    for (const ev of db.events.filter((e) => !e.deleted_at)) {
      const d = ev.occurred_at.slice(0, 10);
      byDayDirect[d] ||= {};
      byDayCounts[d] ||= {};
      byDayDirect[d][ev.habit_id] = (byDayDirect[d][ev.habit_id] || 0) + Number(ev.amount);
      byDayCounts[d][ev.habit_id] = (byDayCounts[d][ev.habit_id] || 0) + 1;
      if (Number(ev.amount) > 0) {
        byDayWins[d] ||= {};
        (byDayWins[d][ev.habit_id] ||= new Set()).add(classifyWindow(ev.occurred_at));
      }
    }
    const snapAcc = {};
    for (const s of db.snapshots.filter((x) => !x.deleted_at)) {
      const d = s.occurred_at.slice(0, 10);
      snapAcc[d] ||= {};
      for (const [k, v] of Object.entries(s.ratings || {})) {
        (snapAcc[d][k] ||= []).push(Number(v));
      }
    }
    const days = Array.from(new Set([...Object.keys(byDayDirect), ...Object.keys(snapAcc)])).sort();
    const cols = ["date", "weekday"];
    for (const h of activeHabits) {
      cols.push(`${h.id}__direct`, `${h.id}__effective`, `${h.id}__morning`, `${h.id}__afternoon`, `${h.id}__evening`, `${h.id}__night`);
    }
    for (const d of dims) cols.push(`state__${d.id}`);
    const lines = [cols.join(",")];
    for (const dStr of days) {
      const direct = {};
      db.habits.forEach((h) => {
        const rawV = (byDayDirect[dStr] && byDayDirect[dStr][h.id]) || 0;
        const cnt = (byDayCounts[dStr] && byDayCounts[dStr][h.id]) || 0;
        direct[h.id] = h.kind === "measure" && cnt > 0 ? Math.round((rawV / cnt) * 1000) / 1000 : rawV;
      });
      const { routed } = computeRollups(direct, byId, edges);
      const wd = (new Date(`${dStr}T12:00:00`).getDay() + 6) % 7;
      const row = [dStr, wd];
      for (const h of activeHabits) {
        const w = (byDayWins[dStr] && byDayWins[dStr][h.id]) || new Set();
        const isUnmeasured = h.kind === "measure" && !((byDayCounts[dStr] && byDayCounts[dStr][h.id]) > 0);
        row.push(
          isUnmeasured ? "" : Math.round(direct[h.id] * 1000) / 1000,
          isUnmeasured ? "" : Math.round((direct[h.id] + (routed[h.id] || 0)) * 1000) / 1000,
          w.has("morning") ? 1 : 0,
          w.has("afternoon") ? 1 : 0,
          w.has("evening") ? 1 : 0,
          w.has("night") ? 1 : 0
        );
      }
      for (const d of dims) {
        const vals = snapAcc[dStr] && snapAcc[dStr][d.id];
        row.push(vals && vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : "");
      }
      lines.push(row.join(","));
    }
    return lines.join("\n") + "\n";
  }

  function handleLocalApi(url, opts = {}) {
    const db = loadDB();
    const method = (opts.method || "GET").toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : {};
    const u = new URL(url, "http://daily.local");
    const path = u.pathname;

    if (path === "/api/health") return { status: "ok", mode: "browser-local" };
    if (path === "/api/today") return computeToday(db, u.searchParams.get("day"));
    if (path === "/api/patterns") return computeLocalPatterns(db, u.searchParams.get("day"));
    if (path === "/api/log" && method === "GET") {
      const endParam = (u.searchParams.get("end") || todayStr()).slice(0, 10);
      const startParam = (u.searchParams.get("start") || shiftDayStr(endParam, -6)).slice(0, 10);
      const sIso = startParam <= endParam ? startParam : endParam;
      const eIso = startParam <= endParam ? endParam : startParam;
      const byId = Object.fromEntries(db.habits.map((h) => [h.id, h]));
      const events = db.events
        .filter((ev) => !ev.deleted_at && ev.occurred_at.slice(0, 10) >= sIso && ev.occurred_at.slice(0, 10) <= eIso)
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id)
        .map((ev) => enrichEvent(ev, byId));
      const snapshots = db.snapshots
        .filter((sn) => !sn.deleted_at && sn.occurred_at.slice(0, 10) >= sIso && sn.occurred_at.slice(0, 10) <= eIso)
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id - a.id);
      return {
        start: sIso,
        end: eIso,
        events,
        snapshots,
        state_dimensions: [...db.state_dimensions],
        habits: [...db.habits],
      };
    }
    if (path === "/api/matrix" && method === "GET") {
      const todayIsoCur = todayStr();
      let endIso = (u.searchParams.get("end") || todayIsoCur).slice(0, 10);
      if (endIso > todayIsoCur) endIso = todayIsoCur;
      const span = Math.max(1, Math.min(14, Number(u.searchParams.get("days") || 7)));
      const dates = [];
      for (let i = span - 1; i >= 0; i--) dates.push(shiftDayStr(endIso, -i));
      const allHabits = [...db.habits].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      const activeHabits = allHabits.filter((h) => !h.archived);
      const byId = Object.fromEntries(allHabits.map((h) => [h.id, h]));
      const edges = enrichEdges(db);
      const sIso = dates[0], eIso = dates[dates.length - 1];
      const byDayDirect = {};
      const byDayCounts = {};
      for (const ev of db.events) {
        if (ev.deleted_at || !byId[ev.habit_id]) continue;
        const dStr = ev.occurred_at.slice(0, 10);
        if (dStr < sIso || dStr > eIso) continue;
        byDayDirect[dStr] ||= {};
        byDayCounts[dStr] ||= {};
        byDayDirect[dStr][ev.habit_id] = (byDayDirect[dStr][ev.habit_id] || 0) + Number(ev.amount);
        byDayCounts[dStr][ev.habit_id] = (byDayCounts[dStr][ev.habit_id] || 0) + 1;
      }
      const byDayEff = {};
      for (const dStr of dates) {
        const direct = {};
        allHabits.forEach((h) => {
          const rawV = (byDayDirect[dStr] && byDayDirect[dStr][h.id]) || 0;
          const cnt = (byDayCounts[dStr] && byDayCounts[dStr][h.id]) || 0;
          direct[h.id] = h.kind === "measure" && cnt > 0 ? Math.round((rawV / cnt) * 100) / 100 : rawV;
        });
        const { routed } = computeRollups(direct, byId, edges);
        byDayEff[dStr] = {};
        allHabits.forEach((h) => { byDayEff[dStr][h.id] = Math.round((direct[h.id] + (routed[h.id] || 0)) * 100) / 100; });
      }
      const week_matrix = activeHabits.map((h) => ({
        habit_id: h.id,
        name: h.name,
        kind: h.kind,
        target: h.target,
        unit: h.unit,
        color: h.color,
        days: dates.map((dStr) => {
          const eff = (byDayEff[dStr] && byDayEff[dStr][h.id]) || 0;
          return { day: dStr, effective: eff, status: evalStatus(h, eff) };
        }),
      }));
      return { start: sIso, end: eIso, is_latest: endIso >= todayIsoCur, dates, week_matrix };
    }
    if (path === "/api/analysis") return computeAnalysis(db);
    if (path === "/api/settings" && method === "GET") return db.settings;
    if (path === "/api/settings" && method === "PATCH") {
      Object.entries(body).forEach(([k, v]) => { if (v != null) db.settings[k] = String(v); });
      saveDB(db);
      return db.settings;
    }
    if (path === "/api/sync/info") {
      return { standalone: true, primary_url: window.location.origin, qr_svg: "", sync_token: "" };
    }
    if (path === "/api/sync" && method === "POST") {
      return { server_time: nowIso(), applied: { events: 0, snapshots: 0 } };
    }
    if (path === "/api/nudge/test" && method === "POST") {
      return { sent: false, nudge_mode: db.settings.nudge_mode || "observed" };
    }

    // Habits
    if (path === "/api/habits" && method === "GET") {
      const inc = u.searchParams.get("include_archived") === "true";
      const habits = [...db.habits]
        .filter((h) => inc || !h.archived)
        .sort((a, b) => (a.archived - b.archived) || ((a.sort_order ?? 0) - (b.sort_order ?? 0)));
      const edges = enrichEdges(db);
      const habitsById = Object.fromEntries(habits.map((h) => [h.id, h]));
      const rollupsBySrc = {};
      for (const e of edges) {
        if (e.relation_type === "rollup") {
          (rollupsBySrc[e.source_id] ||= []).push([e.target_id, Number(e.weight || 0)]);
        }
      }
      const todayMs = new Date(`${localDateISO(new Date())}T12:00:00`).getTime();
      const directByDay = {};
      for (const ev of db.events || []) {
        if (ev.deleted_at || !habitsById[ev.habit_id]) continue;
        const occ = String(ev.occurred_at || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(occ)) continue;
        const ageD = Math.round((todayMs - new Date(`${occ}T12:00:00`).getTime()) / 86400000);
        if (ageD < 0 || ageD > 60) continue;
        const dm = (directByDay[occ] ||= { ageD, map: {} }).map;
        const h = habitsById[ev.habit_id];
        if (h.kind === "measure") dm[ev.habit_id] = Math.max(dm[ev.habit_id] || 0, 1);
        else {
          const amt = Number(ev.amount || 0);
          if (amt > 0) dm[ev.habit_id] = (dm[ev.habit_id] || 0) + amt;
        }
      }
      const dailyScale = (h) => {
        if (h.kind === "measure") return 1;
        if (h.target != null && Number(h.target) > 0) {
          const div = h.target_period === "week" ? 7 : h.target_period === "month" ? 30 : 1;
          return Math.max(0.25, Number(h.target) / div);
        }
        return Math.max(0.25, Number(h.tap_step || 1));
      };
      const massAcc = {};
      const recAcc = {};
      const prvAcc = {};
      for (const h of habits) { massAcc[h.id] = 0; recAcc[h.id] = 0; prvAcc[h.id] = 0; }
      for (const rec of Object.values(directByDay)) {
        const decay = Math.pow(0.5, rec.ageD / 14);
        const effDay = { ...rec.map };
        for (const [srcId, amt] of Object.entries(rec.map)) {
          for (const [dstId, w] of rollupsBySrc[srcId] || []) {
            if (habitsById[dstId]) effDay[dstId] = (effDay[dstId] || 0) + amt * w;
          }
        }
        for (const [hid, rawEff] of Object.entries(effDay)) {
          if (rawEff <= 0 || !habitsById[hid]) continue;
          const norm = Math.min(4, rawEff / dailyScale(habitsById[hid]));
          massAcc[hid] += norm * decay;
          if (rec.ageD < 14) recAcc[hid] += norm;
          else if (rec.ageD < 28) prvAcc[hid] += norm;
        }
      }
      const liquid = {};
      for (const h of habits) {
        const rec = recAcc[h.id] / 14;
        const prv = prvAcc[h.id] / 14;
        liquid[h.id] = {
          mass: Math.round(massAcc[h.id] * 1000) / 1000,
          recent: Math.round(rec * 1000) / 1000,
          prev: Math.round(prv * 1000) / 1000,
          trend: Math.round((rec - prv) * 1000) / 1000,
        };
      }
      return { habits, edges, liquid, settings: db.settings, tags: computeTagStats(db) };
    }
    if (path === "/api/habits" && method === "POST") {
      const name = (body.name || "").trim();
      if (!name) throw new Error("Name darf nicht leer sein");
      if (db.habits.some((h) => h.name.toLowerCase() === name.toLowerCase())) throw new Error("Habit existiert bereits");
      let hid = slugify(name);
      let sfx = 2;
      while (db.habits.some((h) => h.id === hid)) hid = `${slugify(name)}-${sfx++}`;
      const kind = body.kind || "neutral";
      const normTargets = normalizeHabitTargets({
        targets: body.targets !== undefined ? body.targets : undefined,
        targets_json: body.targets_json,
        target: body.target,
        target_period: body.target_period || "day",
        kind,
      });
      const rawUnit = body.unit == null ? "" : String(body.unit).trim();
      const h = {
        id: hid,
        name,
        kind,
        target: normTargets.target,
        target_period: normTargets.target_period,
        targets: normTargets.targets,
        targets_json: normTargets.targets_json,
        unit: kind === "measure" ? rawUnit : (rawUnit || "x"),
        color: body.color || "#2563eb",
        nudge_enabled: body.nudge_enabled ? 1 : 0,
        nudge_lead_min: Number(body.nudge_lead_min || 20),
        nudge_alternatives: (body.nudge_alternatives || "").trim(),
        reminder_time: (body.reminder_time || "").trim(),
        reminder_days: body.reminder_days || "0,1,2,3,4,5,6",
        block_minutes: body.block_minutes != null && Number(body.block_minutes) > 0 ? Math.max(1, Math.min(720, Math.round(Number(body.block_minutes)))) : null,
        tap_step: body.tap_step != null && Number(body.tap_step) > 0 ? Math.round(Math.max(0.01, Math.min(1000, Number(body.tap_step))) * 1000) / 1000 : 1,
        group_name: String(body.group_name || "").trim().slice(0, 48),
        active_since: null,
        sort_order: db.habits.length,
        archived: 0,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.habits.push(h);
      saveDB(db);
      return h;
    }
    if (path === "/api/habits/reorder" && method === "POST") {
      const ts = nowIso();
      const gMap = body.group_updates && typeof body.group_updates === "object" ? body.group_updates : {};
      (body.habit_ids || []).forEach((hid, idx) => {
        const h = db.habits.find((x) => x.id === hid);
        if (h) {
          h.sort_order = idx;
          if (Object.prototype.hasOwnProperty.call(gMap, hid)) {
            h.group_name = String(gMap[hid] || "").trim().slice(0, 48);
          }
          h.updated_at = ts;
        }
      });
      saveDB(db);
      return { habits: db.habits.filter((h) => !h.archived).sort((a, b) => a.sort_order - b.sort_order) };
    }
    const mMerge = path.match(/^\/api\/habits\/([^/]+)\/merge$/);
    if (mMerge && method === "POST") {
      const srcId = decodeURIComponent(mMerge[1]);
      const dstId = body.target_id;
      const src = db.habits.find((h) => h.id === srcId);
      const dst = db.habits.find((h) => h.id === dstId);
      if (!src || !dst || srcId === dstId) throw new Error("Ungültige Zusammenführung");
      let moved = 0;
      for (const ev of db.events) {
        if (ev.habit_id === srcId) {
          ev.habit_id = dstId;
          if (body.tag_notes && !String(ev.note || "").trim()) ev.note = `aus: ${src.name}`;
          moved++;
        }
      }
      for (const sn of db.snapshots) {
        if (sn.causes && sn.causes.includes(srcId)) {
          sn.causes = Array.from(new Set(sn.causes.map((c) => (c === srcId ? dstId : c))));
        }
      }
      const tsMerge = nowIso();
      for (const e of [...db.edges]) {
        if (e.deleted_at) continue;
        if (e.source_id !== srcId && e.target_id !== srcId) continue;
        const ns = e.source_id === srcId ? dstId : e.source_id;
        const nt = e.target_id === srcId ? dstId : e.target_id;
        if (ns === nt) continue;
        const existing = db.edges.find((x) => x.source_id === ns && x.target_id === nt && x.relation_type === e.relation_type && x.context_window === e.context_window);
        if (!existing) {
          db.edges.push({
            ...e,
            id: db.next_id++,
            source_id: ns,
            target_id: nt,
            updated_at: tsMerge,
            deleted_at: null,
          });
        } else if (existing.deleted_at) {
          existing.weight = e.weight;
          existing.note = e.note || "";
          existing.updated_at = tsMerge;
          existing.deleted_at = null;
        }
      }
      db.edges = db.edges.filter((e) => e.source_id !== srcId && e.target_id !== srcId && e.source_id !== e.target_id);
      db.habits = db.habits.filter((h) => h.id !== srcId);
      saveDB(db);
      return { merged: true, source_name: src.name, target_name: dst.name, moved_events: moved };
    }
    const mToggle = path.match(/^\/api\/habits\/([^/]+)\/toggle-active$/);
    if (mToggle && method === "POST") {
      const hid = decodeURIComponent(mToggle[1]);
      const h = db.habits.find((x) => x.id === hid);
      if (!h) throw new Error("Habit nicht gefunden");
      const nowStr = (body.now_at || nowIso()).slice(0, 19);
      if (!h.active_since) {
        h.active_since = nowStr;
        h.updated_at = nowIso();
        saveDB(db);
        return { active: true, active_since: nowStr, habit: h };
      }
      const prevSince = h.active_since;
      h.active_since = null;
      h.updated_at = nowIso();
      if (body.cancel) {
        saveDB(db);
        return { active: false, logged: false, habit: h };
      }
      const blockM = Math.max(1, Number(h.block_minutes || 30));
      const fmtLocalIso = (msVal) => {
        const dt = new Date(msVal);
        const p2 = (n) => String(n).padStart(2, "0");
        return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}T${p2(dt.getHours())}:${p2(dt.getMinutes())}:${p2(dt.getSeconds())}`;
      };
      if (body.override_minutes != null) {
        const elapsedMin = Number(body.override_minutes);
        if (!Number.isFinite(elapsedMin) || elapsedMin < 1) {
          saveDB(db);
          return { active: false, logged: false, too_short: true, elapsed_minutes: 0, habit: h };
        }
        const amount = Math.max(0.1, Math.round((elapsedMin / blockM) * 10) / 10);
        const winMin = Math.max(1, Math.round(elapsedMin));
        const ts = nowIso();
        const ev = {
          id: db.next_id++,
          habit_id: hid,
          amount,
          occurred_at: nowStr,
          window_minutes: winMin,
          source: "tap",
          note: "",
          client_uuid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          created_at: ts,
          updated_at: ts,
          deleted_at: null,
        };
        db.events.push(ev);
        saveDB(db);
        return { active: false, logged: true, elapsed_minutes: winMin, trimmed_minutes: 0, amount, event: ev, habit: h };
      }

      const startMs = new Date(prevSince).getTime();
      const endMs = new Date(nowStr).getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        const elapsedMin = Number(h.block_minutes || 30);
        const amount = Math.max(0.1, Math.round((elapsedMin / blockM) * 10) / 10);
        const winMin = Math.max(1, Math.round(elapsedMin));
        const ts = nowIso();
        const ev = {
          id: db.next_id++,
          habit_id: hid,
          amount,
          occurred_at: nowStr,
          window_minutes: winMin,
          source: "tap",
          note: "",
          client_uuid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          created_at: ts,
          updated_at: ts,
          deleted_at: null,
        };
        db.events.push(ev);
        saveDB(db);
        return { active: false, logged: true, elapsed_minutes: winMin, trimmed_minutes: 0, amount, event: ev, habit: h };
      }
      const rawMin = (endMs - startMs) / 60000;
      if (rawMin < 1) {
        saveDB(db);
        return { active: false, logged: false, too_short: true, elapsed_minutes: 0, habit: h };
      }

      // Subtract overlapping timed intervals of the SAME habit (prevent double-counting future Von-Bis blocks!)
      let segs = [[startMs, endMs]];
      for (const ex of db.events || []) {
        if (ex.deleted_at || ex.habit_id !== hid || ex.source === "retro") continue;
        const ew = Number(ex.window_minutes || 0);
        if (ew <= 0) continue;
        const exEnd = new Date(String(ex.occurred_at || "").slice(0, 19)).getTime();
        if (!Number.isFinite(exEnd)) continue;
        const exStart = exEnd - ew * 60000;
        if (exEnd <= startMs || exStart >= endMs) continue;
        const nxt = [];
        for (const [s, e] of segs) {
          if (exEnd <= s || exStart >= e) {
            nxt.push([s, e]);
          } else {
            if (exStart > s) nxt.push([s, exStart]);
            if (exEnd < e) nxt.push([exEnd, e]);
          }
        }
        segs = nxt;
        if (!segs.length) break;
      }

      const uncovered = segs.filter(([s, e]) => e - s >= 60000);
      if (!uncovered.length) {
        saveDB(db);
        return {
          active: false,
          logged: false,
          already_covered: true,
          elapsed_minutes: 0,
          trimmed_minutes: Math.max(1, Math.round(rawMin)),
          habit: h,
        };
      }

      const uncoveredMin = uncovered.reduce((acc, [s, e]) => acc + (e - s) / 60000, 0);
      const trimmedMin = Math.max(0, Math.round(rawMin - uncoveredMin));
      const ts = nowIso();
      const created = [];
      let totalAmt = 0;
      let totalWin = 0;
      for (const [s, e] of uncovered) {
        const segMin = (e - s) / 60000;
        const segAmt = Math.max(0.1, Math.round((segMin / blockM) * 10) / 10);
        const segWin = Math.max(1, Math.round(segMin));
        const ev = {
          id: db.next_id++,
          habit_id: hid,
          amount: segAmt,
          occurred_at: fmtLocalIso(e),
          window_minutes: segWin,
          source: "tap",
          note: "",
          client_uuid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          created_at: ts,
          updated_at: ts,
          deleted_at: null,
        };
        db.events.push(ev);
        created.push(ev);
        totalAmt = Math.round((totalAmt + segAmt) * 100) / 100;
        totalWin += segWin;
      }
      saveDB(db);
      return {
        active: false,
        logged: true,
        elapsed_minutes: totalWin,
        trimmed_minutes: trimmedMin,
        amount: totalAmt,
        event: created[created.length - 1],
        events: created,
        habit: h,
      };
    }
    const mHab = path.match(/^\/api\/habits\/([^/]+)$/);
    if (mHab && method === "PATCH") {
      const hid = decodeURIComponent(mHab[1]);
      const h = db.habits.find((x) => x.id === hid);
      if (!h) throw new Error("Habit nicht gefunden");
      if (body.clear_block_minutes) h.block_minutes = null;
      ["name", "kind", "unit", "color", "nudge_lead_min", "nudge_alternatives", "reminder_time", "reminder_days", "active_since", "sort_order"].forEach((k) => {
        if (body[k] !== undefined) h[k] = body[k];
      });
      const hasTargetMutation =
        body.clear_target ||
        body.targets !== undefined ||
        body.targets_json !== undefined ||
        body.target !== undefined ||
        body.target_period !== undefined ||
        h.kind === "measure";
      if (hasTargetMutation) {
        let nextTargetsArg;
        if (body.clear_target || h.kind === "measure") {
          nextTargetsArg = {};
        } else if (body.targets !== undefined) {
          nextTargetsArg = body.targets || {};
        } else if (body.targets_json !== undefined) {
          nextTargetsArg = parseTargetsMap(body.targets_json);
        } else if (body.target !== undefined) {
          const per = PERIOD_ORDER.includes(body.target_period) ? body.target_period : (h.target_period || "day");
          nextTargetsArg = body.target != null ? { [per]: body.target } : {};
        } else if (body.target_period !== undefined) {
          const per = PERIOD_ORDER.includes(body.target_period) ? body.target_period : "day";
          nextTargetsArg = h.target != null ? { [per]: h.target } : {};
        }
        const normT = normalizeHabitTargets({
          targets: nextTargetsArg,
          target_period: body.target_period || h.target_period || "day",
          kind: h.kind,
        });
        h.targets = normT.targets;
        h.targets_json = normT.targets_json;
        h.target = normT.target;
        h.target_period = normT.target_period;
      }
      if (body.block_minutes !== undefined) {
        h.block_minutes = body.block_minutes != null && Number(body.block_minutes) > 0 ? Math.max(1, Math.min(720, Math.round(Number(body.block_minutes)))) : null;
      }
      if (body.tap_step !== undefined) {
        h.tap_step = body.tap_step != null && Number(body.tap_step) > 0 ? Math.round(Math.max(0.01, Math.min(1000, Number(body.tap_step))) * 1000) / 1000 : 1;
      }
      if (body.group_name !== undefined) {
        h.group_name = String(body.group_name || "").trim().slice(0, 48);
      }
      if (body.nudge_enabled !== undefined) h.nudge_enabled = body.nudge_enabled ? 1 : 0;
      if (body.archived !== undefined) h.archived = body.archived ? 1 : 0;
      h.updated_at = nowIso();
      saveDB(db);
      return h;
    }
    if (mHab && method === "DELETE") {
      const hid = decodeURIComponent(mHab[1]);
      db.habits = db.habits.filter((x) => x.id !== hid);
      db.edges = db.edges.filter((e) => e.source_id !== hid && e.target_id !== hid);
      db.events = db.events.filter((ev) => ev.habit_id !== hid);
      saveDB(db);
      return { deleted: true, id: hid };
    }

    // Edges (soft-delete tombstones so E2EE CRDT sync never resurrects deleted or retargeted routes!)
    if (path === "/api/edges" && method === "POST") {
      if (body.source_id === body.target_id) throw new Error("Ein Habit kann nicht auf sich selbst routen");
      const rt = body.relation_type || "rollup";
      const win = body.context_window || "any";
      const ts = nowIso();
      const existing = db.edges.find((e) => e.source_id === body.source_id && e.target_id === body.target_id && e.relation_type === rt && e.context_window === win);
      if (existing) {
        existing.weight = Number(body.weight);
        existing.note = (body.note || "").trim();
        existing.updated_at = ts;
        existing.deleted_at = null;
        saveDB(db);
        return existing;
      }
      const edge = {
        id: db.next_id++,
        source_id: body.source_id,
        target_id: body.target_id,
        relation_type: rt,
        weight: Number(body.weight),
        context_window: win,
        note: (body.note || "").trim(),
        created_at: ts,
        updated_at: ts,
        deleted_at: null,
      };
      db.edges.push(edge);
      saveDB(db);
      return edge;
    }
    const mEdge = path.match(/^\/api\/edges\/(\d+)$/);
    if (mEdge && method === "PATCH") {
      const eid = Number(mEdge[1]);
      if (body.source_id === body.target_id) throw new Error("Ein Habit kann nicht auf sich selbst routen");
      const cur = db.edges.find((e) => e.id === eid && !e.deleted_at);
      if (!cur) throw new Error("Verbindung nicht gefunden");
      const rt = body.relation_type || cur.relation_type || "rollup";
      const win = body.context_window || cur.context_window || "any";
      const ts = nowIso();
      const cleanNote = (body.note || "").trim();
      const keyChanged =
        cur.source_id !== body.source_id ||
        cur.target_id !== body.target_id ||
        (cur.relation_type || "rollup") !== rt ||
        (cur.context_window || "any") !== win;
      if (!keyChanged) {
        cur.weight = Number(body.weight);
        cur.note = cleanNote;
        cur.updated_at = ts;
        cur.deleted_at = null;
        saveDB(db);
        return cur;
      }
      // Retargeted edge: tombstone the old semantic key so E2EE sync deletes it across all devices
      cur.deleted_at = ts;
      cur.updated_at = ts;
      const existing = db.edges.find((e) => e.id !== eid && e.source_id === body.source_id && e.target_id === body.target_id && (e.relation_type || "rollup") === rt && (e.context_window || "any") === win);
      if (existing) {
        existing.weight = Number(body.weight);
        existing.note = cleanNote;
        existing.updated_at = ts;
        existing.deleted_at = null;
        saveDB(db);
        return existing;
      }
      const nextEdge = {
        id: db.next_id++,
        source_id: body.source_id,
        target_id: body.target_id,
        relation_type: rt,
        weight: Number(body.weight),
        context_window: win,
        note: cleanNote,
        created_at: ts,
        updated_at: ts,
        deleted_at: null,
      };
      db.edges.push(nextEdge);
      saveDB(db);
      return nextEdge;
    }
    if (mEdge && method === "DELETE") {
      const eid = Number(mEdge[1]);
      const cur = db.edges.find((e) => e.id === eid && !e.deleted_at);
      if (cur) {
        const ts = nowIso();
        cur.deleted_at = ts;
        cur.updated_at = ts;
        saveDB(db);
      }
      return { deleted: true, id: eid };
    }

    // Events
    if (path === "/api/events" && method === "POST") {
      const ev = {
        id: db.next_id++,
        habit_id: body.habit_id,
        amount: Number(body.amount ?? 1),
        occurred_at: body.occurred_at || nowIso(),
        window_minutes: Number(body.window_minutes || 0),
        source: body.source || "tap",
        note: (body.note || "").trim(),
        client_uuid: body.client_uuid || `loc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        created_at: nowIso(),
        updated_at: nowIso(),
        deleted_at: null,
      };
      db.events.push(ev);
      saveDB(db);
      return ev;
    }
    if (path === "/api/events/retro" && method === "POST") {
      const items = (body.items || []).filter((it) => Number(it.amount) !== 0);
      const endDt = body.end_at ? new Date(body.end_at) : new Date();
      const win = Math.max(15, Math.min(720, Number(body.window_minutes || 180)));
      const startMs = endDt.getTime() - win * 60000;
      const p = (n) => String(n).padStart(2, "0");
      const created = items.map((it, idx) => {
        const dt = new Date(startMs + ((idx + 0.5) / items.length) * win * 60000);
        const iso = `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
        const ts = nowIso();
        const ev = {
          id: db.next_id++,
          habit_id: it.habit_id,
          amount: Number(it.amount),
          occurred_at: iso,
          window_minutes: win,
          source: "retro",
          note: (it.note || body.note || "").trim(),
          client_uuid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `retro-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          created_at: ts,
          updated_at: ts,
          deleted_at: null,
        };
        db.events.push(ev);
        return ev;
      });
      saveDB(db);
      return { count: created.length, events: created };
    }
    const mEv = path.match(/^\/api\/events\/(\d+)$/);
    if (mEv && method === "PATCH") {
      const id = Number(mEv[1]);
      const ev = db.events.find((x) => x.id === id);
      if (!ev) throw new Error("Eintrag nicht gefunden");
      if (body.habit_id !== undefined) ev.habit_id = body.habit_id;
      if (body.amount !== undefined) ev.amount = Number(body.amount);
      if (body.occurred_at !== undefined) ev.occurred_at = body.occurred_at;
      if (body.window_minutes !== undefined) ev.window_minutes = Math.max(0, Number(body.window_minutes || 0));
      if (body.note !== undefined) ev.note = String(body.note).trim();
      ev.updated_at = nowIso();
      saveDB(db);
      return ev;
    }
    if (mEv && method === "DELETE") {
      const id = Number(mEv[1]);
      const ev = db.events.find((x) => x.id === id);
      if (ev) {
        ev.deleted_at = nowIso();
        ev.updated_at = nowIso();
      }
      saveDB(db);
      return { deleted: true, id };
    }

    // State Dimensions & Snapshots
    if (path === "/api/state/dimensions" && method === "GET") {
      const inc = u.searchParams.get("include_archived") === "true";
      return {
        dimensions: db.state_dimensions
          .filter((d) => inc || !d.archived)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
      };
    }
    if (path === "/api/state/dimensions/reorder" && method === "POST") {
      const ts = nowIso();
      (body.dim_ids || []).forEach((did, idx) => {
        const d = db.state_dimensions.find((x) => x.id === did);
        if (d) {
          d.sort_order = idx;
          d.updated_at = ts;
        }
      });
      db.state_dimensions.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      saveDB(db);
      return { dimensions: db.state_dimensions.filter((d) => !d.archived) };
    }
    if (path === "/api/state/dimensions" && method === "POST") {
      const name = (body.name || "").trim();
      if (!name) throw new Error("Name fehlt");
      const ex = db.state_dimensions.find((d) => d.name.toLowerCase() === name.toLowerCase());
      const cleanCol = typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color.trim()) ? body.color.trim().toLowerCase() : "";
      if (ex) {
        ex.archived = 0;
        if (cleanCol) ex.color = cleanCol;
        ex.updated_at = nowIso();
        saveDB(db);
        return ex;
      }
      const did = slugify(name);
      const dim = {
        id: did,
        name,
        low_label: (body.low_label || "").trim(),
        high_label: (body.high_label || "").trim(),
        color: cleanCol || DEFAULT_DIM_COLOR_MAP[did] || "#3d6b7d",
        scale_max: Math.max(2, Math.min(10, Math.round(Number(body.scale_max || 5)))),
        sort_order: db.state_dimensions.length,
        archived: 0,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.state_dimensions.push(dim);
      saveDB(db);
      return dim;
    }
    const mDim = path.match(/^\/api\/state\/dimensions\/([^/]+)$/);
    if (mDim && method === "PATCH") {
      const did = decodeURIComponent(mDim[1]);
      const d = db.state_dimensions.find((x) => x.id === did);
      if (!d) throw new Error("Achse nicht gefunden");
      const tsNow = nowIso();
      const oldScale = Math.max(2, Math.min(10, Math.round(Number(d.scale_max || 5))));
      let rescaledCount = 0;
      if (body.archived !== undefined) d.archived = body.archived ? 1 : 0;
      if (typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color.trim())) {
        d.color = body.color.trim().toLowerCase();
      }
      if (body.name !== undefined && String(body.name).trim()) d.name = String(body.name).trim();
      if (body.low_label !== undefined) d.low_label = String(body.low_label).trim();
      if (body.high_label !== undefined) d.high_label = String(body.high_label).trim();
      if (body.scale_max !== undefined) {
        const nextScale = Math.max(2, Math.min(10, Math.round(Number(body.scale_max || 5))));
        d.scale_max = nextScale;
        if (nextScale !== oldScale) {
          for (const sn of db.snapshots || []) {
            if (sn.deleted_at || !sn.ratings || sn.ratings[did] == null) continue;
            const oldV = Number(sn.ratings[did]);
            if (!Number.isFinite(oldV)) continue;
            if (!sn.scales || typeof sn.scales !== "object") sn.scales = {};
            const hasRecorded = sn.scales[did] != null;
            const srcScale = hasRecorded ? Math.max(2, Math.min(10, Math.round(Number(sn.scales[did] || oldScale)))) : oldScale;
            if (srcScale === nextScale) {
              // Already stored on nextScale -> NEVER double-convert!
              sn.scales[did] = nextScale;
              continue;
            }
            if (!hasRecorded && oldV > oldScale) {
              // Legacy snapshot value already exceeds oldScale -> stamp without corrupting!
              sn.scales[did] = Math.max(nextScale, Math.round(oldV));
              sn.updated_at = tsNow;
              continue;
            }
            const norm = Math.max(0, Math.min(1, (oldV - 1) / Math.max(1, srcScale - 1)));
            const newV = Math.round((1 + norm * (nextScale - 1)) * 100) / 100;
            sn.ratings[did] = Math.max(1, Math.min(nextScale, newV));
            sn.scales[did] = nextScale;
            sn.updated_at = tsNow;
            rescaledCount += 1;
          }
        }
      }
      d.updated_at = tsNow;
      saveDB(db);
      return rescaledCount ? { ...d, rescaled_snapshots: rescaledCount } : d;
    }
    if (path === "/api/snapshots" && method === "POST") {
      const dimScales = Object.fromEntries((db.state_dimensions || []).map((x) => [x.id, Math.max(2, Math.min(10, Math.round(Number(x.scale_max || 5))))]));
      const rObj = body.ratings || {};
      const scales = {};
      for (const k of Object.keys(rObj)) {
        if (rObj[k] != null && rObj[k] !== "") scales[k] = dimScales[k] || 5;
      }
      const sn = {
        id: db.next_id++,
        client_uuid: body.client_uuid || `sn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        occurred_at: body.occurred_at || nowIso(),
        ratings: rObj,
        scales,
        causes: body.causes || [],
        note: (body.note || "").trim(),
        created_at: nowIso(),
        updated_at: nowIso(),
        deleted_at: null,
      };
      db.snapshots.push(sn);
      saveDB(db);
      return sn;
    }
    const mSn = path.match(/^\/api\/snapshots\/(\d+)$/);
    if (mSn && method === "PATCH") {
      const sid = Number(mSn[1]);
      const sn = db.snapshots.find((x) => x.id === sid && !x.deleted_at);
      if (!sn) throw new Error("Momentaufnahme nicht gefunden");
      if (body.ratings !== undefined) {
        const dimScales = Object.fromEntries((db.state_dimensions || []).map((x) => [x.id, Math.max(2, Math.min(10, Math.round(Number(x.scale_max || 5))))]));
        sn.ratings = body.ratings || {};
        const scales = {};
        for (const k of Object.keys(sn.ratings)) {
          if (sn.ratings[k] != null && sn.ratings[k] !== "") scales[k] = dimScales[k] || 5;
        }
        sn.scales = scales;
      }
      if (body.causes !== undefined) sn.causes = body.causes || [];
      if (body.note !== undefined) sn.note = String(body.note).trim();
      if (body.occurred_at !== undefined) sn.occurred_at = body.occurred_at;
      sn.updated_at = nowIso();
      saveDB(db);
      return sn;
    }
    if (mSn && method === "DELETE") {
      const sid = Number(mSn[1]);
      const sn = db.snapshots.find((x) => x.id === sid);
      if (sn) {
        sn.deleted_at = nowIso();
        sn.updated_at = nowIso();
      }
      saveDB(db);
      return { deleted: true, id: sid };
    }

    // ---- Habit-Coupled One-Off Tasks ("Offene Zettel") ----
    const cleanDue = (raw) => {
      const s = String(raw || "").trim();
      if (!s) return "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Ungültige Frist: ${s}`);
      return s;
    };
    const checkTaskCycle = (taskId, blockerId) => {
      if (!blockerId) return;
      if (taskId && blockerId === taskId) throw new Error("Ein Zettel kann nicht auf sich selbst warten.");
      const tasksArr = db.tasks || [];
      const bObj = tasksArr.find((x) => x.id === blockerId && !x.deleted_at);
      if (!bObj) throw new Error("Vorher-Zettel wurde nicht gefunden.");
      if (!taskId) return;
      const seen = new Set([taskId]);
      let cur = blockerId;
      for (let i = 0; i < 64 && cur; i++) {
        if (seen.has(cur)) throw new Error("Zyklus erkannt: Dieser Zettel kann nicht indirekt auf sich selbst warten.");
        seen.add(cur);
        const r = tasksArr.find((x) => x.id === cur && !x.deleted_at);
        cur = r ? r.blocked_by_task_id : null;
      }
    };
    const enrichTasks = (includeDone = true) => {
      const live = (db.tasks || []).filter((x) => !x.deleted_at);
      const byId = Object.fromEntries(live.map((x) => [x.id, x]));
      const habById = Object.fromEntries((db.habits || []).map((h) => [h.id, h]));
      const blocksCounts = {};
      for (const tk of live) {
        if (tk.done_at) continue;
        const bid = tk.blocked_by_task_id;
        if (bid && byId[bid] && !byId[bid].done_at) blocksCounts[bid] = (blocksCounts[bid] || 0) + 1;
      }
      const list = live
        .filter((tk) => includeDone || !tk.done_at)
        .map((tk) => {
          const blocker = tk.blocked_by_task_id ? byId[tk.blocked_by_task_id] : null;
          const is_blocked = Boolean(!tk.done_at && blocker && !blocker.done_at);
          const h = tk.habit_id ? habById[tk.habit_id] : null;
          return {
            ...tk,
            is_blocked,
            blocker_title: blocker ? blocker.title : "",
            blocks_count: blocksCounts[tk.id] || 0,
            habit_name: h ? h.name : "",
            habit_color: h ? h.color : "",
            habit_unit: h ? h.unit : "x",
          };
        });
      list.sort((a, b) => {
        const da = a.done_at ? 1 : 0, dbv = b.done_at ? 1 : 0;
        if (da !== dbv) return da - dbv;
        const ba = a.is_blocked ? 1 : 0, bb = b.is_blocked ? 1 : 0;
        if (ba !== bb) return ba - bb;
        const ha = a.due_date ? 0 : 1, hb = b.due_date ? 0 : 1;
        if (ha !== hb) return ha - hb;
        const dueCmp = (a.due_date || "9999-99-99").localeCompare(b.due_date || "9999-99-99");
        if (dueCmp !== 0) return dueCmp;
        const prCmp = (Number(b.priority || 0)) - (Number(a.priority || 0));
        if (prCmp !== 0) return prCmp;
        return String(a.created_at || "").localeCompare(String(b.created_at || ""));
      });
      return list;
    };

    if (path === "/api/tasks" && method === "GET") {
      const inc = u.searchParams.get("include_done") !== "false";
      return { tasks: enrichTasks(inc) };
    }
    if (path === "/api/tasks" && method === "POST") {
      const title = String(body.title || "").trim().slice(0, 180);
      if (!title) throw new Error("Titel darf nicht leer sein");
      const habit_id = String(body.habit_id || "").trim() || null;
      if (habit_id && !db.habits.some((h) => h.id === habit_id)) throw new Error("Unbekanntes Habit");
      const blocked_by_task_id = String(body.blocked_by_task_id || "").trim() || null;
      const tid = `t-${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-4)}`;
      checkTaskCycle(tid, blocked_by_task_id);
      const ts = nowIso();
      db.tasks = db.tasks || [];
      db.tasks.push({
        id: tid,
        title,
        habit_id,
        priority: Number(body.priority || 0) > 0 ? 1 : 0,
        due_date: cleanDue(body.due_date),
        blocked_by_task_id,
        done_at: null,
        done_event_uuid: null,
        created_at: ts,
        updated_at: ts,
        deleted_at: null,
      });
      saveDB(db);
      return enrichTasks(true).find((x) => x.id === tid);
    }
    const mTkComp = path.match(/^\/api\/tasks\/([^/]+)\/complete$/);
    if (mTkComp && method === "POST") {
      const tid = decodeURIComponent(mTkComp[1]);
      const tk = (db.tasks || []).find((x) => x.id === tid && !x.deleted_at);
      if (!tk) throw new Error("Zettel nicht gefunden");
      const ts = nowIso();
      let loggedEv = null;
      if (!tk.done_at) {
        const logHab = body.log_habit !== false;
        const h = tk.habit_id ? db.habits.find((x) => x.id === tk.habit_id && !x.archived) : null;
        if (logHab && h) {
          const step = Number(h.tap_step || 1);
          const evUuid = `loc-tk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          loggedEv = {
            id: (db.next_id = (db.next_id || 1) + 1),
            client_uuid: evUuid,
            habit_id: h.id,
            amount: step,
            occurred_at: body.occurred_at || ts,
            window_minutes: 0,
            source: "tap",
            note: tk.title,
            created_at: ts,
            updated_at: ts,
            deleted_at: null,
          };
          db.events.push(loggedEv);
          tk.done_event_uuid = evUuid;
        }
        tk.done_at = ts;
        tk.updated_at = ts;
        saveDB(db);
      }
      const all = enrichTasks(true);
      const doneTask = all.find((x) => x.id === tid);
      const unlocked = all.filter((x) => x.blocked_by_task_id === tid && !x.done_at && !x.is_blocked);
      return { task: doneTask, event: loggedEv, unlocked };
    }
    const mTkReopen = path.match(/^\/api\/tasks\/([^/]+)\/reopen$/);
    if (mTkReopen && method === "POST") {
      const tid = decodeURIComponent(mTkReopen[1]);
      const tk = (db.tasks || []).find((x) => x.id === tid && !x.deleted_at);
      if (!tk) throw new Error("Zettel nicht gefunden");
      const ts = nowIso();
      if (tk.done_event_uuid) {
        // Undo the event created when this task was checked so uncheck -> re-check never double-counts!
        const ev = (db.events || []).find((x) => x.client_uuid === tk.done_event_uuid && !x.deleted_at);
        if (ev) {
          ev.deleted_at = ts;
          ev.updated_at = ts;
        }
        tk.done_event_uuid = null;
      }
      tk.done_at = null;
      tk.updated_at = ts;
      saveDB(db);
      return enrichTasks(true).find((x) => x.id === tid);
    }
    const mTk = path.match(/^\/api\/tasks\/([^/]+)$/);
    if (mTk && method === "PATCH") {
      const tid = decodeURIComponent(mTk[1]);
      const tk = (db.tasks || []).find((x) => x.id === tid && !x.deleted_at);
      if (!tk) throw new Error("Zettel nicht gefunden");
      if (body.title !== undefined && body.title !== null) {
        const tClean = String(body.title).trim().slice(0, 180);
        if (!tClean) throw new Error("Titel darf nicht leer sein");
        tk.title = tClean;
      }
      if ("habit_id" in body) {
        const hid = String(body.habit_id || "").trim() || null;
        if (hid && !db.habits.some((h) => h.id === hid)) throw new Error("Unbekanntes Habit");
        tk.habit_id = hid;
      }
      if (body.priority !== undefined && body.priority !== null) tk.priority = Number(body.priority) > 0 ? 1 : 0;
      if (body.due_date !== undefined && body.due_date !== null) tk.due_date = cleanDue(body.due_date);
      if ("blocked_by_task_id" in body) {
        const bid = String(body.blocked_by_task_id || "").trim() || null;
        checkTaskCycle(tid, bid);
        tk.blocked_by_task_id = bid;
      }
      tk.updated_at = nowIso();
      saveDB(db);
      return enrichTasks(true).find((x) => x.id === tid);
    }
    if (mTk && method === "DELETE") {
      const tid = decodeURIComponent(mTk[1]);
      const tk = (db.tasks || []).find((x) => x.id === tid && !x.deleted_at);
      if (!tk) throw new Error("Zettel nicht gefunden");
      const ts = nowIso();
      tk.deleted_at = ts;
      tk.updated_at = ts;
      for (const ch of db.tasks || []) {
        if (!ch.deleted_at && ch.blocked_by_task_id === tid) {
          ch.blocked_by_task_id = null;
          ch.updated_at = ts;
        }
      }
      saveDB(db);
      return { ok: true };
    }

    throw new Error(`Unbekannter lokaler Endpunkt: ${method} ${path}`);
  }

  window.DailyLocalEngine = {
    isStaticHost() {
      const host = window.location.hostname || "";
      const hasCustomServer = !!(localStorage.getItem("daily_server_url") || "").trim();
      return !hasCustomServer && (host.endsWith("aethelburg.network") || host.endsWith("github.io"));
    },
    request: handleLocalApi,
    getRawDB: loadDB,
    setRawDB: saveDB,
    exportJson() {
      return JSON.stringify(loadDB(), null, 2);
    },
    importJson(raw) {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.habits) || !Array.isArray(parsed.events)) {
        throw new Error("Ungültige Daily-Backup-Datei");
      }
      saveDB(parsed);
      return parsed;
    },
    exportCsv() {
      return exportCsv(loadDB());
    },
  };
})();
