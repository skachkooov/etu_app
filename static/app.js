const LS_GROUP = "etu_pwa_group";
const LS_TEACHER = "etu_pwa_teacher";
const LS_NOTES = "etu_pwa_notes";
const LS_THEME = "etu_pwa_theme";
const LS_CACHE = "etu_pwa_cache_";
const LS_HAD_USER = "etu_pwa_had_user";

const state = {
  tab: "today",
  todayFilter: "today", // today | yesterday | week
  scheduleMode: "lessons", // lessons | exams | teachers | rooms
  scheduleDay: Math.min(etuWeekdayIndex(new Date()), 5),
  scheduleWeekOffset: 0, // 0 = current week
  scheduleShowAllWeeks: false,
  statsScope: "personal", // personal | group

  user: null,
  authPending: localStorage.getItem(LS_HAD_USER) === "1",
  lkConnected: false,
  lkMyUserId: null,
  groupNumber: localStorage.getItem(LS_GROUP) || "4101",
  semester: loadCache("semester", null),
  faculties: loadCache("faculties", []),
  scheduleDays: {},
  exams: [],

  teachers: loadCache("teachers", []),
  selectedTeacher: loadJSON(LS_TEACHER, null),
  teacherScheduleDays: {},

  roomsCache: {},
  roomsData: null,
  roomsSlot: "now",
  roomsBuilding: "all",
  roomsType: "all",
  roomsOnlyFree: true,
  roomsSearch: "",
  roomsLimit: 80,

  weekLessons: [],
  studentStats: [],
  statsLoaded: false,
  native: null,
  nativeSettings: null,
  groupStats: null,
  pacsRecords: [],
  myGroupStudents: [],
  leaderTransfers: [],
  serverInfo: null,

  lkGradebook: null,
  lkHostel: null,
  lkScholarships: null,
  lkNotifications: null,
  lkCounters: null,
  lkMessages: null,
  lkAnnouncements: null,
  lkMedical: null,
  lkMaxLink: null,
  canteen: null,

  notes: loadJSON(LS_NOTES, {}),
  theme: localStorage.getItem(LS_THEME) || "auto",
  expandedStats: new Set(),
  groupSearch: "",
  showAllPacs: false,
  loading: {
    schedule: false,
    teachers: false,
    teacherSchedule: false,
    rooms: false,
    attendance: false,
    stats: false,
    pacs: false,
    lk: false,
    login: false,
    canteen: false,
  },
  errors: {},
};

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function loadCache(key, fallback) {
  return loadJSON(LS_CACHE + key, fallback);
}

function saveCache(key, val) {
  try {
    localStorage.setItem(LS_CACHE + key, JSON.stringify(val));
  } catch {}
}

function applyTheme(theme) {
  state.theme = theme;
  localStorage.setItem(LS_THEME, theme);
  if (theme === "auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
}

function toast(msg, kind = "info") {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function etuWeekdayIndex(d) {
  // JS getDay(): 0=Sun..6=Sat -> 0=Mon..6=Sun
  return (d.getDay() + 6) % 7;
}

function ymdLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatTime(iso) {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortDateRu(raw) {
  if (!raw) return "—";
  const m = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1]}`;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString("ru-RU");
}

function daysUntilDate(raw) {
  if (!raw) return null;
  const m = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const target = m
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59)
    : new Date(raw);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.ceil((target - today) / 86400000) - 1;
}

function updateChipFade(el) {
  if (!el) return;
  const max = el.scrollWidth - el.clientWidth;
  if (max <= 4) {
    el.classList.remove("fade-l", "fade-r");
    return;
  }
  el.classList.toggle("fade-l", el.scrollLeft > 4);
  el.classList.toggle("fade-r", el.scrollLeft < max - 4);
}

function attachChipFades(container = document) {
  container.querySelectorAll(".year-chips").forEach((el) => {
    updateChipFade(el);
    if (!el.dataset.fadeBound) {
      el.dataset.fadeBound = "1";
      el.addEventListener("scroll", () => updateChipFade(el), { passive: true });
    }
  });
}

function formatDayHeading(ymd) {
  const d = new Date(`${ymd}T12:00:00`);
  const s = d.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function getWeekMeta(offset = 0) {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - etuWeekdayIndex(now) + offset * 7);
  monday.setHours(0, 0, 0, 0);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  let parity = "1";
  let weekNumber = 1;
  if (state.semester && state.semester.startDate) {
    const start = new Date(state.semester.startDate);
    const startMon = new Date(start);
    startMon.setDate(start.getDate() - etuWeekdayIndex(start));
    startMon.setHours(0, 0, 0, 0);
    const diffWeeks = Math.round((monday - startMon) / (7 * 86400000));
    weekNumber = diffWeeks + 1;
    parity = Math.abs(diffWeeks) % 2 === 0 ? "1" : "2";
  }

  const dates = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    dates.push(d);
  }

  const m1 = monday.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
  const m2 = sunday.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
  return {
    monday,
    dates,
    weekNumber,
    parity,
    rangeText: `${m1} – ${m2}`,
  };
}

function currentWeekParity() {
  return getWeekMeta(0).parity;
}

function isPermanentLeader() {
  return state.user?.groups?.[0]?.UserGroup?.role === "leader";
}

function canMarkLesson(lesson) {
  return lesson?.isGroupLeader === true || isPermanentLeader();
}

function isInstanceCounted(rep) {
  if (!rep) return false;
  const flags = [!!rep.groupLeaderReported, !!rep.teacherReported];
  if (rep.accessReported !== undefined && rep.accessReported !== null) {
    flags.push(!!rep.accessReported);
  }
  return flags.filter(Boolean).length / flags.length > 0.5;
}

function isLeaderOnlyMark(rep) {
  return !!rep && !!rep.groupLeaderReported && !rep.teacherReported && !rep.accessReported;
}

function subjectMeta(rawType) {
  const t = (rawType || "").trim();
  const low = t.toLowerCase();
  if (low === "лек" || low.includes("лекц")) {
    return { cls: "type-lec", pill: "pill-blue", label: "Лекция" };
  }
  if (low === "пр" || low.includes("практ") || low.includes("семин")) {
    return { cls: "type-pr", pill: "pill-green", label: "Практика" };
  }
  if (low === "лаб" || low.includes("лабор")) {
    return { cls: "type-lab", pill: "pill-orange", label: "Лабораторная" };
  }
  if (low.includes("курс")) {
    return { cls: "type-other", pill: "pill-purple", label: t };
  }
  return { cls: "type-other", pill: "pill-indigo", label: t || "Занятие" };
}

function userGroupNumber(u) {
  const g = u?.groups?.[0];
  return g?.name || g?.number || g?.title || null;
}

function fullName(u) {
  if (!u) return "";
  return [u.surname, u.name, u.midname].filter(Boolean).join(" ");
}

function shortName(u) {
  if (!u) return "";
  const n = u.name ? u.name[0] + "." : "";
  const m = u.midname ? u.midname[0] + "." : "";
  return [u.surname, n + m].filter(Boolean).join(" ");
}

function getNote(key) {
  return state.notes[key] || {
    attendedSelf: false,
    answeredTeacher: false,
    hasDebt: false,
    comment: "",
  };
}

function saveNote(key, note) {
  const empty =
    !note.attendedSelf &&
    !note.answeredTeacher &&
    !note.hasDebt &&
    !(note.comment || "").trim();
  if (empty) {
    delete state.notes[key];
  } else {
    state.notes[key] = { ...note, updatedAt: new Date().toISOString() };
  }
  localStorage.setItem(LS_NOTES, JSON.stringify(state.notes));
  render();
}

const __nativePending = new Map();
let __nativeSeq = 0;

function isNativeApp() {
  return !!(window.EtuAndroid || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.etuBridge));
}

function isLocalHostOrigin() {
  const host = (window.location.hostname || "").toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".local")) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

window.__etuNativeResolveBase64 = function (id, status, base64Str) {
  const entry = __nativePending.get(id);
  if (!entry) return;
  __nativePending.delete(id);
  try {
    const bin = atob(base64Str || "");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const text = new TextDecoder("utf-8").decode(bytes);
    const data = text ? JSON.parse(text) : {};
    if (status >= 200 && status < 300) {
      entry.resolve(data);
    } else {
      const err = new Error(data.error || `Ошибка ${status}`);
      err.status = status;
      entry.reject(err);
    }
  } catch (e) {
    entry.reject(new Error("Ошибка обработки ответа приложения"));
  }
};

async function apiFetch(url, opts = {}) {
  if (isNativeApp()) {
    const id = String(++__nativeSeq);
    const method = (opts.method || "GET").toUpperCase();
    const body = opts.body ? String(opts.body) : "";
    return new Promise((resolve, reject) => {
      __nativePending.set(id, { resolve, reject });
      if (window.EtuAndroid) {
        window.EtuAndroid.request(id, method, url, body);
      } else {
        window.webkit.messageHandlers.etuBridge.postMessage({ id, method, url, body });
      }
    });
  }

  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Ошибка ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// --- Data Loading ---

async function bootstrap() {
  applyTheme(state.theme);
  const cachedSched = loadCache(`sched_${state.groupNumber}`, null);
  if (cachedSched && cachedSched.days) state.scheduleDays = cachedSched.days;
  state.exams = loadCache(`exams_${state.groupNumber}`, []);
  if (state.selectedTeacher?.id) {
    const cachedT = loadCache(`tsched_${state.selectedTeacher.id}`, null);
    if (cachedT) state.teacherScheduleDays = mergeTeacherSchedule(cachedT);
  }
  render();

  await Promise.allSettled([
    loadServerInfo(),
    loadSemesterAndGroups(),
    loadSchedule(state.groupNumber),
    restoreUser(),
    loadNativeInfo(),
  ]);
  state.authPending = false;
  render();
  syncNativeSchedule();
}

async function loadNativeInfo() {
  if (!isNativeApp()) return;
  try {
    const [info, settings] = await Promise.all([
      apiFetch("/api/native/info"),
      apiFetch("/api/native/settings").catch(() => null),
    ]);
    state.native = info;
    if (settings) state.nativeSettings = settings;
  } catch {}
}

function buildUpcomingNativeLessons() {
  const result = [];
  const seen = new Set();
  const now = Date.now();
  const horizon = now + 15 * 86400000;
  for (let wOff = 0; wOff <= 2; wOff++) {
    const wm = getWeekMeta(wOff);
    for (let dayIdx = 0; dayIdx < 6; dayIdx++) {
      const d = wm.dates[dayIdx];
      const y = d.getFullYear();
      const m = d.getMonth();
      const day = d.getDate();
      const raw = state.scheduleDays[String(dayIdx)]?.lessons || [];
      for (const l of raw) {
        if (l.week && l.week !== "0" && l.week !== wm.parity) continue;
        const sm = String(l.start_time || "").match(/^(\d{1,2}):(\d{2})$/);
        const em = String(l.end_time || "").match(/^(\d{1,2}):(\d{2})$/);
        if (!sm || !em) continue;
        // ETU расписание всегда в часовом поясе Москвы (UTC+3).
        const startMs = Date.UTC(y, m, day, Number(sm[1]) - 3, Number(sm[2]), 0);
        const endMs = Date.UTC(y, m, day, Number(em[1]) - 3, Number(em[2]), 0);
        if (endMs <= now - 3600000 || startMs > horizon) continue;
        const id = `${y}-${m + 1}-${day}_${l.start_time}_${l.name || ""}`;
        if (seen.has(id)) continue;
        seen.add(id);
        result.push({
          id,
          startMs,
          endMs,
          title: l.name || "Занятие",
          kind: subjectMeta(l.subjectType).label,
          room: l.room || "",
          teacher: [l.teacher, l.second_teacher].filter(Boolean).join(", "),
        });
      }
    }
  }
  result.sort((a, b) => a.startMs - b.startMs);
  return result;
}

async function syncNativeSchedule(showToast = false) {
  if (!isNativeApp()) return;
  try {
    const lessons = buildUpcomingNativeLessons();
    await apiFetch("/api/native/sync", {
      method: "POST",
      body: JSON.stringify({ group: state.groupNumber, lessons }),
    });
    if (showToast) {
      toast(`Виджет обновлён (пар: ${lessons.length})`, "success");
    }
  } catch (e) {
    if (showToast) toast(e.message || "Не удалось обновить виджет", "error");
  }
}

async function loadServerInfo() {
  if (isNativeApp() || !isLocalHostOrigin()) return;
  try {
    state.serverInfo = await apiFetch("/api/info");
  } catch {}
}

async function loadSemesterAndGroups() {
  try {
    const [sem, facs] = await Promise.all([
      apiFetch("/api/public/semester"),
      apiFetch("/api/public/groups"),
    ]);
    state.semester = sem;
    state.faculties = facs;
    saveCache("semester", sem);
    saveCache("faculties", facs);
  } catch {}
}

async function loadSchedule(groupNum = state.groupNumber) {
  state.loading.schedule = true;
  state.errors.schedule = null;
  render();
  try {
    const [schedObj, examObj] = await Promise.all([
      apiFetch(`/api/public/schedule?group=${encodeURIComponent(groupNum)}`),
      apiFetch(`/api/public/exam?group=${encodeURIComponent(groupNum)}`),
    ]);
    const payload = schedObj[groupNum] || Object.values(schedObj)[0] || { days: {} };
    state.scheduleDays = payload.days || {};
    state.exams = (examObj[groupNum] || Object.values(examObj)[0] || []).slice().sort((a, b) => {
      return (a.timestamp || 9999999999) - (b.timestamp || 9999999999);
    });
    saveCache(`sched_${groupNum}`, payload);
    saveCache(`exams_${groupNum}`, state.exams);
    syncNativeSchedule();
  } catch (e) {
    state.errors.schedule = e.message;
  } finally {
    state.loading.schedule = false;
    render();
  }
}

async function loadTeachers() {
  if (state.loading.teachers) return;
  state.loading.teachers = true;
  render();
  try {
    const raw = await apiFetch("/api/public/teachers");
    const arr = (Array.isArray(raw) ? raw : []).map((t) => ({
      id: t.id,
      initials: t.initials || shortName(t),
      fullName: [t.surname, t.name, t.midname].filter(Boolean).join(" ").trim() || t.initials || "",
    }));
    arr.sort((a, b) => a.fullName.localeCompare(b.fullName, "ru"));
    state.teachers = arr;
    saveCache("teachers", arr);
  } catch (e) {
    toast(e.message || "Не удалось загрузить список преподавателей", "error");
  } finally {
    state.loading.teachers = false;
    render();
  }
}

function mergeTeacherSchedule(rawObj) {
  const days = {};
  for (let i = 0; i < 6; i++) {
    days[String(i)] = { lessons: [] };
  }
  const buckets = new Map();
  for (const [gNum, gData] of Object.entries(rawObj || {})) {
    const gDays = gData?.days || {};
    for (let i = 0; i < 6; i++) {
      const dk = String(i);
      const lessons = gDays[dk]?.lessons || [];
      for (const l of lessons) {
        const key = `${dk}|${l.week || "0"}|${l.start_time || ""}|${l.end_time || ""}|${l.name || ""}|${l.subjectType || ""}|${l.room || ""}`;
        let item = buckets.get(key);
        if (!item) {
          item = { dayKey: dk, lesson: { ...l, groups: [] } };
          buckets.set(key, item);
          days[dk].lessons.push(item.lesson);
        }
        const label = gData?.group || gNum;
        if (label && !item.lesson.groups.includes(label)) {
          item.lesson.groups.push(label);
        }
      }
    }
  }
  for (let i = 0; i < 6; i++) {
    const dk = String(i);
    days[dk].lessons.forEach((l) => l.groups.sort((a, b) => String(a).localeCompare(String(b), "ru")));
    days[dk].lessons.sort(
      (a, b) =>
        (a.start_time_seconds ?? 0) - (b.start_time_seconds ?? 0) ||
        String(a.start_time || "").localeCompare(String(b.start_time || ""))
    );
  }
  return days;
}

async function loadTeacherSchedule(teacher = state.selectedTeacher) {
  if (!teacher?.id) return;
  state.loading.teacherSchedule = true;
  state.errors.teacherSchedule = null;
  render();
  try {
    const raw = await apiFetch(`/api/public/teacher-schedule?teacherId=${encodeURIComponent(teacher.id)}`);
    saveCache(`tsched_${teacher.id}`, raw);
    if (state.selectedTeacher?.id === teacher.id) {
      state.teacherScheduleDays = mergeTeacherSchedule(raw);
    }
  } catch (e) {
    state.errors.teacherSchedule = e.message;
  } finally {
    state.loading.teacherSchedule = false;
    render();
  }
}

function selectTeacher(t) {
  state.selectedTeacher = { id: t.id, initials: t.initials, fullName: t.fullName };
  localStorage.setItem(LS_TEACHER, JSON.stringify(state.selectedTeacher));
  const cached = loadCache(`tsched_${t.id}`, null);
  state.teacherScheduleDays = cached ? mergeTeacherSchedule(cached) : {};
  loadTeacherSchedule(state.selectedTeacher);
}

function getGroupTeacherHints() {
  if (!state.teachers.length) return [];
  const names = new Set();
  for (const d of Object.values(state.scheduleDays || {})) {
    for (const l of d?.lessons || []) {
      if (l.teacher) names.add(l.teacher.trim());
      if (l.second_teacher) names.add(l.second_teacher.trim());
    }
  }
  const byFull = new Map();
  for (const t of state.teachers) {
    const k = t.fullName.toLowerCase();
    if (!byFull.has(k)) byFull.set(k, t);
  }
  const matched = [];
  const seenIds = new Set();
  for (const n of names) {
    const t = byFull.get(n.toLowerCase());
    if (t && !seenIds.has(t.id)) {
      seenIds.add(t.id);
      matched.push(t);
    }
  }
  return matched.sort((a, b) => a.fullName.localeCompare(b.fullName, "ru")).slice(0, 8);
}

const ETU_TIME_SLOTS = [
  { id: "0", s: "08:00", e: "09:30", ss: 28800, es: 34200, label: "1 пара 08:00" },
  { id: "1", s: "09:50", e: "11:20", ss: 35400, es: 40800, label: "2 пара 09:50" },
  { id: "2", s: "11:40", e: "13:10", ss: 42000, es: 47400, label: "3 пара 11:40" },
  { id: "3", s: "13:40", e: "15:10", ss: 49200, es: 54600, label: "4 пара 13:40" },
  { id: "4", s: "15:30", e: "17:00", ss: 55800, es: 61200, label: "5 пара 15:30" },
  { id: "5", s: "17:20", e: "18:50", ss: 62400, es: 67800, label: "6 пара 17:20" },
  { id: "6", s: "19:05", e: "20:35", ss: 68700, es: 74100, label: "7 пара 19:05" },
  { id: "7", s: "20:50", e: "22:20", ss: 75000, es: 80400, label: "8 пара 20:50" },
];

async function loadFreeRooms(dayIdx, weekStr, force = false) {
  const key = `${dayIdx}:${weekStr}`;
  if (!force && state.roomsCache[key]) {
    state.roomsData = state.roomsCache[key];
    return;
  }
  if (state.loading.rooms) return;
  state.loading.rooms = true;
  state.errors.rooms = null;
  render();
  try {
    const data = await apiFetch(
      `/api/public/free-rooms?day=${encodeURIComponent(dayIdx)}&week=${encodeURIComponent(weekStr)}`
    );
    state.roomsCache[key] = data;
    state.roomsData = data;
  } catch (e) {
    state.errors.rooms = e.message;
  } finally {
    state.loading.rooms = false;
    render();
  }
}

async function restoreUser() {
  try {
    const data = await apiFetch("/api/auth/me");
    state.user = data.user || null;
    state.lkConnected = !!data.lkConnected;
    state.authPending = false;
    if (state.user) localStorage.setItem(LS_HAD_USER, "1");
    else localStorage.removeItem(LS_HAD_USER);
    render();
    const grpNum = userGroupNumber(state.user);
    if (grpNum && grpNum !== state.groupNumber) {
      state.groupNumber = grpNum;
      localStorage.setItem(LS_GROUP, grpNum);
      loadSchedule(grpNum);
    }
    await loadAttendance();
    if (state.lkConnected) {
      loadLkData();
    }
  } catch (e) {
    state.user = null;
    state.lkConnected = false;
    state.authPending = false;
  }
}

async function loadLkData(force = false) {
  if (!state.user || !state.lkConnected) return;
  if (!force && (state.lkGradebook || state.lkHostel || state.lkNotifications || state.lkCounters || state.lkMedical)) return;
  state.loading.lk = true;
  render();
  try {
    const [gb, hs, sc, nf, cnt, med, mx] = await Promise.allSettled([
      apiFetch("/api/lk/gradebook"),
      apiFetch("/api/lk/hostel"),
      apiFetch("/api/lk/scholarships"),
      apiFetch("/api/lk/notifications"),
      apiFetch("/api/lk/counters"),
      apiFetch("/api/lk/medical"),
      apiFetch("/api/lk/max-link"),
    ]);
    if (gb.status === "fulfilled") state.lkGradebook = gb.value;
    if (hs.status === "fulfilled") state.lkHostel = hs.value;
    if (sc.status === "fulfilled") state.lkScholarships = sc.value;
    if (nf.status === "fulfilled") state.lkNotifications = nf.value;
    if (cnt.status === "fulfilled") state.lkCounters = cnt.value;
    if (med.status === "fulfilled") state.lkMedical = med.value;
    if (mx.status === "fulfilled") state.lkMaxLink = mx.value;
    if (
      gb.status === "rejected" &&
      gb.reason?.status === 401 &&
      hs.status === "rejected" &&
      hs.reason?.status === 401
    ) {
      state.lkConnected = false;
    }
  } finally {
    state.loading.lk = false;
    render();
  }
}

async function loadAttendance() {
  if (!state.user) return;
  state.loading.attendance = true;
  state.errors.attendance = null;
  render();
  try {
    const data = await apiFetch(`/api/attendance/check-in?date=${ymdLocal(new Date())}`);
    state.weekLessons = (Array.isArray(data) ? data : []).sort(
      (a, b) => new Date(a.start) - new Date(b.start)
    );
    if (isPermanentLeader()) {
      await loadLeaderExtras();
    }
  } catch (e) {
    if (e.status === 401) state.user = null;
    state.errors.attendance = e.message;
  } finally {
    state.loading.attendance = false;
    render();
  }
}

async function loadLeaderExtras() {
  try {
    const [students, transfers] = await Promise.all([
      apiFetch("/api/attendance/leader-group"),
      apiFetch("/api/attendance/leader-transfers"),
    ]);
    state.myGroupStudents = (students || []).sort((a, b) => fullName(a).localeCompare(fullName(b), "ru"));
    state.leaderTransfers = Array.isArray(transfers) ? transfers : [];
  } catch {}
}

async function loadStats() {
  if (!state.user) return;
  state.loading.stats = true;
  state.errors.stats = null;
  render();
  try {
    const stats = await apiFetch("/api/attendance/stats/student");
    state.studentStats = (Array.isArray(stats) ? stats : []).sort((a, b) =>
      (a.title || "").localeCompare(b.title || "", "ru")
    );
    const gid = state.user?.groups?.[0]?.id;
    if (isPermanentLeader() && gid) {
      try {
        state.groupStats = await apiFetch(`/api/attendance/stats/group/${gid}`);
      } catch {}
    }
  } catch (e) {
    state.errors.stats = e.message;
  } finally {
    state.loading.stats = false;
    state.statsLoaded = true;
    render();
  }
}

async function loadPacs() {
  if (!state.user) return;
  state.loading.pacs = true;
  state.errors.pacs = null;
  render();
  try {
    const data = await apiFetch("/api/attendance/pacs");
    state.pacsRecords = data.rows || [];
  } catch (e) {
    state.errors.pacs = e.message;
  } finally {
    state.loading.pacs = false;
    render();
  }
}

// --- Auth Actions ---

async function submitLogin(email, password) {
  state.loading.login = true;
  state.errors.login = null;
  render();
  try {
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    state.user = res.user;
    state.lkConnected = !!res.lkConnected;
    localStorage.setItem(LS_HAD_USER, "1");
    closeSheet();
    toast("Вы вошли через ETU ID", "success");
    const grpNum = userGroupNumber(state.user);
    if (grpNum) {
      state.groupNumber = grpNum;
      localStorage.setItem(LS_GROUP, grpNum);
      await loadSchedule(grpNum);
    }
    await Promise.allSettled([loadAttendance(), loadStats(), loadPacs(), loadLkData(true)]);
  } catch (e) {
    state.errors.login = e.message;
  } finally {
    state.loading.login = false;
    render();
  }
}

async function submitCookieLogin(cookieVal) {
  state.loading.login = true;
  state.errors.login = null;
  render();
  try {
    const res = await apiFetch("/api/auth/cookie", {
      method: "POST",
      body: JSON.stringify({ cookie: cookieVal }),
    });
    state.user = res.user;
    state.lkConnected = !!res.lkConnected;
    localStorage.setItem(LS_HAD_USER, "1");
    closeSheet();
    toast("Вход выполнен", "success");
    const grpNum = userGroupNumber(state.user);
    if (grpNum) {
      state.groupNumber = grpNum;
      localStorage.setItem(LS_GROUP, grpNum);
      await loadSchedule(grpNum);
    }
    await Promise.allSettled([loadAttendance(), loadStats(), loadPacs(), loadLkData(true)]);
  } catch (e) {
    state.errors.login = e.message;
  } finally {
    state.loading.login = false;
    render();
  }
}

async function logout() {
  await apiFetch("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
  state.user = null;
  localStorage.removeItem(LS_HAD_USER);
  state.lkConnected = false;
  state.lkMyUserId = null;
  state.lkGradebook = null;
  state.lkHostel = null;
  state.lkScholarships = null;
  state.lkNotifications = null;
  state.lkCounters = null;
  state.lkMessages = null;
  state.lkAnnouncements = null;
  state.lkMedical = null;
  state.lkMaxLink = null;
  state.weekLessons = [];
  state.studentStats = [];
  state.statsLoaded = false;
  state.groupStats = null;
  state.pacsRecords = [];
  state.myGroupStudents = [];
  state.leaderTransfers = [];
  toast("Вы вышли из аккаунта");
  render();
}

// --- Sheets ---

let savedScrollY = 0;

function openSheet(title, renderFn, rightBtnHtml = "") {
  const backdrop = document.getElementById("sheet-backdrop");
  const panel = document.getElementById("sheet-panel");
  const wasOpen = !backdrop.classList.contains("hidden");
  if (!wasOpen) {
    savedScrollY = window.scrollY || window.pageYOffset || 0;
    document.body.style.position = "fixed";
    document.body.style.top = `-${savedScrollY}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
  }
  panel.style.transition = "";
  panel.style.transform = "";
  backdrop.style.background = "";
  document.getElementById("sheet-title").textContent = title;
  document.getElementById("sheet-right-action").innerHTML = rightBtnHtml;
  const body = document.getElementById("sheet-body");
  body.innerHTML = "";
  renderFn(body);
  document.body.classList.add("sheet-open");
  backdrop.classList.remove("hidden");
}

function closeSheet() {
  const backdrop = document.getElementById("sheet-backdrop");
  const panel = document.getElementById("sheet-panel");
  if (backdrop.classList.contains("hidden")) return;
  document.body.classList.remove("sheet-open");
  backdrop.classList.add("hidden");
  panel.style.transition = "";
  panel.style.transform = "";
  backdrop.style.background = "";
  document.body.style.position = "";
  document.body.style.top = "";
  document.body.style.left = "";
  document.body.style.right = "";
  document.body.style.width = "";
  window.scrollTo(0, savedScrollY);
}

window.__etuHandleBack = function () {
  const lb = document.getElementById("img-lightbox");
  if (lb && !lb.classList.contains("hidden")) {
    closeImageLightbox();
    return true;
  }
  const backdrop = document.getElementById("sheet-backdrop");
  if (backdrop && !backdrop.classList.contains("hidden")) {
    closeSheet();
    return true;
  }
  return false;
};

function openLoginSheet() {
  openSheet("Вход через ETU ID", (body) => {
    body.innerHTML = `
      <div class="small muted">Используется официальный вход <b>id.etu.ru</b>. Пароль не сохраняется на сервере.</div>
      <form id="etu-login-form" class="form-stack">
        <input class="input" id="login-email" type="email" autocomplete="email" placeholder="Почта ETU ID (например, user@etu.ru)" required />
        <input class="input" id="login-pass" type="password" autocomplete="current-password" placeholder="Пароль" required />
        <div id="login-err-slot"></div>
        <button class="btn btn-primary btn-full" type="submit" id="login-submit-btn">Войти через ETU ID</button>
      </form>
      <details style="margin-top:6px;">
        <summary class="small muted" style="cursor:pointer;">Запасной способ: вход по cookie</summary>
        <div class="form-stack" style="margin-top:8px;">
          <input class="input" id="cookie-val-input" type="text" placeholder="Значение connect.digital-attendance" />
          <button class="btn btn-soft btn-full" id="cookie-login-btn" type="button">Войти по cookie</button>
        </div>
      </details>
    `;
    document.getElementById("etu-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("login-email").value.trim();
      const pass = document.getElementById("login-pass").value;
      const btn = document.getElementById("login-submit-btn");
      btn.disabled = true;
      btn.textContent = "Входим в ETU ID...";
      await submitLogin(email, pass);
      if (state.errors.login && document.getElementById("login-err-slot")) {
        document.getElementById("login-err-slot").innerHTML = `<div class="error-box">${esc(state.errors.login)}</div>`;
        btn.disabled = false;
        btn.textContent = "Войти через ETU ID";
      }
    });
    document.getElementById("cookie-login-btn").addEventListener("click", async () => {
      const val = document.getElementById("cookie-val-input").value.trim();
      await submitCookieLogin(val);
      if (state.errors.login && document.getElementById("login-err-slot")) {
        document.getElementById("login-err-slot").innerHTML = `<div class="error-box">${esc(state.errors.login)}</div>`;
      }
    });
  });
}

function openNoteSheet(noteKey, title, subtitle) {
  const note = { ...getNote(noteKey) };
  openSheet(
    "Отметка по паре",
    (body) => {
      body.innerHTML = `
        <div>
          <div style="font-weight:700;font-size:15px;">${esc(title)}</div>
          ${subtitle ? `<div class="small muted" style="margin-top:2px;">${esc(subtitle)}</div>` : ""}
        </div>
        <div class="card" style="padding:2px 12px;">
          <label class="toggle-row">
            <span>✓ Был на паре</span>
            <input class="switch-input" id="n-attended" type="checkbox" ${note.attendedSelf ? "checked" : ""} />
          </label>
          <label class="toggle-row">
            <span>✋ Ответил преподавателю / сдал работу</span>
            <input class="switch-input" id="n-answered" type="checkbox" ${note.answeredTeacher ? "checked" : ""} />
          </label>
          <label class="toggle-row">
            <span>⚠️ Нужно досдать / долг</span>
            <input class="switch-input" id="n-debt" type="checkbox" ${note.hasDebt ? "checked" : ""} />
          </label>
        </div>
        <textarea class="textarea" id="n-comment" placeholder="Заметка к паре (что спросили, что подготовить к следующей...)">${esc(note.comment || "")}</textarea>
        <button class="btn btn-danger btn-full" id="n-clear" type="button">Очистить отметки</button>
      `;
      document.getElementById("n-clear").onclick = () => {
        saveNote(noteKey, { attendedSelf: false, answeredTeacher: false, hasDebt: false, comment: "" });
        closeSheet();
        toast("Отметка очищена");
      };
    },
    `<button class="sheet-text-btn" id="n-save" type="button" style="font-weight:700;">Сохранить</button>`
  );
  document.getElementById("n-save").onclick = () => {
    saveNote(noteKey, {
      attendedSelf: document.getElementById("n-attended").checked,
      answeredTeacher: document.getElementById("n-answered").checked,
      hasDebt: document.getElementById("n-debt").checked,
      comment: document.getElementById("n-comment").value,
    });
    closeSheet();
    toast("Сохранено", "success");
  };
}

async function openLeaderMarkSheet(lesson, readOnly = false) {
  let students = [];
  let hasHints = false;
  let search = "";

  openSheet(
    lesson.lesson?.title || (readOnly ? "Отметки группы" : "Отметка группы"),
    (body) => {
      body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем список группы...</div>`;
    },
    readOnly ? "" : `<button class="sheet-text-btn" id="lm-save" type="button" style="font-weight:700;" disabled>Сохранить</button>`
  );

  try {
    const gid = state.user?.groups?.[0]?.id || "";
    const resp = await apiFetch(
      `/api/attendance/leader/${encodeURIComponent(lesson.id)}?groupId=${encodeURIComponent(gid)}`
    );
    students = (resp.users || []).slice().sort((a, b) => fullName(a.user).localeCompare(fullName(b.user), "ru"));
    hasHints = !!resp.hasHints || students.some((s) => s.teacherReported || s.accessReported);
  } catch (e) {
    document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
    return;
  }

  if (document.getElementById("sheet-backdrop").classList.contains("hidden")) return; // closed while loading

  const saveBtn = document.getElementById("lm-save");
  if (!readOnly && saveBtn) {
    saveBtn.disabled = false;
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        await apiFetch(`/api/attendance/leader/${encodeURIComponent(lesson.id)}`, {
          method: "POST",
          body: JSON.stringify({
            users: students.map((s) => ({
              user: { id: s.user.id },
              groupLeaderReported: !!s.groupLeaderReported,
            })),
          }),
        });
        closeSheet();
        toast("Посещаемость группы сохранена", "success");
        await loadAttendance();
      } catch (e) {
        toast(e.message, "error");
        saveBtn.disabled = false;
      }
    };
  }

  const lessonDay = ymdLocal(new Date(lesson.start));
  const lessonStartMs = new Date(lesson.start).getTime();
  const prevLesson = !readOnly
    ? state.weekLessons
        .filter(
          (x) =>
            String(x.id) !== String(lesson.id) &&
            ymdLocal(new Date(x.start)) === lessonDay &&
            new Date(x.start).getTime() < lessonStartMs
        )
        .sort((a, b) => new Date(b.start) - new Date(a.start))[0] || null
    : null;

  const body = document.getElementById("sheet-body");
  body.innerHTML = `
    ${
      readOnly
        ? `<div class="pill pill-gray" style="align-self:flex-start;">🔒 Срок отметки истёк — только просмотр</div>`
        : ""
    }
    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
      <span class="small muted" id="lm-count" style="font-weight:700;"></span>
      <span class="spacer"></span>
      ${
        readOnly
          ? ""
          : `${prevLesson ? `<button class="btn btn-soft btn-sm" id="lm-prev" type="button" title="Скопировать отметки с пары ${esc(formatTime(prevLesson.start))}">Как на прошлой</button>` : ""}
             ${hasHints ? `<button class="btn btn-soft btn-sm" id="lm-hints" type="button" title="Выделить тех, кого отметил преподаватель или СКУД">П / СКУД</button>` : ""}
             <button class="btn btn-soft btn-sm" id="lm-all" type="button">Все</button>
             <button class="btn btn-soft btn-sm" id="lm-none" type="button">Сброс</button>`
      }
    </div>
    <input class="input" id="lm-search" type="search" placeholder="Поиск по фамилии" value="" />
    ${hasHints ? `<div class="small muted">Подсказки справа: <b>П</b> — преподаватель, <b>Т</b> — турникет СКУД</div>` : ""}
    <div id="lm-rows" class="sheet-scroll-list"></div>
  `;

  function renderRows() {
    const count = students.filter((s) => s.groupLeaderReported).length;
    document.getElementById("lm-count").textContent = `Отмечено: ${count} из ${students.length}`;
    const q = search.trim().toLowerCase();
    const visible = students
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => !q || fullName(s.user).toLowerCase().includes(q));

    const rowsEl = document.getElementById("lm-rows");
    rowsEl.innerHTML = visible
      .map(
        ({ s, idx }) => `
        <div class="check-row ${s.groupLeaderReported ? "checked" : ""}" data-idx="${idx}" style="${readOnly ? "cursor:default;" : ""}">
          <div class="check-circle">${s.groupLeaderReported ? "✓" : ""}</div>
          <span style="flex:1;min-width:0;">${esc(fullName(s.user))}</span>
          ${
            hasHints
              ? `<span class="mini-dots">
                  <span class="mini-dot ${s.teacherReported ? "on-green" : ""}">П</span>
                  <span class="mini-dot ${s.accessReported ? "on-purple" : ""}">Т</span>
                </span>`
              : ""
          }
        </div>
      `
      )
      .join("");

    if (!readOnly) {
      rowsEl.querySelectorAll(".check-row").forEach((row) => {
        row.onclick = () => {
          const idx = Number(row.dataset.idx);
          students[idx].groupLeaderReported = !students[idx].groupLeaderReported;
          renderRows();
        };
      });
    }
  }

  document.getElementById("lm-search").oninput = (e) => {
    search = e.target.value;
    renderRows();
  };
  if (!readOnly) {
    if (document.getElementById("lm-prev") && prevLesson) {
      document.getElementById("lm-prev").onclick = async () => {
        const prevBtn = document.getElementById("lm-prev");
        prevBtn.disabled = true;
        try {
          const prevResp = await apiFetch(`/api/attendance/leader/${encodeURIComponent(prevLesson.id)}`);
          const prevSet = new Set(
            (prevResp.users || []).filter((u) => u.groupLeaderReported && u.user?.id).map((u) => u.user.id)
          );
          let copied = 0;
          students.forEach((s) => {
            const mark = !!(s.user?.id && prevSet.has(s.user.id));
            s.groupLeaderReported = mark;
            if (mark) copied++;
          });
          renderRows();
          if (copied > 0) {
            toast(`Скопировано с пары ${formatTime(prevLesson.start)} (${copied} чел.)`, "success");
          } else {
            toast(`На паре ${formatTime(prevLesson.start)} никто не отмечен`);
          }
        } catch (err) {
          toast(err.message || "Не удалось загрузить прошлую пару", "error");
        } finally {
          prevBtn.disabled = false;
        }
      };
    }
    if (document.getElementById("lm-hints")) {
      document.getElementById("lm-hints").onclick = () => {
        let matched = 0;
        students.forEach((s) => {
          if (s.teacherReported || s.accessReported) {
            s.groupLeaderReported = true;
            matched++;
          }
        });
        renderRows();
        toast(`Выделено по П/СКУД: ${matched}`);
      };
    }
    document.getElementById("lm-all").onclick = () => {
      students.forEach((s) => (s.groupLeaderReported = true));
      renderRows();
    };
    document.getElementById("lm-none").onclick = () => {
      students.forEach((s) => (s.groupLeaderReported = false));
      renderRows();
    };
  }
  renderRows();
}

async function openTransferLeaderSheet() {
  if (!state.myGroupStudents.length) {
    await loadLeaderExtras();
  }
  const today = ymdLocal(new Date());
  let selectedStudentId = "";
  let pickerOpen = false;
  let pickerQuery = "";
  openSheet("Передача прав старосты", (body) => {
    const active = state.leaderTransfers[0];
    body.innerHTML = `
      ${
        active
          ? `<div class="card">
              <div class="small muted">Текущий временный староста</div>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-top:6px;">
                <b>${esc(fullName(active.user))}</b>
                <button class="btn btn-danger btn-sm" id="tl-revoke" type="button">Забрать</button>
              </div>
            </div>`
          : ""
      }
      <form id="tl-form" class="form-stack">
        <label class="small muted">Одногруппник</label>
        <div class="custom-picker" id="tl-picker">
          <button class="picker-trigger" id="tl-picker-btn" type="button">
            <span id="tl-picker-label" class="muted">Выберите студента</span>
            <span>▾</span>
          </button>
          <div class="picker-menu hidden" id="tl-picker-menu">
            <input class="input" id="tl-picker-search" type="search" placeholder="Поиск по ФИО..." style="padding:8px 10px;font-size:13px;" />
            <div class="picker-list" id="tl-picker-list"></div>
          </div>
        </div>
        <label class="small muted">С даты</label>
        <input class="input" id="tl-start" type="date" value="${today}" required />
        <label class="small muted">По дату</label>
        <input class="input" id="tl-end" type="date" value="${today}" required />
        <button class="btn btn-indigo btn-full" id="tl-submit" type="submit">Передать права</button>
      </form>
    `;
    const pickerBtn = document.getElementById("tl-picker-btn");
    const pickerLbl = document.getElementById("tl-picker-label");
    const pickerMenu = document.getElementById("tl-picker-menu");
    const pickerSearch = document.getElementById("tl-picker-search");
    const pickerList = document.getElementById("tl-picker-list");

    function renderStudentOptions() {
      const q = pickerQuery.trim().toLowerCase();
      const filtered = state.myGroupStudents.filter((u) => !q || fullName(u).toLowerCase().includes(q));
      pickerList.innerHTML = !filtered.length
        ? `<div class="small muted center" style="padding:8px;">Никого не найдено</div>`
        : filtered
            .map(
              (u) => `
          <button class="picker-opt ${String(u.id) === selectedStudentId ? "active" : ""}" data-uid="${u.id}" type="button">
            <span>${esc(fullName(u))}</span>
            ${String(u.id) === selectedStudentId ? `<span>✓</span>` : ""}
          </button>
        `
            )
            .join("");
      pickerList.querySelectorAll("[data-uid]").forEach((opt) => {
        opt.onclick = () => {
          selectedStudentId = String(opt.dataset.uid);
          const stu = state.myGroupStudents.find((x) => String(x.id) === selectedStudentId);
          pickerLbl.textContent = stu ? fullName(stu) : "Выберите студента";
          pickerLbl.classList.toggle("muted", !stu);
          pickerOpen = false;
          pickerMenu.classList.add("hidden");
          renderStudentOptions();
        };
      });
    }

    pickerBtn.onclick = () => {
      pickerOpen = !pickerOpen;
      pickerMenu.classList.toggle("hidden", !pickerOpen);
      if (pickerOpen) pickerSearch.focus();
    };
    pickerSearch.oninput = (e) => {
      pickerQuery = e.target.value;
      renderStudentOptions();
    };
    renderStudentOptions();

    const revokeBtn = document.getElementById("tl-revoke");
    if (revokeBtn) {
      revokeBtn.onclick = async () => {
        revokeBtn.disabled = true;
        try {
          await apiFetch("/api/attendance/leader-transfers", { method: "DELETE" });
          state.leaderTransfers = [];
          closeSheet();
          toast("Права старосты возвращены", "success");
          render();
        } catch (e) {
          toast(e.message, "error");
          revokeBtn.disabled = false;
        }
      };
    }
    document.getElementById("tl-form").onsubmit = async (e) => {
      e.preventDefault();
      if (!selectedStudentId) {
        toast("Выберите студента из списка", "error");
        return;
      }
      const userId = Number(selectedStudentId);
      const startDate = document.getElementById("tl-start").value;
      const endDate = document.getElementById("tl-end").value;
      const btn = document.getElementById("tl-submit");
      btn.disabled = true;
      try {
        const updated = await apiFetch("/api/attendance/leader-transfers", {
          method: "POST",
          body: JSON.stringify({ userId, startDate, endDate }),
        });
        state.leaderTransfers = Array.isArray(updated) ? updated : [];
        closeSheet();
        toast("Права старосты переданы", "success");
        render();
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    };
  });
}

function openGroupPickerSheet() {
  let query = "";
  const expandedFaculties = new Set();
  const expandedCourses = new Set();

  openSheet("Выбор группы", (body) => {
    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span class="small muted">Выберите факультет и курс или введите номер</span>
        <span class="pill pill-blue">Текущая: ${esc(state.groupNumber)}</span>
      </div>
      <input class="input" id="gp-search" type="search" placeholder="Номер группы или факультет (например, 4101)" value="" />
      <div id="gp-list" class="sheet-scroll-list"></div>
    `;

    function drawList() {
      const q = query.trim().toLowerCase();
      const facultiesData = [];
      for (const fac of state.faculties || []) {
        const facMatches = q && fac.title.toLowerCase().includes(q);
        const map = new Map();
        for (const dep of fac.departments || []) {
          for (const g of dep.groups || []) {
            if (!q || facMatches || g.number.toLowerCase().includes(q)) {
              if (!map.has(g.number)) map.set(g.number, g);
            }
          }
        }
        if (!map.size) continue;

        const byCourse = new Map();
        for (const g of map.values()) {
          const c = g.course ? Number(g.course) : 0;
          if (!byCourse.has(c)) byCourse.set(c, []);
          byCourse.get(c).push(g);
        }
        const courses = Array.from(byCourse.entries())
          .sort((a, b) => {
            if (a[0] === 0) return 1;
            if (b[0] === 0) return -1;
            return a[0] - b[0];
          })
          .map(([courseNum, list]) => ({
            courseNum,
            label: courseNum > 0 ? `${courseNum} курс` : "Другое",
            groups: list.sort((a, b) => a.number.localeCompare(b.number)),
          }));

        facultiesData.push({
          id: String(fac.id ?? fac.title),
          title: fac.title,
          totalCount: map.size,
          courses,
        });
      }

      const listEl = document.getElementById("gp-list");
      listEl.innerHTML = !facultiesData.length
        ? `<div class="center muted" style="padding:20px;">Группы не найдены</div>`
        : facultiesData
            .map((fac) => {
              const facOpen = !!q || expandedFaculties.has(fac.id);
              return `
                <div class="folder-group">
                  <button class="folder-head" type="button" data-fac="${esc(fac.id)}">
                    <span>${facOpen ? "📂" : "📁"} ${esc(fac.title)}</span>
                    <span style="display:flex;align-items:center;gap:6px;">
                      <span class="pill pill-gray">${fac.totalCount}</span>
                      <span class="small muted">${facOpen ? "▲" : "▼"}</span>
                    </span>
                  </button>
                  ${
                    facOpen
                      ? `<div class="folder-body">
                          ${fac.courses
                            .map((c) => {
                              const cKey = `${fac.id}:${c.courseNum}`;
                              const courseOpen = !!q || expandedCourses.has(cKey);
                              return `
                                <div class="course-block">
                                  <button class="course-head" type="button" data-course="${esc(cKey)}">
                                    <span>${courseOpen ? "📂" : "📁"} ${esc(c.label)}</span>
                                    <span style="display:flex;align-items:center;gap:6px;">
                                      <span class="small muted">${c.groups.length} гр.</span>
                                      <span class="small muted">${courseOpen ? "▲" : "▼"}</span>
                                    </span>
                                  </button>
                                  ${
                                    courseOpen
                                      ? `<div class="group-chip-grid">
                                          ${c.groups
                                            .map(
                                              (g) => `
                                            <button class="group-chip ${g.number === state.groupNumber ? "active" : ""}" type="button" data-num="${esc(g.number)}">
                                              ${esc(g.number)}
                                            </button>
                                          `
                                            )
                                            .join("")}
                                        </div>`
                                      : ""
                                  }
                                </div>
                              `;
                            })
                            .join("")}
                        </div>`
                      : ""
                  }
                </div>
              `;
            })
            .join("");

      listEl.querySelectorAll("[data-fac]").forEach((btn) => {
        btn.onclick = () => {
          const fid = btn.dataset.fac;
          if (expandedFaculties.has(fid)) expandedFaculties.delete(fid);
          else expandedFaculties.add(fid);
          drawList();
        };
      });
      listEl.querySelectorAll("[data-course]").forEach((btn) => {
        btn.onclick = () => {
          const ck = btn.dataset.course;
          if (expandedCourses.has(ck)) expandedCourses.delete(ck);
          else expandedCourses.add(ck);
          drawList();
        };
      });
      listEl.querySelectorAll(".group-chip").forEach((el) => {
        el.onclick = async () => {
          state.groupNumber = el.dataset.num;
          localStorage.setItem(LS_GROUP, state.groupNumber);
          closeSheet();
          await loadSchedule(state.groupNumber);
          toast(`Выбрана группа ${state.groupNumber}`);
        };
      });
    }

    document.getElementById("gp-search").oninput = (e) => {
      query = e.target.value;
      drawList();
    };
    drawList();
  });
}

async function openTeacherPickerSheet() {
  let query = "";

  openSheet("Выбор преподавателя", (body) => {
    body.innerHTML = `
      <input class="input" id="tp-search" type="search" placeholder="Фамилия или имя (например, Пыко)" value="" />
      <div id="tp-quick"></div>
      <div id="tp-list" class="sheet-scroll-list"></div>
    `;

    function drawList() {
      const q = query.trim().toLowerCase();
      const quickEl = document.getElementById("tp-quick");
      const listEl = document.getElementById("tp-list");
      if (!listEl) return;

      if (!state.teachers.length && state.loading.teachers) {
        if (quickEl) quickEl.innerHTML = "";
        listEl.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем список преподавателей...</div>`;
        return;
      }

      const hints = !q ? getGroupTeacherHints() : [];
      if (quickEl) {
        quickEl.innerHTML = hints.length
          ? `<div class="small muted">Преподаватели группы ${esc(state.groupNumber)}</div>
             <div class="teacher-quick-chips">
               ${hints
                 .map(
                   (t) =>
                     `<button class="year-chip ${state.selectedTeacher?.id === t.id ? "active" : ""}" type="button" data-tid="${t.id}">${esc(t.initials)}</button>`
                 )
                 .join("")}
             </div>`
          : "";
        quickEl.querySelectorAll("[data-tid]").forEach((btn) => {
          btn.onclick = () => {
            const t = state.teachers.find((x) => x.id === Number(btn.dataset.tid));
            if (t) {
              closeSheet();
              selectTeacher(t);
            }
          };
        });
      }

      const filtered = state.teachers.filter(
        (t) => !q || t.fullName.toLowerCase().includes(q) || t.initials.toLowerCase().includes(q)
      );
      const shown = filtered.slice(0, 80);

      listEl.innerHTML = !shown.length
        ? `<div class="center muted" style="padding:20px;">Преподаватели не найдены</div>`
        : `<div class="card" style="padding:4px 12px;">
            ${shown
              .map(
                (t) => `
              <div class="list-item tp-row" data-tid="${t.id}" style="cursor:pointer;">
                <div style="min-width:0;">
                  <div style="font-size:14px;font-weight:700;">${esc(t.fullName)}</div>
                  <div class="small muted">${esc(t.initials)}</div>
                </div>
                ${state.selectedTeacher?.id === t.id ? `<span class="pill pill-blue">Выбран</span>` : `<span class="small muted">›</span>`}
              </div>
            `
              )
              .join("")}
           </div>` +
          (filtered.length > 80
            ? `<div class="small muted center" style="padding:8px 0;">Показано 80 из ${filtered.length} — уточните фамилию</div>`
            : "");

      listEl.querySelectorAll(".tp-row").forEach((row) => {
        row.onclick = () => {
          const t = state.teachers.find((x) => x.id === Number(row.dataset.tid));
          if (t) {
            closeSheet();
            selectTeacher(t);
          }
        };
      });
    }

    document.getElementById("tp-search").oninput = (e) => {
      query = e.target.value;
      drawList();
    };
    drawList();

    if (!state.teachers.length) {
      loadTeachers().then(() => drawList());
    }
  });
}

// --- Rendering ---

function unreadNotificationsCount() {
  const list = state.lkNotifications?.notifications || [];
  return list.filter((n) => !n.read_at).length;
}

function totalLkUnreadCount() {
  return (
    unreadNotificationsCount() +
    Number(state.lkCounters?.messages || 0) +
    Number(state.lkCounters?.announcements || 0)
  );
}

function weekShortLabel(wm) {
  return state.scheduleShowAllWeeks ? "Обе недели" : `Неделя ${wm.weekNumber} (${wm.parity}-я)`;
}

const REFRESH_SVG = `<svg class="refresh-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;

function refreshBtnHtml(id, isLoading = false, label = "Обновить") {
  return `<button class="btn btn-soft btn-sm btn-refresh ${isLoading ? "is-loading" : ""}" id="${id}" type="button">${REFRESH_SVG}<span>${esc(label)}</span></button>`;
}

function render() {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === state.tab);
  });

  const profileIcon = document.querySelector('.tab-btn[data-tab="profile"] .tab-icon');
  if (profileIcon) {
    const oldBadge = profileIcon.querySelector(".tab-badge");
    const unread = state.user ? totalLkUnreadCount() : 0;
    if (unread > 0) {
      if (oldBadge) {
        oldBadge.textContent = unread > 99 ? "99+" : String(unread);
      } else {
        const sp = document.createElement("span");
        sp.className = "tab-badge";
        sp.textContent = unread > 99 ? "99+" : String(unread);
        profileIcon.appendChild(sp);
      }
    } else if (oldBadge) {
      oldBadge.remove();
    }
  }

  const titleEl = document.getElementById("header-title");
  const subEl = document.getElementById("header-subtitle");
  const actionsEl = document.getElementById("header-actions");
  const main = document.getElementById("main-content");

  if (state.tab === "today") {
    titleEl.innerHTML = 'ЛЭТИ <span class="brand-pulse">Пульс</span>';
    subEl.textContent = state.user ? `${shortName(state.user)} • гр. ${state.groupNumber}` : `Гр. ${state.groupNumber} • гость`;
    actionsEl.innerHTML = state.user
      ? refreshBtnHtml("hdr-refresh", state.loading.attendance)
      : `<button class="btn btn-primary btn-sm" id="hdr-login">Войти</button>`;
    if (document.getElementById("hdr-refresh")) document.getElementById("hdr-refresh").onclick = () => loadAttendance();
    if (document.getElementById("hdr-login")) document.getElementById("hdr-login").onclick = () => openLoginSheet();
    renderToday(main);
  } else if (state.tab === "schedule") {
    const wm = getWeekMeta(state.scheduleWeekOffset);
    titleEl.textContent = "Расписание";
    if (state.scheduleMode === "teachers") {
      subEl.textContent = state.selectedTeacher
        ? `${weekShortLabel(wm)} • ${state.selectedTeacher.initials}`
        : "Поиск расписания преподавателя";
      actionsEl.innerHTML = `<button class="btn btn-soft btn-sm" id="hdr-teach">${state.selectedTeacher ? esc(state.selectedTeacher.initials) : "Преподаватель"} ▾</button>`;
      document.getElementById("hdr-teach").onclick = () => openTeacherPickerSheet();
    } else if (state.scheduleMode === "rooms") {
      subEl.textContent = `Неделя ${wm.weekNumber} (${wm.parity}-я) • свободные аудитории`;
      actionsEl.innerHTML = refreshBtnHtml("hdr-rooms-ref", state.loading.rooms);
      document.getElementById("hdr-rooms-ref").onclick = () =>
        loadFreeRooms(state.scheduleDay, wm.parity, true);
    } else {
      subEl.textContent = `${weekShortLabel(wm)} • гр. ${state.groupNumber}`;
      actionsEl.innerHTML = `<button class="btn btn-soft btn-sm" id="hdr-grp">Гр. ${esc(state.groupNumber)} ▾</button>`;
      document.getElementById("hdr-grp").onclick = () => openGroupPickerSheet();
    }
    renderSchedule(main);
  } else if (state.tab === "stats") {
    titleEl.textContent = "Статистика";
    subEl.textContent = state.user ? "Посещаемость за семестр" : "Требуется вход";
    actionsEl.innerHTML = state.user ? refreshBtnHtml("hdr-stats-ref", state.loading.stats) : "";
    if (document.getElementById("hdr-stats-ref")) document.getElementById("hdr-stats-ref").onclick = () => loadStats();
    renderStats(main);
  } else {
    titleEl.textContent = "Профиль";
    subEl.textContent = state.user ? fullName(state.user) : "Настройки и СКУД";
    actionsEl.innerHTML = "";
    renderProfile(main);
  }
  attachChipFades(main);
}

function renderToday(main) {
  if (state.authPending) {
    main.innerHTML = `<div class="card center muted" style="padding:28px 16px;">Загрузка…</div>`;
    return;
  }
  const seg = `
    <div class="segmented">
      ${[
        ["today", "Сегодня"],
        ["yesterday", "Вчера"],
        ["week", "Неделя"],
      ]
        .map(
          ([k, label]) =>
            `<button class="seg-btn ${state.todayFilter === k ? "active" : ""}" data-tf="${k}">${label}</button>`
        )
        .join("")}
    </div>
  `;

  if (!state.user) {
    const todayIdx = etuWeekdayIndex(new Date());
    const targetIdx = state.todayFilter === "yesterday" ? String((todayIdx + 6) % 7) : String(todayIdx);
    const parity = currentWeekParity();
    const lessons = (state.scheduleDays[targetIdx]?.lessons || []).filter(
      (l) => !l.week || l.week === parity || l.week === "0"
    );

    main.innerHTML = `
      ${seg}
      <div class="card">
        <div style="font-weight:700;font-size:16px;">Войдите через ETU ID</div>
        <p class="small muted" style="margin:6px 0 12px;">
          Откроются официальные отметки от преподавателя и старосты, статистика, проходы СКУД и журнал старосты.
        </p>
        <button class="btn btn-primary btn-full" id="t-login-btn">Войти через ETU ID</button>
      </div>
      <div class="section-label">${state.todayFilter === "yesterday" ? "Расписание на вчера" : "Расписание на сегодня"} (гр. ${esc(state.groupNumber)})</div>
      ${
        lessons.length
          ? lessons.map((l) => publicLessonCardHtml(l, targetIdx)).join("")
          : `<div class="card center muted">Пар по расписанию нет</div>`
      }
    `;
    bindTodayCommon(main);
    document.getElementById("t-login-btn").onclick = () => openLoginSheet();
    return;
  }

  const now = Date.now();
  const todayYmd = ymdLocal(new Date());
  const yestDate = new Date();
  yestDate.setDate(yestDate.getDate() - 1);
  const yestYmd = ymdLocal(yestDate);

  let bodyHtml = "";
  if (state.loading.attendance && !state.weekLessons.length) {
    bodyHtml = `<div class="card center muted">Загружаем пары и отметки...</div>`;
  } else if (state.todayFilter === "today") {
    const todayItems = state.weekLessons.filter((l) => ymdLocal(new Date(l.start)) === todayYmd);
    const current = todayItems.filter((l) => now >= new Date(l.start).getTime() && now <= new Date(l.end).getTime());
    const rest = todayItems.filter((l) => !current.includes(l));
    if (current.length) {
      bodyHtml += `<div class="section-label">🟢 Сейчас идёт</div>` + current.map((l) => attendanceCardHtml(l, true)).join("");
    }
    if (rest.length) {
      bodyHtml += `<div class="section-label">Занятия сегодня</div>` + rest.map((l) => attendanceCardHtml(l, false)).join("");
    }
    if (!todayItems.length) {
      bodyHtml += `<div class="card center muted">Сегодня занятий нет</div>`;
    }
  } else if (state.todayFilter === "yesterday") {
    const items = state.weekLessons.filter((l) => ymdLocal(new Date(l.start)) === yestYmd);
    bodyHtml = items.length
      ? `<div class="section-label">Занятия вчера</div>` + items.map((l) => attendanceCardHtml(l, false)).join("")
      : `<div class="card center muted">Вчера занятий не было</div>`;
  } else {
    const groups = {};
    for (const l of state.weekLessons) {
      const k = ymdLocal(new Date(l.start));
      if (!groups[k]) groups[k] = [];
      groups[k].push(l);
    }
    const keys = Object.keys(groups).sort();
    const weekNote = isPermanentLeader()
      ? `<div class="card small muted">ℹ️ На отметку посещаемости даются сутки. Для прошедших пар доступен только просмотр.</div>`
      : "";
    bodyHtml = keys.length
      ? weekNote +
        keys
          .map(
            (k) =>
              `<div class="section-label">${esc(formatDayHeading(k))}</div>` +
              groups[k].map((l) => attendanceCardHtml(l, now >= new Date(l.start).getTime() && now <= new Date(l.end).getTime())).join("")
          )
          .join("")
      : `<div class="card center muted">На этой неделе пар нет</div>`;
  }

  const leaderHtml = isPermanentLeader()
    ? `<div class="card leader-banner">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <b>👑 Режим старосты</b>
          <button class="btn btn-indigo btn-sm" id="t-transfer-btn" type="button">Передать права</button>
        </div>
        ${
          state.leaderTransfers[0]
            ? `<div class="small muted">Временный староста: <b>${esc(shortName(state.leaderTransfers[0].user))}</b></div>`
            : ""
        }
      </div>`
    : "";

  main.innerHTML = `
    ${seg}
    ${leaderHtml}
    ${state.errors.attendance ? `<div class="error-box">${esc(state.errors.attendance)}</div>` : ""}
    ${bodyHtml}
  `;
  bindTodayCommon(main);
  if (document.getElementById("t-transfer-btn")) {
    document.getElementById("t-transfer-btn").onclick = () => openTransferLeaderSheet();
  }
  main.querySelectorAll("[data-mark-id]").forEach((btn) => {
    btn.onclick = () => {
      const lesson = state.weekLessons.find((x) => String(x.id) === btn.dataset.markId);
      if (lesson) openLeaderMarkSheet(lesson, btn.dataset.readonly === "1");
    };
  });
}

function getCheckInWindowState(lesson, now = Date.now()) {
  const startMs = lesson.checkInStart ? new Date(lesson.checkInStart).getTime() : null;
  const deadlineMs = lesson.checkInDeadline ? new Date(lesson.checkInDeadline).getTime() : null;
  if (startMs && now < startMs) {
    return { state: "future", startMs, deadlineMs, minsLeft: null };
  }
  if (deadlineMs && now > deadlineMs) {
    return { state: "expired", startMs, deadlineMs, minsLeft: 0 };
  }
  const minsLeft = deadlineMs ? Math.max(0, Math.round((deadlineMs - now) / 60000)) : null;
  return { state: "open", startMs, deadlineMs, minsLeft };
}

function bindTodayCommon(main) {
  main.querySelectorAll("[data-tf]").forEach((b) => {
    b.onclick = () => {
      state.todayFilter = b.dataset.tf;
      render();
    };
  });
  bindNoteButtons(main);
}

function bindNoteButtons(container) {
  container.querySelectorAll("[data-note-key]").forEach((btn) => {
    btn.onclick = () => {
      openNoteSheet(btn.dataset.noteKey, btn.dataset.noteTitle || "Занятие", btn.dataset.noteSub || "");
    };
  });
}

function attendanceCardHtml(l, isCurrent) {
  const noteKey = `inst|${l.id}`;
  const note = getNote(noteKey);
  const now = Date.now();
  let statusPill = `<span class="pill pill-indigo">🕒 Ожидается</span>`;
  if (l.teacherReported) {
    statusPill = `<span class="pill pill-green">✓ Отмечен преподавателем</span>`;
  } else if (l.groupLeaderReported) {
    statusPill = `<span class="pill pill-blue">✓ Отмечен старостой</span>`;
  } else if (l.checkInStart && now > new Date(l.checkInStart).getTime()) {
    statusPill = `<span class="pill pill-gray">— Не отмечен</span>`;
  }

  const teachers = (l.teachers || []).map(shortName).filter(Boolean).join(", ");
  const st = formatTime(l.start);
  const en = formatTime(l.end);
  const canMark = canMarkLesson(l);
  const win = canMark ? getCheckInWindowState(l, now) : null;
  const sm = subjectMeta(l.lesson?.subjectType);

  let deadlinePill = "";
  let leaderActionHtml = "";
  if (canMark && win) {
    if (win.state === "open") {
      if (win.minsLeft !== null) {
        if (win.minsLeft <= 90) {
          deadlinePill = `<span class="pill pill-orange">⏳ Осталось ${win.minsLeft} мин</span>`;
        } else {
          deadlinePill = `<span class="pill pill-gray">⏳ Осталось ${Math.floor(win.minsLeft / 60)} ч</span>`;
        }
      }
      leaderActionHtml = `<button class="btn btn-indigo btn-full" style="margin-top:10px;" data-mark-id="${esc(l.id)}" data-readonly="0" type="button">👥 Отметить группу</button>`;
    } else if (win.state === "expired") {
      deadlinePill = `<span class="pill pill-gray">🔒 Срок отметки истёк</span>`;
      leaderActionHtml = `<button class="btn btn-soft btn-full" style="margin-top:10px;" data-mark-id="${esc(l.id)}" data-readonly="1" type="button">👁 Посмотреть отметки группы</button>`;
    } else {
      deadlinePill = `<span class="pill pill-indigo">🕒 Отметка с ${esc(formatTime(l.checkInStart))}</span>`;
    }
  }

  return `
    <div class="card ${sm.cls} ${isCurrent ? "current-lesson" : ""}">
      <div class="lesson-row">
        <div class="time-col">
          <div class="time-start">${st}</div>
          <div class="time-end">${en}</div>
        </div>
        <div class="lesson-main">
          <div class="meta-row">
            ${l.lesson?.subjectType ? `<span class="pill ${sm.pill}">${esc(sm.label)}</span>` : ""}
            ${l.isDistant ? `<span class="pill pill-purple">🌐 Дистант</span>` : l.room ? `<span class="small muted">ауд. ${esc(l.room)}</span>` : ""}
          </div>
          <div class="lesson-title">${esc(l.lesson?.title || "Занятие")}</div>
          ${teachers ? `<div class="lesson-sub">${esc(teachers)}</div>` : ""}
        </div>
      </div>
      <div class="lesson-footer">
        ${statusPill}
        ${deadlinePill}
        ${note.answeredTeacher ? `<span class="pill pill-green">✋ Ответил</span>` : ""}
        ${note.hasDebt ? `<span class="pill pill-orange">⚠️ Долг</span>` : ""}
        <span class="spacer"></span>
        <button class="icon-btn" type="button" data-note-key="${esc(noteKey)}" data-note-title="${esc(l.lesson?.title || "")}" data-note-sub="${esc(st + "–" + en + (teachers ? " • " + teachers : ""))}">
          ${note.comment || note.answeredTeacher || note.hasDebt || note.attendedSelf ? "📝" : "✏️"}
        </button>
      </div>
      ${note.comment?.trim() ? `<div class="note-preview">${esc(note.comment)}</div>` : ""}
      ${leaderActionHtml}
    </div>
  `;
}

function publicLessonCardHtml(l, dayIdx, opts = {}) {
  const isTeacher = !!opts.isTeacherView;
  const noteKey = isTeacher
    ? `tpub|${state.selectedTeacher?.id || "0"}|${dayIdx}|${l.start_time}|${l.name}|${l.subjectType || ""}`
    : `pub|${dayIdx}|${l.start_time}|${l.name}|${l.subjectType || ""}`;
  const note = getNote(noteKey);
  const subInfo = isTeacher
    ? (l.groups || []).length
      ? `Группы: ${l.groups.join(", ")}`
      : ""
    : [l.teacher, l.second_teacher].filter(Boolean).join(", ");
  const sm = subjectMeta(l.subjectType);

  return `
    <div class="card ${sm.cls}">
      <div class="lesson-row">
        <div class="time-col">
          <div class="time-start">${esc(l.start_time)}</div>
          <div class="time-end">${esc(l.end_time)}</div>
        </div>
        <div class="lesson-main">
          <div class="meta-row">
            ${l.subjectType ? `<span class="pill ${sm.pill}">${esc(sm.label)}</span>` : ""}
            ${l.week === "1" || l.week === "2" ? `<span class="small muted">${esc(l.week)} нед.</span>` : ""}
            ${l.room ? `<span class="small muted">ауд. ${esc(l.room)}</span>` : ""}
          </div>
          <div class="lesson-title">${esc(l.name)}</div>
          ${subInfo ? `<div class="lesson-sub">${esc(subInfo)}</div>` : ""}
          ${l.comment ? `<div class="small muted" style="margin-top:4px;">${esc(l.comment)}</div>` : ""}
        </div>
      </div>
      <div class="lesson-footer">
        ${l.url ? `<a class="pill pill-purple" href="${esc(l.url)}" target="_blank" rel="noopener" style="text-decoration:none;">🔗 Подключиться</a>` : ""}
        ${note.answeredTeacher ? `<span class="pill pill-green">✋ Ответил</span>` : ""}
        ${note.hasDebt ? `<span class="pill pill-orange">⚠️ Долг</span>` : ""}
        <span class="spacer"></span>
        ${
          isTeacher
            ? ""
            : `<button class="icon-btn" type="button" data-note-key="${esc(noteKey)}" data-note-title="${esc(l.name)}" data-note-sub="${esc(l.start_time + "–" + l.end_time + (subInfo ? " • " + subInfo : ""))}">
          ${note.comment || note.answeredTeacher || note.hasDebt || note.attendedSelf ? "📝" : "✏️"}
        </button>`
        }
      </div>
      ${!isTeacher && note.comment?.trim() ? `<div class="note-preview">${esc(note.comment)}</div>` : ""}
    </div>
  `;
}

function roomTypeTags(types) {
  const arr = Array.isArray(types) ? types : [];
  const tags = [];
  if (arr.includes("LectureRoom")) tags.push("🎓 Лекц.");
  if (arr.includes("ComputerClass")) tags.push("💻 Комп.");
  if (arr.includes("Multimedia")) tags.push("📽 Мультимедиа");
  if (arr.includes("MarkerBoard")) tags.push("Маркер");
  else if (arr.includes("ChalkBoard")) tags.push("Мел");
  return tags;
}

function formatDurationHm(mins) {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h > 0 && rem > 0) return `${h} ч ${rem} мин`;
  if (h > 0) return `${h} ч`;
  return `${rem} мин`;
}

function evaluateRoomStatus(room, checkStart, checkEnd) {
  if (room.repair) {
    return { kind: "closed", label: "🔧 Ремонт", sub: "Недоступна" };
  }
  if (room.reserve) {
    return { kind: "closed", label: "🔒 Резерв", sub: "В резерве" };
  }
  const busy = room.busy || [];
  const active = busy.find((b) => b.ss < checkEnd && b.es > checkStart);
  if (active) {
    return {
      kind: "busy",
      label: `Занята до ${active.e}`,
      sub: `${active.n}${active.t ? ` (${active.t})` : ""} • ${active.s}–${active.e}`,
    };
  }
  const nextBusy = busy.find((b) => b.ss >= checkEnd);
  if (nextBusy) {
    const minsFree = Math.round((nextBusy.ss - checkStart) / 60);
    return {
      kind: "free",
      label: `Свободна до ${nextBusy.s}`,
      sub: minsFree > 0 ? `Окно ~${formatDurationHm(minsFree)}, далее: ${nextBusy.n}` : `Далее: ${nextBusy.n}`,
    };
  }
  return { kind: "free", label: "Свободна до конца дня", sub: busy.length ? "После окончания пар" : "По расписанию пар нет" };
}

function openRoomDetailSheet(room) {
  const tags = roomTypeTags(room.types);
  const busy = room.busy || [];
  openSheet(`Аудитория ${room.name}`, (body) => {
    body.innerHTML = `
      <div class="card">
        <div class="meta-row" style="margin-bottom:6px;">
          ${room.building ? `<span class="pill pill-blue">${esc(room.building)} корпус</span>` : ""}
          ${room.capacity ? `<span class="pill pill-gray">Мест: ${esc(room.capacity)}</span>` : ""}
          ${room.dept ? `<span class="pill pill-indigo">Кафедральная</span>` : ""}
          ${room.repair ? `<span class="pill pill-red">Ремонт</span>` : ""}
          ${room.reserve ? `<span class="pill pill-orange">Резерв</span>` : ""}
        </div>
        ${tags.length ? `<div class="small muted">${esc(tags.join(" • "))}</div>` : ""}
        ${room.comment ? `<div class="small" style="margin-top:6px;"><b>Примечание:</b> ${esc(room.comment)}</div>` : ""}
      </div>
      <div class="small muted" style="font-weight:700;">Занятость на выбранный день</div>
      <div class="sheet-scroll-list">
        ${
          !busy.length
            ? `<div class="card center muted">По опубликованному расписанию аудитория свободна весь день.</div>`
            : `<div class="card" style="padding:4px 12px;">
                ${busy
                  .map(
                    (b) => `
                  <div class="list-item">
                    <div style="min-width:0;">
                      <div style="font-size:13px;font-weight:700;">${esc(b.n || "Занятие")}${b.t ? ` (${esc(b.t)})` : ""}</div>
                    </div>
                    <span class="pill pill-orange" style="flex-shrink:0;">${esc(b.s)}–${esc(b.e)}</span>
                  </div>
                `
                  )
                  .join("")}
              </div>`
        }
      </div>
    `;
  });
}

function renderFreeRoomsMode(main, modeSeg) {
  const wm = getWeekMeta(state.scheduleWeekOffset);
  const targetDay = state.scheduleDay;
  const targetWeek = wm.parity;
  const key = `${targetDay}:${targetWeek}`;

  if ((!state.roomsData || state.roomsData.day !== targetDay || state.roomsData.week !== targetWeek) && !state.loading.rooms && !state.errors.rooms) {
    loadFreeRooms(targetDay, targetWeek);
  }

  const weekNav = `
    <div class="week-nav">
      <button class="icon-btn" id="wk-prev" type="button" aria-label="Предыдущая неделя">‹</button>
      <div class="week-nav-center">
        <div class="week-nav-title">Неделя ${wm.weekNumber} • ${wm.parity}-я (${wm.parity === "1" ? "нечёт" : "чёт"})</div>
        <div class="week-nav-sub">${esc(wm.rangeText)}</div>
      </div>
      ${state.scheduleWeekOffset !== 0 ? `<button class="btn btn-soft btn-sm" id="wk-today" type="button">Сегодня</button>` : ""}
      <button class="icon-btn" id="wk-next" type="button" aria-label="Следующая неделя">›</button>
    </div>
  `;

  const todayYmd = ymdLocal(new Date());
  const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  const dayStrip = `
    <div class="day-strip">
      ${days
        .map((lbl, idx) => {
          const d = wm.dates[idx];
          const isToday = ymdLocal(d) === todayYmd;
          return `
        <button class="day-pill ${state.scheduleDay === idx ? "active" : ""} ${isToday ? "today" : ""}" data-day="${idx}" type="button">
          <span>${lbl}</span>
          <span class="day-num">${d.getDate()}</span>
          <span class="day-dot"></span>
        </button>
      `;
        })
        .join("")}
    </div>
  `;

  const data = state.roomsCache[key] || (state.roomsData?.day === targetDay && state.roomsData?.week === targetWeek ? state.roomsData : null);
  const allRooms = data?.rooms || [];
  let buildings = Array.from(new Set(allRooms.map((r) => r.building).filter((b) => b > 0))).sort((a, b) => a - b);
  if (buildings.length) state.roomsLastBuildings = buildings;
  else if (state.roomsLastBuildings) buildings = state.roomsLastBuildings;

  const slotChips = `
    <div class="year-chips rooms-chips">
      <button class="year-chip ${state.roomsSlot === "now" ? "active" : ""}" data-rslot="now" type="button">🟢 Сейчас</button>
      ${ETU_TIME_SLOTS.map(
        (sl) =>
          `<button class="year-chip ${state.roomsSlot === sl.id ? "active" : ""}" data-rslot="${sl.id}" type="button">${esc(sl.label)}</button>`
      ).join("")}
    </div>
  `;

  const bldChips = buildings.length
    ? `<div class="year-chips rooms-chips">
        <button class="year-chip ${state.roomsBuilding === "all" ? "active" : ""}" data-rbld="all" type="button">Все корпуса</button>
        ${buildings
          .map(
            (b) =>
              `<button class="year-chip ${state.roomsBuilding === String(b) ? "active" : ""}" data-rbld="${b}" type="button">${b} корп.</button>`
          )
          .join("")}
      </div>`
    : "";

  const typeChips = `
    <div class="year-chips rooms-chips">
      ${[
        ["all", "Любой тип"],
        ["general", "Общие (не каф.)"],
        ["ComputerClass", "💻 Компьютерные"],
        ["Multimedia", "📽 Мультимедиа"],
        ["LectureRoom", "🎓 Лекционные"],
      ]
        .map(
          ([k, lbl]) =>
            `<button class="year-chip ${state.roomsType === k ? "active" : ""}" data-rtype="${k}" type="button">${lbl}</button>`
        )
        .join("")}
    </div>
  `;

  main.innerHTML = `
    ${modeSeg}
    ${weekNav}
    ${dayStrip}
    ${slotChips}
    ${bldChips}
    ${typeChips}
    <div style="display:flex;align-items:center;gap:8px;">
      <input class="input" id="rm-search" type="search" placeholder="Номер, БЖД, комп., кафедра..." value="${esc(state.roomsSearch)}" style="flex:1;" />
      <button class="btn ${state.roomsOnlyFree ? "btn-primary" : "btn-soft"} btn-sm" id="rm-only-free" type="button">Свободные</button>
    </div>
    <div class="small muted" id="rm-count" style="padding:0 2px;"></div>
    ${state.errors.rooms ? `<div class="error-box">${esc(state.errors.rooms)}</div>` : ""}
    <div id="rm-list" class="form-stack"></div>
  `;

  function drawRoomsList() {
    const listEl = document.getElementById("rm-list");
    const cntEl = document.getElementById("rm-count");
    if (!listEl) return;

    if (state.loading.rooms && !allRooms.length) {
      if (cntEl) cntEl.textContent = "Загружаем расписание аудиторий...";
      listEl.innerHTML = `<div class="card center muted">Анализируем аудитории...</div>`;
      return;
    }

    let checkStart;
    let checkEnd;
    if (state.roomsSlot === "now") {
      const now = new Date();
      checkStart = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
      checkEnd = checkStart + 60;
    } else {
      const sl = ETU_TIME_SLOTS.find((x) => x.id === state.roomsSlot) || ETU_TIME_SLOTS[0];
      checkStart = sl.ss;
      checkEnd = sl.es;
    }

    const q = state.roomsSearch.trim().toLowerCase();
    const evaluated = [];
    for (const r of allRooms) {
      if (state.roomsBuilding !== "all" && String(r.building) !== state.roomsBuilding) continue;
      if (state.roomsType === "general" && r.dept) continue;
      if (
        state.roomsType !== "all" &&
        state.roomsType !== "general" &&
        !(r.types || []).includes(state.roomsType)
      ) {
        continue;
      }
      if (q) {
        const hay = `${r.name} ${r.comment || ""} ${(r.types || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const st = evaluateRoomStatus(r, checkStart, checkEnd);
      if (state.roomsOnlyFree && st.kind !== "free") continue;
      evaluated.push({ r, st });
    }

    const orderMap = { free: 0, busy: 1, closed: 2 };
    evaluated.sort((a, b) => {
      const d = orderMap[a.st.kind] - orderMap[b.st.kind];
      if (d !== 0) return d;
      if (a.r.building !== b.r.building) return a.r.building - b.r.building;
      return a.r.name.localeCompare(b.r.name, "ru");
    });

    if (cntEl) {
      const freeTotal = evaluated.filter((x) => x.st.kind === "free").length;
      cntEl.textContent = state.roomsOnlyFree
        ? `Свободных аудиторий: ${freeTotal} (из ${allRooms.length})`
        : `Найдено: ${evaluated.length} • свободных: ${freeTotal}`;
    }

    const shown = evaluated.slice(0, state.roomsLimit);
    listEl.innerHTML = !shown.length
      ? `<div class="card center muted">Подходящих аудиторий не найдено</div>`
      : shown
          .map(({ r, st }) => {
            const tags = roomTypeTags(r.types);
            const pillCls = st.kind === "free" ? "pill-green" : st.kind === "busy" ? "pill-orange" : "pill-red";
            return `
              <div class="card room-card room-${st.kind}" data-room="${esc(r.name)}" style="cursor:pointer;">
                <div class="room-head">
                  <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                    <span class="room-num">${esc(r.name)}</span>
                    ${r.building ? `<span class="small muted">${r.building} корп.</span>` : ""}
                    ${r.capacity ? `<span class="small muted">• ${r.capacity} мест</span>` : ""}
                  </div>
                  <span class="pill ${pillCls}">${esc(st.label)}</span>
                </div>
                <div class="small muted">${esc(st.sub)}</div>
                ${
                  tags.length || r.comment || r.dept
                    ? `<div class="meta-row" style="margin:2px 0 0;">
                        ${tags.map((t) => `<span class="pill pill-gray">${esc(t)}</span>`).join("")}
                        ${r.dept ? `<span class="pill pill-indigo">Кафедра</span>` : ""}
                        ${r.comment ? `<span class="small muted">${esc(r.comment)}</span>` : ""}
                      </div>`
                    : ""
                }
              </div>
            `;
          })
          .join("") +
        (evaluated.length > shown.length
          ? `<button class="btn btn-soft btn-full" id="rm-more" type="button">Показать ещё (${evaluated.length - shown.length})</button>`
          : "");

    listEl.querySelectorAll("[data-room]").forEach((el) => {
      el.onclick = () => {
        const rm = allRooms.find((x) => x.name === el.dataset.room);
        if (rm) openRoomDetailSheet(rm);
      };
    });
    const moreBtn = document.getElementById("rm-more");
    if (moreBtn) {
      moreBtn.onclick = () => {
        state.roomsLimit += 80;
        drawRoomsList();
      };
    }
  }

  main.querySelectorAll("[data-sm]").forEach((b) => {
    b.onclick = () => {
      state.scheduleMode = b.dataset.sm;
      render();
    };
  });
  document.getElementById("wk-prev").onclick = () => {
    state.scheduleWeekOffset -= 1;
    state.roomsLimit = 80;
    render();
  };
  document.getElementById("wk-next").onclick = () => {
    state.scheduleWeekOffset += 1;
    state.roomsLimit = 80;
    render();
  };
  if (document.getElementById("wk-today")) {
    document.getElementById("wk-today").onclick = () => {
      state.scheduleWeekOffset = 0;
      state.scheduleDay = Math.min(etuWeekdayIndex(new Date()), 5);
      state.roomsLimit = 80;
      render();
    };
  }
  main.querySelectorAll("[data-day]").forEach((b) => {
    b.onclick = () => {
      state.scheduleDay = Number(b.dataset.day);
      state.roomsLimit = 80;
      render();
    };
  });
  main.querySelectorAll("[data-rslot]").forEach((b) => {
    b.onclick = () => {
      state.roomsSlot = b.dataset.rslot;
      state.roomsLimit = 80;
      render();
    };
  });
  main.querySelectorAll("[data-rbld]").forEach((b) => {
    b.onclick = () => {
      state.roomsBuilding = b.dataset.rbld;
      state.roomsLimit = 80;
      render();
    };
  });
  main.querySelectorAll("[data-rtype]").forEach((b) => {
    b.onclick = () => {
      state.roomsType = b.dataset.rtype;
      state.roomsLimit = 80;
      render();
    };
  });
  document.getElementById("rm-only-free").onclick = () => {
    state.roomsOnlyFree = !state.roomsOnlyFree;
    state.roomsLimit = 80;
    render();
  };
  document.getElementById("rm-search").oninput = (e) => {
    state.roomsSearch = e.target.value;
    state.roomsLimit = 80;
    drawRoomsList();
  };

  drawRoomsList();
}

function renderSchedule(main) {
  const modeSeg = `
    <div class="segmented seg-4">
      <button class="seg-btn ${state.scheduleMode === "lessons" ? "active" : ""}" data-sm="lessons">Пары</button>
      <button class="seg-btn ${state.scheduleMode === "exams" ? "active" : ""}" data-sm="exams">Экзамены</button>
      <button class="seg-btn ${state.scheduleMode === "teachers" ? "active" : ""}" data-sm="teachers">Преподы</button>
      <button class="seg-btn ${state.scheduleMode === "rooms" ? "active" : ""}" data-sm="rooms">Аудитории</button>
    </div>
  `;

  if (state.scheduleMode === "exams") {
    const nowDay = new Date();
    nowDay.setHours(0, 0, 0, 0);
    main.innerHTML = `
      ${modeSeg}
      ${
        !state.exams.length
          ? `<div class="card center muted">Расписание экзаменов для группы ${esc(state.groupNumber)} пока не опубликовано.</div>`
          : state.exams
              .map((ex) => {
                const teachers = [ex.teacher, ex.secondTeacher].filter(Boolean).join(", ");
                let badge = "";
                if (ex.timestamp) {
                  const d = new Date(ex.timestamp * 1000);
                  d.setHours(0, 0, 0, 0);
                  const diff = Math.round((d - nowDay) / 86400000);
                  const label = diff === 0 ? "Сегодня" : diff === 1 ? "Завтра" : diff > 1 ? `Через ${diff} дн.` : "Прошёл";
                  badge = `<span class="pill pill-blue">${label}</span>`;
                }
                return `
                  <div class="card">
                    <div class="meta-row">
                      <b style="color:var(--blue);font-size:14px;">${esc(ex.date || "")}</b>
                      ${ex.start_time ? `<span class="small muted">в ${esc(ex.start_time)}</span>` : ""}
                      <span class="spacer"></span>
                      ${badge}
                    </div>
                    <div class="lesson-title">${esc(ex.name)}</div>
                    <div class="meta-row" style="margin-top:6px;margin-bottom:0;">
                      ${teachers ? `<span class="small muted">${esc(teachers)}</span>` : ""}
                      <span class="spacer"></span>
                      ${ex.room ? `<span class="small muted">ауд. ${esc(ex.room)}</span>` : ""}
                    </div>
                  </div>
                `;
              })
              .join("")
      }
    `;
    main.querySelectorAll("[data-sm]").forEach((b) => {
      b.onclick = () => {
        state.scheduleMode = b.dataset.sm;
        render();
      };
    });
    return;
  }

  if (state.scheduleMode === "teachers") {
    if (!state.teachers.length && !state.loading.teachers) {
      loadTeachers();
    }
    if (!state.selectedTeacher) {
      const hints = getGroupTeacherHints();
      main.innerHTML = `
        ${modeSeg}
        <div class="card">
          <div style="font-weight:700;font-size:16px;">Расписание преподавателей</div>
          <p class="small muted" style="margin:6px 0 12px;">
            Найдите любого преподавателя ЛЭТИ и посмотрите его пары по дням, неделям, группам и аудиториям.
          </p>
          <button class="btn btn-primary btn-full" id="ts-open-picker" type="button">
            ${state.loading.teachers ? "Загружаем список..." : "🔍 Выбрать преподавателя"}
          </button>
          ${
            hints.length
              ? `<div class="small muted" style="margin-top:12px;">Преподаватели вашей группы (${esc(state.groupNumber)}):</div>
                 <div class="teacher-quick-chips">
                   ${hints
                     .map(
                       (t) =>
                         `<button class="year-chip" type="button" data-qtid="${t.id}">${esc(t.initials)}</button>`
                     )
                     .join("")}
                 </div>`
              : ""
          }
        </div>
      `;
      main.querySelectorAll("[data-sm]").forEach((b) => {
        b.onclick = () => {
          state.scheduleMode = b.dataset.sm;
          render();
        };
      });
      document.getElementById("ts-open-picker").onclick = () => openTeacherPickerSheet();
      main.querySelectorAll("[data-qtid]").forEach((btn) => {
        btn.onclick = () => {
          const t = state.teachers.find((x) => x.id === Number(btn.dataset.qtid));
          if (t) selectTeacher(t);
        };
      });
      return;
    }

    if (!Object.keys(state.teacherScheduleDays).length && !state.loading.teacherSchedule && !state.errors.teacherSchedule) {
      loadTeacherSchedule(state.selectedTeacher);
    }

    const wm = getWeekMeta(state.scheduleWeekOffset);
    const activeWeek = state.scheduleShowAllWeeks ? "all" : wm.parity;
    const weekNav = `
      <div class="week-nav">
        <button class="icon-btn" id="wk-prev" type="button" aria-label="Предыдущая неделя">‹</button>
        <div class="week-nav-center">
          <div class="week-nav-title">${state.scheduleShowAllWeeks ? "Обе недели (1-я и 2-я)" : `Неделя ${wm.weekNumber} • ${wm.parity}-я (${wm.parity === "1" ? "нечёт" : "чёт"})`}</div>
          <div class="week-nav-sub">${state.scheduleShowAllWeeks ? "Показаны занятия обеих недель" : esc(wm.rangeText)}</div>
        </div>
        ${state.scheduleWeekOffset !== 0 ? `<button class="btn btn-soft btn-sm" id="wk-today" type="button">Сегодня</button>` : ""}
        <button class="btn ${state.scheduleShowAllWeeks ? "btn-primary" : "btn-soft"} btn-sm" id="wk-all" type="button">Все</button>
        <button class="icon-btn" id="wk-next" type="button" aria-label="Следующая неделя">›</button>
      </div>
    `;

    const todayYmd = ymdLocal(new Date());
    const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
    const dayStrip = `
      <div class="day-strip">
        ${days
          .map((lbl, idx) => {
            const d = wm.dates[idx];
            const isToday = ymdLocal(d) === todayYmd;
            return `
          <button class="day-pill ${state.scheduleDay === idx ? "active" : ""} ${isToday ? "today" : ""}" data-day="${idx}" type="button">
            <span>${lbl}</span>
            <span class="day-num">${d.getDate()}</span>
            <span class="day-dot"></span>
          </button>
        `;
          })
          .join("")}
      </div>
    `;

    const dayKey = String(state.scheduleDay);
    const raw = state.teacherScheduleDays[dayKey]?.lessons || [];
    const filtered = raw.filter((l) => activeWeek === "all" || !l.week || l.week === activeWeek || l.week === "0");

    main.innerHTML = `
      ${modeSeg}
      <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;">
        <div style="min-width:0;">
          <div class="small muted">Преподаватель</div>
          <div style="font-weight:700;font-size:14px;">${esc(state.selectedTeacher.fullName || state.selectedTeacher.initials)}</div>
        </div>
        <button class="btn btn-soft btn-sm" id="ts-change-btn" type="button">Сменить</button>
      </div>
      ${weekNav}
      ${dayStrip}
      ${state.errors.teacherSchedule ? `<div class="error-box">${esc(state.errors.teacherSchedule)}</div>` : ""}
      ${
        state.loading.teacherSchedule && !raw.length
          ? `<div class="card center muted">Загружаем расписание преподавателя...</div>`
          : filtered.length
          ? filtered.map((l) => publicLessonCardHtml(l, dayKey, { isTeacherView: true })).join("")
          : `<div class="card center muted">В этот день пар у преподавателя нет</div>`
      }
    `;

    main.querySelectorAll("[data-sm]").forEach((b) => {
      b.onclick = () => {
        state.scheduleMode = b.dataset.sm;
        render();
      };
    });
    document.getElementById("ts-change-btn").onclick = () => openTeacherPickerSheet();
    document.getElementById("wk-prev").onclick = () => {
      state.scheduleWeekOffset -= 1;
      render();
    };
    document.getElementById("wk-next").onclick = () => {
      state.scheduleWeekOffset += 1;
      render();
    };
    if (document.getElementById("wk-today")) {
      document.getElementById("wk-today").onclick = () => {
        state.scheduleWeekOffset = 0;
        state.scheduleDay = Math.min(etuWeekdayIndex(new Date()), 5);
        render();
      };
    }
    document.getElementById("wk-all").onclick = () => {
      state.scheduleShowAllWeeks = !state.scheduleShowAllWeeks;
      render();
    };
    main.querySelectorAll("[data-day]").forEach((b) => {
      b.onclick = () => {
        state.scheduleDay = Number(b.dataset.day);
        render();
      };
    });
    bindNoteButtons(main);
    return;
  }

  if (state.scheduleMode === "rooms") {
    renderFreeRoomsMode(main, modeSeg);
    return;
  }

  const wm = getWeekMeta(state.scheduleWeekOffset);
  const activeWeek = state.scheduleShowAllWeeks ? "all" : wm.parity;
  const weekNav = `
    <div class="week-nav">
      <button class="icon-btn" id="wk-prev" type="button" aria-label="Предыдущая неделя">‹</button>
      <div class="week-nav-center">
        <div class="week-nav-title">${state.scheduleShowAllWeeks ? "Обе недели (1-я и 2-я)" : `Неделя ${wm.weekNumber} • ${wm.parity}-я (${wm.parity === "1" ? "нечёт" : "чёт"})`}</div>
        <div class="week-nav-sub">${state.scheduleShowAllWeeks ? "Показаны занятия обеих недель" : esc(wm.rangeText)}</div>
      </div>
      ${state.scheduleWeekOffset !== 0 ? `<button class="btn btn-soft btn-sm" id="wk-today" type="button">Сегодня</button>` : ""}
      <button class="btn ${state.scheduleShowAllWeeks ? "btn-primary" : "btn-soft"} btn-sm" id="wk-all" type="button">Все</button>
      <button class="icon-btn" id="wk-next" type="button" aria-label="Следующая неделя">›</button>
    </div>
  `;

  const todayYmd = ymdLocal(new Date());
  const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  const dayStrip = `
    <div class="day-strip">
      ${days
        .map((lbl, idx) => {
          const d = wm.dates[idx];
          const isToday = ymdLocal(d) === todayYmd;
          return `
        <button class="day-pill ${state.scheduleDay === idx ? "active" : ""} ${isToday ? "today" : ""}" data-day="${idx}" type="button">
          <span>${lbl}</span>
          <span class="day-num">${d.getDate()}</span>
          <span class="day-dot"></span>
        </button>
      `;
        })
        .join("")}
    </div>
  `;

  const dayKey = String(state.scheduleDay);
  const raw = state.scheduleDays[dayKey]?.lessons || [];
  const filtered = raw.filter((l) => activeWeek === "all" || !l.week || l.week === activeWeek || l.week === "0");

  main.innerHTML = `
    ${modeSeg}
    ${weekNav}
    ${dayStrip}
    ${state.errors.schedule ? `<div class="error-box">${esc(state.errors.schedule)}</div>` : ""}
    ${
      state.loading.schedule && !raw.length
        ? `<div class="card center muted">Загружаем расписание...</div>`
        : filtered.length
        ? filtered.map((l) => publicLessonCardHtml(l, dayKey)).join("")
        : `<div class="card center muted">В этот день пар нет</div>`
    }
  `;

  main.querySelectorAll("[data-sm]").forEach((b) => {
    b.onclick = () => {
      state.scheduleMode = b.dataset.sm;
      render();
    };
  });
  document.getElementById("wk-prev").onclick = () => {
    state.scheduleWeekOffset -= 1;
    render();
  };
  document.getElementById("wk-next").onclick = () => {
    state.scheduleWeekOffset += 1;
    render();
  };
  if (document.getElementById("wk-today")) {
    document.getElementById("wk-today").onclick = () => {
      state.scheduleWeekOffset = 0;
      state.scheduleDay = Math.min(etuWeekdayIndex(new Date()), 5);
      render();
    };
  }
  document.getElementById("wk-all").onclick = () => {
    state.scheduleShowAllWeeks = !state.scheduleShowAllWeeks;
    render();
  };
  main.querySelectorAll("[data-day]").forEach((b) => {
    b.onclick = () => {
      state.scheduleDay = Number(b.dataset.day);
      render();
    };
  });
  bindNoteButtons(main);
}

function renderStats(main) {
  if (state.authPending) {
    main.innerHTML = `<div class="card center muted" style="padding:28px 16px;">Загрузка…</div>`;
    return;
  }
  if (!state.user) {
    main.innerHTML = `
      <div class="card center" style="padding:28px 16px;">
        <div style="font-size:38px;">📊</div>
        <div style="font-weight:700;font-size:16px;margin-top:8px;">Статистика посещаемости</div>
        <p class="small muted" style="margin:6px 0 14px;">Войдите через ETU ID, чтобы видеть процент посещений по предметам и отметки от преподавателей, старосты и СКУД.</p>
        <button class="btn btn-primary" id="st-login">Войти через ETU ID</button>
      </div>
    `;
    document.getElementById("st-login").onclick = () => openLoginSheet();
    return;
  }

  if (!state.statsLoaded && !state.loading.stats && !state.errors.stats) {
    loadStats();
    return; // loadStats() already re-rendered with the loading state
  }
  if (!state.statsLoaded && state.loading.stats) {
    main.innerHTML = `<div class="card center muted" style="padding:28px 16px;">Загружаем статистику…</div>`;
    return;
  }

  const scopeSeg = isPermanentLeader()
    ? `<div class="segmented">
        <button class="seg-btn ${state.statsScope === "personal" ? "active" : ""}" data-ss="personal">Моя статистика</button>
        <button class="seg-btn ${state.statsScope === "group" ? "active" : ""}" data-ss="group">Группа</button>
      </div>`
    : "";

  if (state.statsScope === "group" && isPermanentLeader()) {
    const members = state.groupStats?.group?.users || [];
    const lessons = state.groupStats?.lessons || [];
    const allInstances = [];
    const perUser = {};
    for (const les of lessons) {
      for (const inst of les.lessonInstances || []) {
        allInstances.push({
          id: inst.id,
          start: inst.start,
          title: les.title || "Занятие",
          subjectType: les.subjectType || "",
          reports: inst.userLessonInstanceReports || [],
        });
        for (const rep of inst.userLessonInstanceReports || []) {
          const uid = rep.userId ?? rep.user?.id;
          if (!uid) continue;
          if (!perUser[uid]) {
            perUser[uid] = { counted: 0, teacher: 0, leader: 0, pacs: 0, leaderOnly: 0 };
          }
          if (isInstanceCounted(rep)) perUser[uid].counted++;
          if (rep.teacherReported) perUser[uid].teacher++;
          if (rep.groupLeaderReported) perUser[uid].leader++;
          if (rep.accessReported) perUser[uid].pacs++;
          if (isLeaderOnlyMark(rep)) perUser[uid].leaderOnly++;
        }
      }
    }
    const totalInstances = allInstances.length;

    function buildGroupRowsHtml() {
      const q = state.groupSearch.trim().toLowerCase();
      const rows = members
        .slice()
        .sort((a, b) => fullName(a).localeCompare(fullName(b), "ru"))
        .filter((u) => !q || fullName(u).toLowerCase().includes(q));
      return rows.length
        ? rows
            .map((u) => {
              const st = perUser[u.id] || { counted: 0, teacher: 0, leader: 0, pacs: 0, leaderOnly: 0 };
              const pct = totalInstances ? Math.round((st.counted / totalInstances) * 100) : 0;
              return `
                <div class="card gs-student-card" data-uid="${u.id}" style="cursor:pointer;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <div style="min-width:0;">
                      <div style="font-weight:700;font-size:14px;">${esc(fullName(u))}</div>
                      <div class="small muted">Зачтено ${st.counted} из ${totalInstances} (2/3) • П:${st.teacher} С:${st.leader} Т:${st.pacs}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                      <b style="color:${pct >= 70 ? "var(--green)" : "var(--orange)"};">${pct}%</b>
                      <span class="small muted">›</span>
                    </div>
                  </div>
                  ${
                    st.leaderOnly > 0
                      ? `<div style="margin-top:6px;"><span class="pill pill-orange">⚠️ Отмечен только мной (без П/Т): ${st.leaderOnly}</span></div>`
                      : ""
                  }
                </div>
              `;
            })
            .join("")
        : `<div class="card center muted">Нет данных по группе</div>`;
    }

    main.innerHTML = `
      ${scopeSeg}
      <input class="input" id="gs-search" type="search" placeholder="Поиск по фамилии" value="${esc(state.groupSearch)}" />
      <div class="small muted" style="padding:0 2px;">Нажмите на студента, чтобы увидеть детали и расхождения</div>
      <div id="gs-list" class="form-stack">${buildGroupRowsHtml()}</div>
    `;

    function bindGroupStudentClicks() {
      document.querySelectorAll(".gs-student-card").forEach((el) => {
        el.onclick = () => {
          const uid = Number(el.dataset.uid);
          const student = members.find((m) => m.id === uid);
          if (student) openStudentStatsSheet(student, allInstances);
        };
      });
    }

    const inp = document.getElementById("gs-search");
    inp.oninput = (e) => {
      state.groupSearch = e.target.value;
      const listEl = document.getElementById("gs-list");
      if (listEl) {
        listEl.innerHTML = buildGroupRowsHtml();
        bindGroupStudentClicks();
      }
    };
    bindGroupStudentClicks();
    main.querySelectorAll("[data-ss]").forEach((b) => (b.onclick = () => ((state.statsScope = b.dataset.ss), render())));
    return;
  }

  let total = 0;
  let attTotal = 0;
  for (const d of state.studentStats) {
    for (const inst of d.lessonInstances || []) {
      total++;
      const r = inst.userLessonInstanceReports?.[0];
      if (isInstanceCounted(r)) attTotal++;
    }
  }
  const pct = total ? Math.round((attTotal / total) * 100) : 0;
  const r = 30;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);

  main.innerHTML = `
    ${scopeSeg}
    ${state.errors.stats ? `<div class="error-box">${esc(state.errors.stats)}</div>` : ""}
    <div class="card stats-summary">
      <div class="ring-wrap">
        <svg width="74" height="74" viewBox="0 0 74 74">
          <circle cx="37" cy="37" r="${r}" fill="none" stroke="var(--fill)" stroke-width="8"></circle>
          <circle cx="37" cy="37" r="${r}" fill="none" stroke="var(--blue)" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 37 37)"></circle>
        </svg>
        <div class="ring-text">${pct}%</div>
      </div>
      <div>
        <div style="font-weight:700;font-size:16px;">Общая посещаемость</div>
        <div class="small muted">Зачтено ${attTotal} из ${total} занятий</div>
        <div class="small muted" style="margin-top:2px;">Критерий: 2 из 3 (Преп • Староста • СКУД)</div>
      </div>
    </div>
    ${state.studentStats
      .map((d) => {
        const key = `${d.title}|${d.subjectType || ""}`;
        const list = d.lessonInstances || [];
        const att = list.filter((i) => isInstanceCounted(i.userLessonInstanceReports?.[0])).length;
        const dpct = list.length ? Math.round((att / list.length) * 100) : 0;
        const expanded = state.expandedStats.has(key);
        return `
          <div class="card">
            <div class="disc-toggle" data-disc="${esc(key)}" style="display:flex;align-items:center;justify-content:space-between;cursor:pointer;gap:8px;">
              <div>
                <div style="font-weight:700;font-size:14px;">${esc(d.title)}${d.subjectType ? ` (${esc(d.subjectType)})` : ""}</div>
                <div class="small muted">${att} из ${list.length} пар</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <b style="color:${dpct >= 70 ? "var(--green)" : "var(--orange)"};">${dpct}%</b>
                <span class="small muted">${expanded ? "▲" : "▼"}</span>
              </div>
            </div>
            <div class="progress-bar"><div class="progress-fill" style="width:${dpct}%;background:${dpct >= 70 ? "var(--green)" : "var(--orange)"};"></div></div>
            ${
              expanded
                ? `<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:6px;">
                    ${list
                      .map((inst) => {
                        const rep = inst.userLessonInstanceReports?.[0] || {};
                        return `
                          <div class="list-item" style="padding:7px 0;">
                            <span class="small muted">${esc(formatDateTime(inst.start))}</span>
                            <div style="display:flex;gap:5px;">
                              <span class="dot-badge ${rep.teacherReported ? "on-green" : ""}">П</span>
                              <span class="dot-badge ${rep.groupLeaderReported ? "on-blue" : ""}">С</span>
                              <span class="dot-badge ${rep.accessReported ? "on-purple" : ""}">Т</span>
                            </div>
                          </div>
                        `;
                      })
                      .join("")}
                    <div class="small muted" style="margin-top:6px;">П — преподаватель • С — староста • Т — турникет СКУД</div>
                  </div>`
                : ""
            }
          </div>
        `;
      })
      .join("")}
  `;
  main.querySelectorAll("[data-ss]").forEach((b) => (b.onclick = () => ((state.statsScope = b.dataset.ss), render())));
  main.querySelectorAll(".disc-toggle").forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.disc;
      if (state.expandedStats.has(k)) state.expandedStats.delete(k);
      else state.expandedStats.add(k);
      render();
    };
  });
}

function openStudentStatsSheet(student, allInstances) {
  let tab = "leader"; // leader | mismatch | subjects | all
  const rows = [];
  for (const inst of allInstances) {
    const rep = inst.reports.find((r) => (r.userId ?? r.user?.id) === student.id);
    if (!rep) continue;
    rows.push({
      start: inst.start,
      title: inst.title,
      subjectType: inst.subjectType,
      teacher: !!rep.teacherReported,
      leader: !!rep.groupLeaderReported,
      pacs: rep.accessReported === undefined || rep.accessReported === null ? null : !!rep.accessReported,
      counted: isInstanceCounted(rep),
      leaderOnly: isLeaderOnlyMark(rep),
    });
  }
  rows.sort((a, b) => new Date(b.start) - new Date(a.start));

  const countedN = rows.filter((x) => x.counted).length;
  const teacherN = rows.filter((x) => x.teacher).length;
  const leaderN = rows.filter((x) => x.leader).length;
  const pacsN = rows.filter((x) => x.pacs).length;

  openSheet(shortName(student), (body) => {
    body.innerHTML = `
      <div class="stat-kpis">
        <div class="kpi-box"><div class="kpi-num">${countedN}/${rows.length}</div><div class="kpi-lbl">Зачёт 2/3</div></div>
        <div class="kpi-box"><div class="kpi-num" style="color:var(--green);">${teacherN}</div><div class="kpi-lbl">Препод</div></div>
        <div class="kpi-box"><div class="kpi-num" style="color:var(--blue);">${leaderN}</div><div class="kpi-lbl">Староста</div></div>
        <div class="kpi-box"><div class="kpi-num" style="color:var(--purple);">${pacsN}</div><div class="kpi-lbl">СКУД</div></div>
      </div>
      <div class="segmented">
        <button class="seg-btn active" data-st="leader">Мои (С)</button>
        <button class="seg-btn" data-st="mismatch">1 из 3</button>
        <button class="seg-btn" data-st="subjects">Предметы</button>
        <button class="seg-btn" data-st="all">Все</button>
      </div>
      <div id="st-drill-list" class="sheet-scroll-list"></div>
    `;

    function draw() {
      const listEl = document.getElementById("st-drill-list");
      if (tab === "subjects") {
        const bySubj = {};
        for (const r of rows) {
          const k = `${r.title}${r.subjectType ? ` (${r.subjectType})` : ""}`;
          if (!bySubj[k]) bySubj[k] = { total: 0, counted: 0, leader: 0 };
          bySubj[k].total++;
          if (r.counted) bySubj[k].counted++;
          if (r.leader) bySubj[k].leader++;
        }
        const entries = Object.entries(bySubj).sort((a, b) => a[0].localeCompare(b[0], "ru"));
        listEl.innerHTML = entries
          .map(([k, v]) => {
            const p = v.total ? Math.round((v.counted / v.total) * 100) : 0;
            return `
              <div class="list-item">
                <div style="min-width:0;">
                  <div style="font-size:13px;font-weight:700;">${esc(k)}</div>
                  <div class="small muted">Зачтено ${v.counted} из ${v.total} • отмечен мной: ${v.leader}</div>
                </div>
                <b style="color:${p >= 70 ? "var(--green)" : "var(--orange)"};">${p}%</b>
              </div>
            `;
          })
          .join("");
        return;
      }

      let filtered = rows;
      if (tab === "leader") {
        filtered = rows.filter((r) => r.leader);
      } else if (tab === "mismatch") {
        filtered = rows.filter((r) => {
          const arr = [r.teacher, r.leader].concat(r.pacs === null ? [] : [r.pacs]);
          const sum = arr.filter(Boolean).length;
          return sum === 1;
        });
      }

      listEl.innerHTML = filtered.length
        ? filtered
            .map(
              (r) => `
          <div class="list-item">
            <div style="min-width:0;">
              <div style="font-size:13px;font-weight:700;">${esc(r.title)}${r.subjectType ? ` (${esc(r.subjectType)})` : ""}</div>
              <div class="small muted">
                ${esc(formatDateTime(r.start))}
                ${r.leaderOnly ? ` • <span style="color:var(--orange);font-weight:700;">только староста</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              <span class="dot-badge ${r.teacher ? "on-green" : ""}">П</span>
              <span class="dot-badge ${r.leader ? "on-blue" : ""}">С</span>
              ${r.pacs !== null ? `<span class="dot-badge ${r.pacs ? "on-purple" : ""}">Т</span>` : ""}
            </div>
          </div>
        `
            )
            .join("")
        : `<div class="center muted" style="padding:24px;">Записей по этому фильтру нет</div>`;
    }

    body.querySelectorAll("[data-st]").forEach((b) => {
      b.onclick = () => {
        tab = b.dataset.st;
        body.querySelectorAll("[data-st]").forEach((x) => x.classList.toggle("active", x === b));
        draw();
      };
    });
    draw();
  });
}

function computeGpa(gradesTree) {
  let sum = 0;
  let cnt = 0;
  let totalGrades = 0;
  let debts = 0;
  const yearsArr = Array.isArray(gradesTree) ? gradesTree : [];
  for (const yr of yearsArr) {
    if (!yr || typeof yr !== "object") continue;
    for (const sess of Array.isArray(yr.sessions) ? yr.sessions : []) {
      if (!sess || typeof sess !== "object") continue;
      for (const eg of Array.isArray(sess.edu_groups) ? sess.edu_groups : []) {
        if (!eg || typeof eg !== "object") continue;
        for (const g of Array.isArray(eg.grades) ? eg.grades : []) {
          if (!g || typeof g !== "object") continue;
          totalGrades++;
          if (g.has_debt) debts++;
          const gr = String(g.grade || "").toLowerCase();
          if (gr.includes("отлич")) { sum += 5; cnt++; }
          else if (gr.includes("хорош")) { sum += 4; cnt++; }
          else if (gr.includes("удовлет")) { sum += 3; cnt++; }
          else if (gr.includes("неудовлет") || gr === "неуд" || gr === "незачтено" || gr === "н/я" || gr === "н/а") {
            sum += 2; cnt++;
          }
        }
      }
    }
  }
  return { gpa: cnt ? (sum / cnt).toFixed(2) : "—", totalGrades, debts };
}

function gradePillClass(gradeText) {
  const g = (gradeText || "").toLowerCase();
  if (g.includes("отлич")) return "pill-green";
  if (g.includes("хорош")) return "pill-blue";
  if (g.includes("удовлет")) return "pill-orange";
  if (g.includes("неудовлет") || g.includes("незач") || g.includes("не яв")) return "pill-red";
  if (g.includes("зач")) return "pill-indigo";
  return "pill-gray";
}

async function openGradebookSheet() {
  openSheet("Зачётная книжка", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем зачётку...</div>`;
  });
  if (!state.lkGradebook) {
    try {
      state.lkGradebook = await apiFetch("/api/lk/gradebook");
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }
  const gb = state.lkGradebook || {};
  const rawGrades = Array.isArray(gb.grades) ? gb.grades.filter((y) => y && typeof y === "object") : [];
  const years = rawGrades
    .slice()
    .sort((a, b) => (parseInt(b?.name, 10) || 0) - (parseInt(a?.name, 10) || 0));
  const tickets = Array.isArray(gb.regradeTickets) ? gb.regradeTickets : [];
  const stats = computeGpa(years);
  let selectedYearIdx = 0;

  const body = document.getElementById("sheet-body");
  function draw() {
    const yr = years[selectedYearIdx];
    body.innerHTML = `
      <div class="stat-kpis" style="grid-template-columns:repeat(3,1fr);">
        <div class="kpi-box"><div class="kpi-num" style="color:var(--blue);">${stats.gpa}</div><div class="kpi-lbl">Средний балл</div></div>
        <div class="kpi-box"><div class="kpi-num">${stats.totalGrades}</div><div class="kpi-lbl">Оценок</div></div>
        <div class="kpi-box"><div class="kpi-num" style="color:${stats.debts ? "var(--red)" : "var(--green)"};">${stats.debts}</div><div class="kpi-lbl">Долги</div></div>
      </div>
      ${
        tickets.length
          ? `<div class="card" style="padding:10px 12px;"><b class="small">Направления на пересдачу: ${tickets.length}</b></div>`
          : ""
      }
      ${
        years.length > 0
          ? `<div class="year-chips" id="gb-year-chips">
              ${years
                .map(
                  (y, idx) =>
                    `<button class="year-chip ${idx === selectedYearIdx ? "active" : ""}" type="button" data-yidx="${idx}">${esc(y.name || `Год ${idx + 1}`)}</button>`
                )
                .join("")}
            </div>`
          : ""
      }
      <div class="sheet-scroll-list">
        ${
          !yr
            ? `<div class="center muted" style="padding:20px;">Оценки пока отсутствуют</div>`
            : (Array.isArray(yr.sessions) ? yr.sessions : [])
                .filter((s) => s && typeof s === "object")
                .map(
                  (sess) => `
                <div class="small muted" style="font-weight:700;margin:8px 0 4px;">${esc(sess.name || `Сессия ${sess.number || ""}`)}</div>
                ${(Array.isArray(sess.edu_groups) ? sess.edu_groups : [])
                  .filter((eg) => eg && typeof eg === "object")
                  .map(
                    (eg) => `
                  <div class="card" style="padding:4px 12px;margin-bottom:8px;">
                    ${(Array.isArray(eg.grades) ? eg.grades : [])
                      .filter((g) => g && typeof g === "object")
                      .map(
                        (g) => `
                      <div class="list-item">
                        <div style="min-width:0;">
                          <div style="font-size:13px;font-weight:700;">${esc(g.name || "Дисциплина")}</div>
                          <div class="small muted">
                            ${esc(g.type || "")}${g.teacher?.initials ? ` • ${esc(g.teacher.initials)}` : ""}${g.zets ? ` • ${g.zets} ЗЕТ` : ""}
                          </div>
                        </div>
                        <span class="pill ${gradePillClass(g.grade)}">${esc(g.grade || "—")}</span>
                      </div>
                    `
                      )
                      .join("")}
                  </div>
                `
                  )
                  .join("")}
              `
                )
                .join("")
        }
      </div>
    `;
    body.querySelectorAll("[data-yidx]").forEach((btn) => {
      btn.onclick = () => {
        selectedYearIdx = Number(btn.dataset.yidx);
        draw();
      };
    });
    attachChipFades(body);
  }
  draw();
}

function parseMonthKey(mk) {
  const parts = String(mk || "").split(".");
  if (parts.length !== 2) return 0;
  const m = parseInt(parts[0], 10) || 0;
  const y = parseInt(parts[1], 10) || 0;
  return y * 100 + m;
}

function formatMonthKey(mk) {
  const names = [
    "", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
    "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
  ];
  const parts = String(mk || "").split(".");
  if (parts.length !== 2) return mk;
  const m = parseInt(parts[0], 10) || 0;
  return `${names[m] || parts[0]} ${parts[1]}`;
}

function hasHostelData(c) {
  if (!c || typeof c !== "object") return false;
  const hasRoom = Boolean(c.dormitory || c.hostel_number || c.room || c.hostel_room);
  const hasContract = Boolean(c.number || (c.id !== undefined && c.id !== null && String(c.id).trim() !== ""));
  const hasBalance = c.balance !== undefined && c.balance !== null && c.balance !== "" && Number.isFinite(Number(c.balance));
  return hasRoom || hasContract || hasBalance;
}

function hostelDormLabel(c) {
  const dorm = c?.dormitory || (c?.hostel_number ? `№${c.hostel_number}` : "");
  const room = c?.room || c?.hostel_room || "";
  const parts = [];
  if (dorm) parts.push(`Общ. ${dorm}`);
  if (room) parts.push(`к. ${room}`);
  return parts.join(", ");
}

async function openHostelSheet() {
  openSheet("Общежитие и баланс", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем данные...</div>`;
  });
  if (!state.lkHostel) {
    try {
      state.lkHostel = await apiFetch("/api/lk/hostel");
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }
  const rawContracts = Array.isArray(state.lkHostel?.contracts) ? state.lkHostel.contracts : [];
  const contracts = rawContracts.filter(hasHostelData);
  const body = document.getElementById("sheet-body");
  if (!contracts.length) {
    body.innerHTML = `<div class="card center muted">Договоры на проживание в общежитии не найдены.</div>`;
    return;
  }
  body.innerHTML = `
    <div class="sheet-scroll-list">
      ${contracts
        .map((c) => {
          const hasBal = c.balance !== undefined && c.balance !== null && c.balance !== "" && Number.isFinite(Number(c.balance));
          const bal = hasBal ? Number(c.balance) : null;
          const hasMPay = c.monthly_payment !== undefined && c.monthly_payment !== null && c.monthly_payment !== "" && Number.isFinite(Number(c.monthly_payment));
          const mPay = hasMPay ? Number(c.monthly_payment) : 0;
          const dorm = c.dormitory || (c.hostel_number ? `№${c.hostel_number}` : "");
          const room = c.room || c.hostel_room || "";
          const placeTitle = [dorm ? `Общежитие ${dorm}` : "Общежитие", room ? `комн. ${room}` : ""].filter(Boolean).join(", ");
          const datesTxt = c.active_from || c.active_until ? ` (${c.active_from || "—"} – ${c.active_until || "—"})` : "";
          const opsObj = c.operations && typeof c.operations === "object" && !Array.isArray(c.operations) ? c.operations : {};
          const monthKeys = Object.keys(opsObj).sort((a, b) => parseMonthKey(b) - parseMonthKey(a));
          const balColor = bal === null ? "var(--text)" : bal >= mPay ? "var(--green)" : "var(--red)";
          return `
            <div class="card">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <div>
                  <div style="font-weight:700;font-size:15px;">${esc(placeTitle)}</div>
                  ${c.number || datesTxt ? `<div class="small muted">Договор ${esc(c.number || "—")}${esc(datesTxt)}</div>` : ""}
                </div>
                <b style="font-size:18px;color:${balColor};">${bal !== null ? `${bal} ₽` : "—"}</b>
              </div>
              ${hasMPay ? `<div class="small muted" style="margin-top:6px;">Ежемесячный платёж: <b>${mPay} ₽</b></div>` : ""}
              <a class="btn btn-primary btn-full" href="https://lk.etu.ru/pay/" target="_blank" rel="noopener" style="margin-top:10px;text-decoration:none;">Пополнить баланс на lk.etu.ru ↗</a>
              <div class="small muted" style="margin-top:6px;">Обновление баланса происходит в течение суток после оплаты.</div>
            </div>
            ${
              monthKeys.length
                ? `<div class="small muted" style="font-weight:700;">Начисления и оплаты</div>
                   <div class="card" style="padding:4px 12px;">
                     ${monthKeys
                       .map((mk) => {
                         const mData = opsObj[mk] && typeof opsObj[mk] === "object" ? opsObj[mk] : {};
                         const items = Array.isArray(mData.operations) ? mData.operations : [];
                         return `
                           <div class="list-item" style="flex-direction:column;align-items:stretch;gap:4px;">
                             <div style="display:flex;justify-content:space-between;font-weight:700;font-size:13px;">
                               <span>${esc(formatMonthKey(mk))}</span>
                               <span class="pill ${mData.status === 1 ? "pill-green" : mData.status === -1 ? "pill-red" : "pill-gray"}">
                                 ${mData.status === 1 ? "Оплачено" : mData.status === -1 ? "Долг" : "В ожидании"}
                               </span>
                             </div>
                             ${items
                               .map((op) => {
                                 if (!op || typeof op !== "object") return "";
                                 const detail = op.purpose === "Оплата" && op.operation_date ? op.operation_date : op.purpose;
                                 return `
                               <div style="display:flex;justify-content:space-between;font-size:12px;" class="muted">
                                 <span>${esc(op.type || "")}${detail ? ` (${esc(detail)})` : ""}</span>
                                 <b style="color:${Number(op.sum) >= 0 ? "var(--green)" : "var(--text)"};">${esc(op.sum ?? 0)} ₽</b>
                               </div>
                             `;
                               })
                               .join("")}
                           </div>
                         `;
                       })
                       .join("")}
                   </div>`
                : ""
            }
          `;
        })
        .join("")}
    </div>
  `;
}

async function openScholarshipsSheet() {
  openSheet("Стипендия", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем данные...</div>`;
  });
  if (!state.lkScholarships) {
    try {
      state.lkScholarships = await apiFetch("/api/lk/scholarships");
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }
  const list = state.lkScholarships.scholarships || [];
  const body = document.getElementById("sheet-body");
  if (!list.length) {
    body.innerHTML = `<div class="card center muted">Назначенные стипендии не найдены.</div>`;
    return;
  }
  body.innerHTML = `
    <div class="sheet-scroll-list">
      ${list
        .map(
          (s) => `
        <div class="card">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
            <b>${esc(s.title || s.name || "Стипендия")}</b>
            <b style="color:var(--green);">${esc(s.sum ?? 0)} ₽</b>
          </div>
          ${s.document_number ? `<div class="small muted" style="margin-top:4px;">${esc(s.document_type || "Приказ")} № ${esc(s.document_number)}</div>` : ""}
          ${
            (s.pays || []).length
              ? `<div style="margin-top:8px;border-top:1px solid var(--border);padding-top:6px;">
                  ${s.pays
                    .slice(0, 6)
                    .map(
                      (p) => `
                    <div class="list-item" style="padding:5px 0;font-size:12px;">
                      <span class="muted">${esc(p.period_start || "")} – ${esc(p.period_end || "")}</span>
                      <b>${esc(p.sum)} ₽</b>
                    </div>
                  `
                    )
                    .join("")}
                </div>`
              : ""
          }
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

function formatNotificationText(html) {
  if (!html) return "";
  const normalized = String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<\/(p|div|li)>/gi, "\n");
  try {
    const doc = new DOMParser().parseFromString(normalized, "text/html");
    return (doc.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return normalized.replace(/<[^>]+>/g, "").trim();
  }
}

function safeLkUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === "https:" && u.hostname.toLowerCase() === "lk.etu.ru") return u.toString();
    } catch {}
    return null;
  }
  if (s.startsWith("/") && !s.startsWith("//")) return `https://lk.etu.ru${s}`;
  return null;
}

const __lkImageCache = new Map();
let __lightboxMeta = { url: "", name: "" };

function isImageAttachment(file) {
  const name = String(file?.name || file?.url || "").toLowerCase();
  const mime = String(file?.mime || file?.contentType || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return /\.(?:jpe?g|png|gif|webp|bmp|heic)(?:[?#].*)?$/.test(name);
}

function lkFileProxyUrl(url, name, download = false) {
  const params = new URLSearchParams({ url: String(url), name: String(name || "file") });
  if (download) params.set("download", "1");
  return `/api/lk/file?${params.toString()}`;
}

function renderAttachmentsHtml(files) {
  if (!Array.isArray(files) || !files.length) return "";
  return files
    .map((f) => {
      const href = safeLkUrl(f?.url);
      if (!href) return "";
      const fname = f?.name || "Файл";
      if (isImageAttachment(f)) {
        return `
          <div class="chat-img-wrap" data-lk-img="${esc(href)}" data-lk-name="${esc(fname)}">
            <div class="chat-img-loading">Загрузка фото…</div>
          </div>
        `;
      }
      return `<button class="attach-chip" type="button" data-lk-dl="${esc(href)}" data-lk-name="${esc(fname)}">📎 ${esc(fname)}</button>`;
    })
    .join("");
}

function loadLkImageInto(wrapEl, url, name) {
  const renderImg = (src) => {
    wrapEl.innerHTML = `<img class="chat-img" src="${src}" alt="${esc(name)}" />`;
    wrapEl.onclick = () => openImageLightbox(url, name, src);
  };
  if (!isNativeApp()) {
    const src = lkFileProxyUrl(url, name, false);
    const img = new Image();
    img.className = "chat-img";
    img.alt = name || "";
    img.onload = () => {
      wrapEl.innerHTML = "";
      wrapEl.appendChild(img);
      wrapEl.onclick = () => openImageLightbox(url, name, src);
    };
    img.onerror = () => {
      wrapEl.outerHTML = `<button class="attach-chip" type="button" data-lk-dl="${esc(url)}" data-lk-name="${esc(name)}">📎 ${esc(name)}</button>`;
    };
    img.src = src;
    return;
  }
  const cached = __lkImageCache.get(url);
  if (cached) {
    renderImg(cached);
    return;
  }
  apiFetch(lkFileProxyUrl(url, name, false))
    .then((res) => {
      if (res?.base64) {
        const mime = res.contentType || "image/jpeg";
        const dataUrl = `data:${mime};base64,${res.base64}`;
        __lkImageCache.set(url, dataUrl);
        renderImg(dataUrl);
      } else {
        throw new Error("Пустой ответ");
      }
    })
    .catch(() => {
      wrapEl.innerHTML = `<div class="chat-img-loading">Не удалось загрузить фото</div>`;
      wrapEl.onclick = () => downloadLkAttachment(url, name, "open", null);
    });
}

async function downloadLkAttachment(url, name, mode = "open", btnEl = null) {
  if (btnEl) btnEl.disabled = true;
  try {
    if (isNativeApp()) {
      const res = await apiFetch("/api/native/download-file", {
        method: "POST",
        body: JSON.stringify({ url, name: name || "file", mode }),
      });
      if (res?.saved && !res?.opened) {
        toast(`Сохранено: ${res.name || name}`, "success");
      } else if (state.native?.platform !== "ios" && res?.name && mode === "save") {
        toast(`Сохранено в Загрузки: ${res.name}`, "success");
      }
      return;
    }
    const resp = await fetch(lkFileProxyUrl(url, name, true), { credentials: "same-origin" });
    if (!resp.ok) {
      const errObj = await resp.json().catch(() => ({}));
      throw new Error(errObj.error || `Ошибка ${resp.status}`);
    }
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = name || "file";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
  } catch (e) {
    toast(e.message || "Не удалось скачать файл", "error");
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function openImageLightbox(url, name, src) {
  const lb = document.getElementById("img-lightbox");
  const img = document.getElementById("lb-img");
  const title = document.getElementById("lb-name");
  if (!lb || !img) return;
  __lightboxMeta = { url, name: name || "photo.jpg" };
  img.src = src;
  if (title) title.textContent = name || "Фотография";
  lb.classList.remove("hidden");
}

function closeImageLightbox() {
  const lb = document.getElementById("img-lightbox");
  const img = document.getElementById("lb-img");
  if (lb) lb.classList.add("hidden");
  if (img) img.removeAttribute("src");
  __lightboxMeta = { url: "", name: "" };
}

function bindAttachmentHandlers(container) {
  if (!container) return;
  container.querySelectorAll("[data-lk-img]").forEach((el) => {
    loadLkImageInto(el, el.dataset.lkImg, el.dataset.lkName || "photo.jpg");
  });
  container.querySelectorAll("[data-lk-dl]").forEach((btn) => {
    btn.onclick = () => downloadLkAttachment(btn.dataset.lkDl, btn.dataset.lkName || "file", "open", btn);
  });
}

async function openNotificationsSheet() {
  openSheet("Уведомления ЛК", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем уведомления...</div>`;
  });
  if (!state.lkNotifications) {
    try {
      state.lkNotifications = await apiFetch("/api/lk/notifications");
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }

  const body = document.getElementById("sheet-body");
  const rightEl = document.getElementById("sheet-right-action");

  function draw() {
    const list = (state.lkNotifications?.notifications || []).slice();
    const unread = list.filter((n) => !n.read_at);
    const read = list.filter((n) => !!n.read_at);

    if (rightEl) {
      rightEl.innerHTML = unread.length
        ? `<button class="sheet-text-btn" id="nf-read-all" type="button" style="font-weight:700;">Прочитать все</button>`
        : "";
      const allBtn = document.getElementById("nf-read-all");
      if (allBtn) {
        allBtn.onclick = async () => {
          allBtn.disabled = true;
          try {
            await apiFetch("/api/lk/notifications/read", { method: "POST", body: "{}" });
            const nowIso = new Date().toISOString();
            list.forEach((n) => {
              if (!n.read_at) n.read_at = nowIso;
            });
            state.lkNotifications.unreadCount = 0;
            toast("Все уведомления прочитаны", "success");
            draw();
            render();
          } catch (e) {
            toast(e.message || "Не удалось отметить прочитанными", "error");
            allBtn.disabled = false;
          }
        };
      }
    }

    function renderNotifCard(n) {
      const inner = n.notification || {};
      const data = inner.data || {};
      const title = data.title || inner.title || "Уведомление";
      const desc = formatNotificationText(data.description || inner.description || "");
      const dt = inner.created_at || n.created_at || "";
      const isUnread = !n.read_at;
      const buttons = Array.isArray(inner.buttons) ? inner.buttons : [];
      const isAction = inner.type === "action" && isUnread;

      return `
        <div class="card notif-card ${isUnread ? "notif-unread" : ""}">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
            <div style="font-weight:700;font-size:14px;${isUnread ? "" : "color:var(--text-sec);"}">${esc(title)}</div>
            ${isUnread ? `<span class="pill pill-blue" style="flex-shrink:0;">Новое</span>` : ""}
          </div>
          ${desc ? `<div class="small" style="margin-top:6px;white-space:pre-wrap;line-height:1.4;">${esc(desc)}</div>` : ""}
          ${dt ? `<div class="small muted" style="margin-top:6px;">${esc(formatDateTime(dt))}</div>` : ""}
          ${
            buttons.length || isAction
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
                  ${buttons
                    .map((b) => {
                      const href = safeLkUrl(b.url);
                      return href
                        ? `<a class="btn btn-soft btn-sm" href="${esc(href)}" target="_blank" rel="noopener" style="text-decoration:none;">${esc(b.title || "Открыть")} ↗</a>`
                        : "";
                    })
                    .join("")}
                  ${isAction ? `<button class="btn btn-primary btn-sm nf-confirm" type="button" data-nid="${esc(n.id)}">Подтвердить</button>` : ""}
                </div>`
              : ""
          }
        </div>
      `;
    }

    body.innerHTML = !list.length
      ? `<div class="card center muted">Уведомлений нет</div>`
      : `<div class="sheet-scroll-list">
          ${
            unread.length
              ? `<div class="small muted" style="font-weight:700;">Новые (${unread.length})</div>` +
                unread.map(renderNotifCard).join("")
              : ""
          }
          ${
            read.length
              ? `<div class="small muted" style="font-weight:700;margin-top:${unread.length ? "10px" : "0"};">Прочитанные (${read.length})</div>` +
                read.map(renderNotifCard).join("")
              : ""
          }
        </div>`;

    body.querySelectorAll(".nf-confirm").forEach((btn) => {
      btn.onclick = async () => {
        const nid = btn.dataset.nid;
        btn.disabled = true;
        try {
          await apiFetch("/api/lk/notifications/read", {
            method: "POST",
            body: JSON.stringify({ id: nid }),
          });
          const item = list.find((x) => String(x.id) === String(nid));
          if (item) item.read_at = new Date().toISOString();
          state.lkNotifications.unreadCount = list.filter((x) => !x.read_at).length;
          toast("Подтверждено", "success");
          draw();
          render();
        } catch (e) {
          toast(e.message || "Не удалось подтвердить", "error");
          btn.disabled = false;
        }
      };
    });
  }
  draw();
}

async function openMessagesSheet(forceRefresh = false) {
  openSheet("Сообщения ЛК", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем диалоги...</div>`;
  });
  if (forceRefresh || !state.lkMessages) {
    try {
      state.lkMessages = await apiFetch("/api/lk/messages?page=1");
      if (state.lkMessages?.myUserId) state.lkMyUserId = state.lkMessages.myUserId;
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }

  let search = "";
  let currentPage = state.lkMessages?.pagination?.current_page || 1;
  const body = document.getElementById("sheet-body");
  const rightEl = document.getElementById("sheet-right-action");
  if (rightEl) {
    rightEl.innerHTML = `<button class="sheet-text-btn" id="msg-ref" type="button">Обновить</button>`;
    document.getElementById("msg-ref").onclick = () => openMessagesSheet(true);
  }

  body.innerHTML = `
    <input class="input" id="msg-search" type="search" placeholder="Поиск по фамилии или тексту..." value="" />
    <div id="msg-list" class="sheet-scroll-list"></div>
  `;

  function draw() {
    const myId = state.lkMyUserId || state.lkMessages?.myUserId;
    const dialogs = state.lkMessages?.dialogs || [];
    const pag = state.lkMessages?.pagination || {};
    const q = search.trim().toLowerCase();

    const rows = dialogs
      .map((d) => {
        const isIncoming = myId ? d.from?.id !== myId : true;
        const peer = isIncoming ? d.from || d.to : d.to || d.from;
        const peerName = peer?.fio || peer?.initials || "Пользователь";
        const preview = formatNotificationText(d.text || "").replace(/\s+/g, " ").trim();
        return { d, peer, peerName, preview, isIncoming };
      })
      .filter((x) => !q || x.peerName.toLowerCase().includes(q) || x.preview.toLowerCase().includes(q));

    const listEl = document.getElementById("msg-list");
    if (!listEl) return;
    listEl.innerHTML = !rows.length
      ? `<div class="card center muted">Диалоги не найдены</div>`
      : `<div class="card" style="padding:4px 12px;">
          ${rows
            .map(
              ({ d, peer, peerName, preview, isIncoming }) => `
            <div class="list-item msg-dlg-row" data-uid="${esc(peer?.id)}" data-name="${esc(peerName)}" style="cursor:pointer;">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <span style="font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(peerName)}</span>
                  <span class="small muted" style="flex-shrink:0;">${esc(formatDateTime(d.date))}</span>
                </div>
                <div class="small muted" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${!isIncoming ? "Вы: " : ""}${esc(preview || (d.files?.length ? `📎 Вложение (${d.files.length})` : "Сообщение"))}
                </div>
              </div>
              ${d.unread_count > 0 ? `<span class="pill pill-blue" style="flex-shrink:0;">${d.unread_count}</span>` : `<span class="small muted">›</span>`}
            </div>
          `
            )
            .join("")}
        </div>` +
        (pag.total_entries && dialogs.length < pag.total_entries
          ? `<button class="btn btn-soft btn-full" id="msg-more" type="button" style="margin-top:8px;">Загрузить ещё</button>`
          : "");

    listEl.querySelectorAll(".msg-dlg-row").forEach((el) => {
      el.onclick = () => {
        const uid = el.dataset.uid;
        if (uid) openDialogSheet(uid, el.dataset.name);
      };
    });
    const moreBtn = document.getElementById("msg-more");
    if (moreBtn) {
      moreBtn.onclick = async () => {
        moreBtn.disabled = true;
        try {
          const next = await apiFetch(`/api/lk/messages?page=${currentPage + 1}`);
          currentPage += 1;
          state.lkMessages.dialogs = dialogs.concat(next.dialogs || []);
          state.lkMessages.pagination = next.pagination || pag;
          draw();
        } catch (err) {
          toast(err.message, "error");
          moreBtn.disabled = false;
        }
      };
    }
  }

  document.getElementById("msg-search").oninput = (e) => {
    search = e.target.value;
    draw();
  };
  draw();
}

async function openDialogSheet(userId, titleFallback = "Диалог") {
  openSheet(
    titleFallback,
    (body) => {
      body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем переписку...</div>`;
    },
    `<button class="sheet-text-btn" id="dl-back" type="button">← Диалоги</button>`
  );
  if (document.getElementById("dl-back")) {
    document.getElementById("dl-back").onclick = () => openMessagesSheet(false);
  }

  let data;
  try {
    if (!state.lkMyUserId) {
      try {
        const pr = await apiFetch("/api/lk/profile");
        state.lkMyUserId = pr.id || pr.user?.id || null;
      } catch {}
    }
    data = await apiFetch(`/api/lk/messages/dialog/${encodeURIComponent(userId)}?page=1`);
  } catch (e) {
    document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
    return;
  }

  const contact = data.contact || {};
  let messages = (data.messages || []).slice();
  let pag = data.pagination || {};
  let page = 1;

  document.getElementById("sheet-title").textContent = contact.fio || contact.initials || titleFallback;
  const body = document.getElementById("sheet-body");
  body.innerHTML = `
    ${contact.position ? `<div class="small muted" style="text-align:center;">${esc(contact.position)}</div>` : ""}
    <div id="dl-msgs" class="sheet-scroll-list chat-list"></div>
    <form id="dl-form" class="chat-composer">
      <textarea class="textarea" id="dl-input" rows="1" placeholder="Написать сообщение..." required></textarea>
      <button class="btn btn-primary btn-sm" id="dl-send" type="submit">Отпр.</button>
    </form>
  `;

  function drawMsgs(keepScroll = false) {
    const box = document.getElementById("dl-msgs");
    if (!box) return;
    const prevHeight = box.scrollHeight;
    const chronological = messages.slice().reverse();
    const myId = state.lkMyUserId;

    const loadOlderBtn =
      pag.total_entries && messages.length < pag.total_entries
        ? `<button class="btn btn-soft btn-sm" id="dl-older" type="button" style="align-self:center;margin-bottom:6px;">Загрузить ранние</button>`
        : "";

    box.innerHTML =
      loadOlderBtn +
      (!chronological.length
        ? `<div class="center muted" style="padding:20px;">Сообщений пока нет</div>`
        : chronological
            .map((m) => {
              const fromId = m.from?.id;
              const isMe = myId ? fromId === myId : String(fromId) !== String(userId);
              const text = formatNotificationText(m.content || "");
              const files = Array.isArray(m.files) ? m.files : [];
              return `
                <div class="chat-row ${isMe ? "me" : "them"}">
                  <div class="chat-bubble">
                    ${text ? `<div class="chat-text">${esc(text)}</div>` : ""}
                    ${renderAttachmentsHtml(files)}
                  </div>
                  <div class="chat-time">${esc(formatDateTime(m.date))}</div>
                </div>
              `;
            })
            .join(""));

    bindAttachmentHandlers(box);

    if (keepScroll) {
      box.scrollTop = box.scrollHeight - prevHeight;
    } else {
      box.scrollTop = box.scrollHeight;
    }

    const olderBtn = document.getElementById("dl-older");
    if (olderBtn) {
      olderBtn.onclick = async () => {
        olderBtn.disabled = true;
        try {
          const next = await apiFetch(`/api/lk/messages/dialog/${encodeURIComponent(userId)}?page=${page + 1}`);
          page += 1;
          messages = messages.concat(next.messages || []);
          pag = next.pagination || pag;
          drawMsgs(true);
        } catch (err) {
          toast(err.message, "error");
          olderBtn.disabled = false;
        }
      };
    }
  }

  document.getElementById("dl-form").onsubmit = async (e) => {
    e.preventDefault();
    const inp = document.getElementById("dl-input");
    const btn = document.getElementById("dl-send");
    const text = inp.value.trim();
    if (!text) return;
    btn.disabled = true;
    try {
      const sent = await apiFetch("/api/lk/messages/send", {
        method: "POST",
        body: JSON.stringify({ to: String(userId), content: text }),
      });
      if (sent && (sent.id || sent.content)) {
        messages.unshift(sent);
      } else {
        messages.unshift({
          id: `local_${Date.now()}`,
          from: { id: state.lkMyUserId },
          content: text,
          date: new Date().toISOString(),
          files: [],
        });
      }
      inp.value = "";
      state.lkMessages = null;
      drawMsgs(false);
    } catch (err) {
      toast(err.message || "Не удалось отправить", "error");
    } finally {
      btn.disabled = false;
    }
  };

  drawMsgs(false);
}

async function openAnnouncementsSheet(forceRefresh = false) {
  openSheet("Объявления ЛК", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем объявления...</div>`;
  });
  if (forceRefresh || !state.lkAnnouncements) {
    try {
      state.lkAnnouncements = await apiFetch("/api/lk/announcements?page=1");
    } catch (e) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }

  let search = "";
  let expandedId = null;
  let page = state.lkAnnouncements?.pagination?.current_page || 1;
  const body = document.getElementById("sheet-body");
  const rightEl = document.getElementById("sheet-right-action");
  if (rightEl) {
    rightEl.innerHTML = `<button class="sheet-text-btn" id="ann-ref" type="button">Обновить</button>`;
    document.getElementById("ann-ref").onclick = () => openAnnouncementsSheet(true);
  }

  body.innerHTML = `
    <input class="input" id="ann-search" type="search" placeholder="Поиск по теме или автору..." value="" />
    <div id="ann-list" class="sheet-scroll-list"></div>
  `;

  function draw() {
    const items = state.lkAnnouncements?.announcements || [];
    const pag = state.lkAnnouncements?.pagination || {};
    const q = search.trim().toLowerCase();
    const visible = items.filter((a) => {
      if (!q) return true;
      const hay = `${a.subject || ""} ${a.user?.fio || ""} ${a.user?.initials || ""}`.toLowerCase();
      return hay.includes(q);
    });

    const listEl = document.getElementById("ann-list");
    if (!listEl) return;
    listEl.innerHTML = !visible.length
      ? `<div class="card center muted">Объявлений не найдено</div>`
      : visible
          .map((a) => {
            const unread = a.is_read === 0;
            const isOpen = String(expandedId) === String(a.id);
            const author = a.user?.fio || a.user?.initials || "";
            const files = Array.isArray(a.files) ? a.files : [];
            return `
              <div class="card notif-card ${unread ? "notif-unread" : ""}">
                <div class="ann-head" data-aid="${esc(a.id)}" style="cursor:pointer;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                    <div style="font-weight:700;font-size:14px;">${esc(a.subject || "Объявление")}</div>
                    ${unread ? `<span class="pill pill-blue" style="flex-shrink:0;">Новое</span>` : `<span class="small muted">${isOpen ? "▲" : "▼"}</span>`}
                  </div>
                  <div class="small muted" style="margin-top:4px;">${esc(author)}${a.date ? ` • ${esc(formatDateTime(a.date))}` : ""}</div>
                </div>
                ${
                  isOpen
                    ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">
                        <div class="small" style="white-space:pre-wrap;line-height:1.45;">${esc(formatNotificationText(a.content || ""))}</div>
                        ${
                          files.length
                            ? `<div style="margin-top:8px;">${renderAttachmentsHtml(files)}</div>`
                            : ""
                        }
                        ${
                          a.user?.id
                            ? `<button class="btn btn-soft btn-sm ann-reply" data-uid="${esc(a.user.id)}" data-name="${esc(author)}" type="button" style="margin-top:10px;">💬 Написать автору</button>`
                            : ""
                        }
                      </div>`
                    : ""
                }
              </div>
            `;
          })
          .join("") +
        (pag.total_entries && items.length < pag.total_entries
          ? `<button class="btn btn-soft btn-full" id="ann-more" type="button" style="margin-top:8px;">Загрузить ещё</button>`
          : "");

    listEl.querySelectorAll(".ann-head").forEach((el) => {
      el.onclick = () => {
        const aid = el.dataset.aid;
        expandedId = String(expandedId) === String(aid) ? null : aid;
        const item = items.find((x) => String(x.id) === String(aid));
        if (item && item.is_read === 0) {
          item.is_read = 1;
          if (state.lkAnnouncements) {
            state.lkAnnouncements.unreadCount = items.filter((x) => x.is_read === 0).length;
          }
          if (state.lkCounters && state.lkCounters.announcements > 0) {
            state.lkCounters.announcements -= 1;
          }
          apiFetch("/api/lk/announcements/read", {
            method: "POST",
            body: JSON.stringify({ id: item.id }),
          }).catch(() => {});
          render();
        }
        draw();
      };
    });

    listEl.querySelectorAll(".ann-reply").forEach((btn) => {
      btn.onclick = () => openDialogSheet(btn.dataset.uid, btn.dataset.name);
    });

    bindAttachmentHandlers(listEl);

    const moreBtn = document.getElementById("ann-more");
    if (moreBtn) {
      moreBtn.onclick = async () => {
        moreBtn.disabled = true;
        try {
          const next = await apiFetch(`/api/lk/announcements?page=${page + 1}`);
          page += 1;
          state.lkAnnouncements.announcements = items.concat(next.announcements || []);
          state.lkAnnouncements.pagination = next.pagination || pag;
          draw();
        } catch (err) {
          toast(err.message, "error");
          moreBtn.disabled = false;
        }
      };
    }
  }

  document.getElementById("ann-search").oninput = (e) => {
    search = e.target.value;
    draw();
  };
  draw();
}

const MED_TYPES = {
  1: { short: "ФЛГ", full: "Флюорографическое обследование (ФЛГ)" },
  2: { short: "КТ", full: "Компьютерная томография (КТ)" },
  3: { short: "Рентген", full: "Рентген" },
};

const MED_STATUSES = {
  1: { label: "На рассмотрении", pill: "pill-blue", color: "var(--blue)" },
  2: { label: "Подтверждено", pill: "pill-green", color: "var(--green)" },
  3: { label: "Отклонено", pill: "pill-red", color: "var(--red)" },
  4: { label: "Истекает срок", pill: "pill-orange", color: "var(--orange)" },
  5: { label: "Просрочено", pill: "pill-red", color: "var(--red)" },
};

const MED_REJECT_REASONS = {
  1: "Не читается текст",
  2: "На документе не видна/отсутствует печать",
  3: "Отсутствует название медучреждения",
  4: "Требуется явка во врачебный здравпункт",
  5: "Иное",
};

function medicalTileSummary() {
  if (!state.lkMedical) {
    return {
      val: state.loading.lk ? "..." : "Открыть",
      sub: "ФЛГ и справки здравпункта",
      color: "",
    };
  }
  const active = (Array.isArray(state.lkMedical.active) ? state.lkMedical.active : []).filter((d) => d && typeof d === "object");
  const doc = active.find((d) => d.dict_medical_document_type_id === 1) || active[0];
  if (doc) {
    const st = MED_STATUSES[doc.dict_medical_document_status_id] || { label: "Действует", color: "var(--green)" };
    const tName = MED_TYPES[doc.dict_medical_document_type_id]?.short || "Документ";
    const expStr = formatShortDateRu(doc.expiration_date);
    const hasExp = expStr !== "—";
    const daysLeft = hasExp ? daysUntilDate(doc.expiration_date) : null;
    const leftTxt = daysLeft === null ? "" : daysLeft >= 0 ? ` • ост. ${daysLeft} дн.` : " • истёк";
    const col = daysLeft !== null && daysLeft < 0 ? "var(--red)" : daysLeft !== null && daysLeft <= 30 ? "var(--orange)" : st.color;
    return {
      val: hasExp ? `до ${expStr}` : st.label,
      sub: `${tName} • ${st.label}${leftTxt}`,
      color: col,
    };
  }
  const ex = state.lkMedical.exemption;
  if (ex && typeof ex === "object" && ex.endda) {
    return {
      val: "Медотвод",
      sub: `ФЛГ до ${formatShortDateRu(ex.endda)}`,
      color: "var(--orange)",
    };
  }
  return {
    val: "Нет данных",
    sub: "Действующей ФЛГ нет",
    color: "var(--orange)",
  };
}

async function openMedicalSheet() {
  openSheet("Здравпункт ЛЭТИ", (body) => {
    body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем документы...</div>`;
  });
  try {
    state.lkMedical = await apiFetch("/api/lk/medical");
    render();
  } catch (e) {
    if (!state.lkMedical) {
      document.getElementById("sheet-body").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
      return;
    }
  }
  const med = state.lkMedical || { active: [], entries: [], exemption: null };
  const active = (Array.isArray(med.active) ? med.active : []).filter((d) => d && typeof d === "object");
  const entries = (Array.isArray(med.entries) ? med.entries : []).filter((e) => e && typeof e === "object");
  const ex = med.exemption && typeof med.exemption === "object" ? med.exemption : null;
  const body = document.getElementById("sheet-body");

  body.innerHTML = `
    <div class="sheet-scroll-list">
      ${
        ex && ex.endda
          ? `<div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <b>Медотвод от ФЛГ</b>
                <span class="pill pill-orange">до ${esc(formatShortDateRu(ex.endda))}</span>
              </div>
              <div class="small muted" style="margin-top:4px;">Медицинский отвод от флюорографического обследования.</div>
            </div>`
          : ""
      }
      <div class="small muted" style="font-weight:700;">Действующие документы</div>
      ${
        active.length
          ? active
              .map((d) => {
                const typeInfo = MED_TYPES[d.dict_medical_document_type_id] || { full: "Медицинский документ" };
                const st = MED_STATUSES[d.dict_medical_document_status_id] || { label: "Статус неизвестен", pill: "pill-gray" };
                const exp = formatShortDateRu(d.expiration_date);
                const hasExp = exp !== "—";
                const daysLeft = hasExp ? daysUntilDate(d.expiration_date) : null;
                const leftTxt =
                  daysLeft === null
                    ? ""
                    : daysLeft > 0
                    ? `Осталось ${daysLeft} дн.`
                    : daysLeft === 0
                    ? "Истекает сегодня"
                    : `Просрочен на ${Math.abs(daysLeft)} дн.`;
                return `
                  <div class="card">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                      <div style="min-width:0;">
                        <div style="font-weight:700;font-size:14px;">${esc(typeInfo.full)}</div>
                        <div class="small muted" style="margin-top:3px;">${hasExp ? `Действует до <b>${esc(exp)}</b>` : "Срок не указан"}${leftTxt ? ` • ${esc(leftTxt)}` : ""}</div>
                      </div>
                      <span class="pill ${st.pill}" style="flex-shrink:0;">${esc(st.label)}</span>
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="card center muted">Действующих справок ФЛГ / КТ пока нет</div>`
      }
      ${
        entries.length
          ? `<div class="small muted" style="font-weight:700;margin-top:4px;">Мои заявки</div>
             <div class="card" style="padding:4px 12px;">
               ${entries
                 .map((e) => {
                   const typeInfo = MED_TYPES[e.dict_medical_document_type_id] || { full: "Документ" };
                   const st = MED_STATUSES[e.dict_medical_document_status_id] || { label: "Статус неизвестен", pill: "pill-gray" };
                   const reason = e.dict_medical_document_reject_reason_id
                     ? MED_REJECT_REASONS[e.dict_medical_document_reject_reason_id] || ""
                     : "";
                   return `
                     <div class="list-item" style="flex-direction:column;align-items:stretch;gap:4px;">
                       <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                         <b style="font-size:13px;">${esc(typeInfo.full)}</b>
                         <span class="pill ${st.pill}">${esc(st.label)}</span>
                       </div>
                       ${e.checkup_date ? `<div class="small muted">Дата подачи / обследования: ${esc(formatShortDateRu(e.checkup_date))}</div>` : ""}
                       ${reason ? `<div class="small" style="color:var(--red);">Причина: ${esc(reason)}</div>` : ""}
                       ${e.comment ? `<div class="small muted">Комментарий: ${esc(e.comment)}</div>` : ""}
                     </div>
                   `;
                 })
                 .join("")}
             </div>`
          : ""
      }
      <a class="btn btn-primary btn-full" href="https://lk.etu.ru/med/" target="_blank" rel="noopener" style="text-decoration:none;">Открыть Здравпункт (lk.etu.ru/med) ↗</a>
    </div>
  `;
}

async function openCanteenSheet(forceRefresh = false) {
  let screenFilter = "all"; // all | main | drinks
  let catFilter = "all";
  let search = "";

  openSheet(
    "Буфет ЛЭТИ",
    (body) => {
      body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем меню буфета...</div>`;
    },
    `<button class="sheet-text-btn" id="cnt-ref" type="button">Обновить</button>`
  );

  async function fetchMenu(force = false) {
    state.loading.canteen = true;
    try {
      state.canteen = await apiFetch(`/api/canteen/menu${force ? "?force=1" : ""}`);
      state.errors.canteen = null;
    } catch (e) {
      state.errors.canteen = e.message || "Не удалось загрузить меню";
    } finally {
      state.loading.canteen = false;
    }
  }

  if (forceRefresh || !state.canteen) {
    await fetchMenu(forceRefresh);
  }

  const refBtn = document.getElementById("cnt-ref");
  if (refBtn) {
    refBtn.onclick = async () => {
      refBtn.disabled = true;
      await fetchMenu(true);
      refBtn.disabled = false;
      draw();
    };
  }

  const body = document.getElementById("sheet-body");
  function formatPrice(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    return /\d$/.test(s) ? `${s} ₽` : s;
  }

  function draw() {
    if (!body) return;
    if (state.loading.canteen && !state.canteen) {
      body.innerHTML = `<div class="center muted" style="padding:24px;">Загружаем меню буфета...</div>`;
      return;
    }
    const data = state.canteen || { categories: [], fallbackUrls: {} };
    const allCats = Array.isArray(data.categories) ? data.categories : [];
    const byScreen = allCats.filter((c) => screenFilter === "all" || c.screen === screenFilter);
    if (catFilter !== "all" && !byScreen.some((c) => c.id === catFilter)) {
      catFilter = "all";
    }

    const q = search.trim().toLowerCase();
    const visibleCats = byScreen
      .filter((c) => catFilter === "all" || c.id === catFilter)
      .map((c) => ({
        ...c,
        items: (c.items || []).filter((it) => {
          if (!q) return true;
          return `${it.name || ""} ${it.desc || ""}`.toLowerCase().includes(q);
        }),
      }))
      .filter((c) => c.items.length > 0);

    const updTxt = data.updatedAt ? formatDateTime(data.updatedAt) : "";
    const metaInfo = [
      updTxt ? `Обновлено: ${updTxt}` : "",
      data.stale ? "кэш (нет сети)" : data.cached ? "из кэша (30 мин)" : "",
    ]
      .filter(Boolean)
      .join(" • ");

    body.innerHTML = `
      <div class="segmented">
        ${[
          ["all", "Все"],
          ["main", "Основное меню"],
          ["drinks", "Напитки"],
        ]
          .map(
            ([k, lbl]) =>
              `<button class="seg-btn ${screenFilter === k ? "active" : ""}" data-cscr="${k}" type="button">${lbl}</button>`
          )
          .join("")}
      </div>
      <input class="input" id="cnt-search" type="search" placeholder="Поиск блюда или напитка..." value="${esc(search)}" />
      ${
        byScreen.length > 1
          ? `<div class="year-chips">
              <button class="year-chip ${catFilter === "all" ? "active" : ""}" data-ccat="all" type="button">Все разделы</button>
              ${byScreen
                .map(
                  (c) =>
                    `<button class="year-chip ${catFilter === c.id ? "active" : ""}" data-ccat="${esc(c.id)}" type="button">${esc(c.title)}</button>`
                )
                .join("")}
            </div>`
          : ""
      }
      ${metaInfo ? `<div class="small muted" style="padding:0 2px;">${esc(metaInfo)}</div>` : ""}
      ${data.note ? `<div class="beta-banner">${esc(data.note)}</div>` : ""}
      ${state.errors.canteen ? `<div class="error-box">${esc(state.errors.canteen)}</div>` : ""}
      <div class="sheet-scroll-list">
        ${
          !allCats.length
            ? `<div class="card center" style="padding:18px 14px;">
                <div class="muted" style="font-size:14px;">Актуальное меню на табло сейчас отсутствует</div>
                <div class="small muted" style="margin-top:6px;">Можно открыть исходное веб-табло напрямую:</div>
                <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px;">
                  <a class="btn btn-soft btn-sm" href="${esc(data.fallbackUrls?.main || "http://latte.tvstend.ru/reklama")}" target="_blank" rel="noopener" style="text-decoration:none;">Основное меню ↗</a>
                  <a class="btn btn-soft btn-sm" href="${esc(data.fallbackUrls?.drinks || "http://latte.tvstend.ru/china4")}" target="_blank" rel="noopener" style="text-decoration:none;">Напитки ↗</a>
                </div>
              </div>`
            : !visibleCats.length
            ? `<div class="card center muted">По вашему запросу ничего не найдено</div>`
            : visibleCats
                .map(
                  (c) => `
                <div class="small muted" style="font-weight:700;margin:6px 2px 4px;">${esc(c.title)}</div>
                <div class="card" style="padding:4px 12px;">
                  ${c.items
                    .map((it) => {
                      const sub = [it.desc, it.weight, it.kcal].filter(Boolean).join(" • ");
                      const pr = formatPrice(it.price);
                      return `
                        <div class="canteen-item">
                          <div style="min-width:0;">
                            <div style="font-size:14px;font-weight:700;line-height:1.3;">${esc(it.name)}</div>
                            ${sub ? `<div class="small muted" style="margin-top:2px;">${esc(sub)}</div>` : ""}
                          </div>
                          ${pr ? `<span class="canteen-price">${esc(pr)}</span>` : ""}
                        </div>
                      `;
                    })
                    .join("")}
                </div>
              `
                )
                .join("")
        }
        ${
          allCats.length
            ? `<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;padding-top:4px;">
                <a class="btn btn-soft btn-sm" href="http://latte.tvstend.ru/" target="_blank" rel="noopener" style="text-decoration:none;">Открыть табло latte.tvstend.ru ↗</a>
              </div>`
            : ""
        }
      </div>
    `;

    body.querySelectorAll("[data-cscr]").forEach((b) => {
      b.onclick = () => {
        screenFilter = b.dataset.cscr;
        catFilter = "all";
        draw();
      };
    });
    body.querySelectorAll("[data-ccat]").forEach((b) => {
      b.onclick = () => {
        catFilter = b.dataset.ccat;
        draw();
      };
    });
    const srch = document.getElementById("cnt-search");
    if (srch) {
      srch.oninput = (e) => {
        const pos = srch.selectionStart;
        search = e.target.value;
        draw();
        const el = document.getElementById("cnt-search");
        if (el) {
          el.focus();
          if (typeof pos === "number") el.setSelectionRange(pos, pos);
        }
      };
    }
    attachChipFades(body);
  }

  draw();
}

const ETU_CAMPUS_BUILDINGS = [
  {
    id: "5",
    label: "5 корпус",
    subtitle: "Главный вход с ул. Профессора Попова",
    desc: "Основной учебный и административный корпус со стороны ул. Проф. Попова, д. 5. Рядом проход в корпуса 3 и 1, деканаты и учебные аудитории.",
    rooms: "Аудитории 51xx–54xx",
  },
  {
    id: "1",
    label: "1 корпус",
    subtitle: "Южная часть кампуса • ул. Инструментальная",
    desc: "Исторический корпус на территории кампуса. Переходы соединяют его с корпусами 2 и 3.",
    rooms: "Аудитории 11xx–14xx",
  },
  {
    id: "2",
    label: "2 корпус",
    subtitle: "Западная линия кампуса",
    desc: "Учебный и лабораторный корпус в западной части квартала рядом с 1-м корпусом и главным двором.",
    rooms: "Аудитории 21xx–24xx",
  },
  {
    id: "3",
    label: "3 корпус",
    subtitle: "Центральный блок между 5, 1 и 6 корпусами",
    desc: "Центральный учебный корпус с поточными аудиториями, переходами и основными зонами питания.",
    rooms: "Аудитории 31xx–34xx",
  },
  {
    id: "4",
    label: "4 корпус",
    subtitle: "Со стороны Аптекарского проспекта",
    desc: "Корпус в восточной части территории вдоль Аптекарского проспекта.",
    rooms: "Аудитории 41xx–44xx",
  },
  {
    id: "6",
    label: "6 корпус",
    subtitle: "Юго-восточный блок • Аптекарский пр.",
    desc: "Учебный корпус со входом со двора и проходом со стороны Аптекарского проспекта / ул. Инструментальной.",
    rooms: "Аудитории 61xx–64xx",
  },
  {
    id: "7",
    label: "7 корпус",
    subtitle: "Аптекарский проспект (юг)",
    desc: "Корпус в юго-восточной части кампуса со стороны Аптекарского проспекта.",
    rooms: "Аудитории 71xx–74xx",
  },
  {
    id: "8",
    label: "8 корпус",
    subtitle: "Восточный корпус у Аптекарского проспекта",
    desc: "Отдельно расположенный корпус со стороны Аптекарского проспекта.",
    rooms: "Аудитории 8xxx",
  },
  {
    id: "D",
    label: "Корпус D / Технопарк",
    subtitle: "Юго-западная часть территории",
    desc: "Проектные пространства, лаборатории и студенческие коворкинги ближе к ул. Инструментальной.",
    rooms: "Пространства D / коворкинги",
  },
];

function openCampusMapSheet() {
  let selectedId = "5";
  openSheet("Карта кампуса", (body) => {
    body.innerHTML = "";
  });
  const titleEl = document.getElementById("sheet-title");
  if (titleEl) {
    titleEl.innerHTML = 'Карта кампуса <span class="pill pill-orange" style="margin-left:6px;font-size:11px;vertical-align:middle;">Бета</span>';
  }
  const body = document.getElementById("sheet-body");

  function draw() {
    if (!body) return;
    const b = ETU_CAMPUS_BUILDINGS.find((x) => x.id === selectedId) || ETU_CAMPUS_BUILDINGS[0];
    body.innerHTML = `
      <div class="beta-banner">
        <span>⚠️</span>
        <span><b>Бета-версия:</b> схема корпусов носит ориентировочный характер и будет уточняться.</span>
      </div>
      <div class="campus-map-wrap">
        <svg class="campus-svg" viewBox="0 0 600 410" role="img" aria-label="Схема кампуса СПбГЭТУ ЛЭТИ">
          <rect x="34" y="46" width="500" height="316" rx="16" class="map-yard" />
          <rect x="44" y="56" width="110" height="72" rx="12" class="map-park" />
          <text x="99" y="96" class="map-street" text-anchor="middle" style="font-size:10px;">Сквер</text>

          <line x1="16" y1="26" x2="584" y2="26" class="map-road" />
          <text x="300" y="16" class="map-street" text-anchor="middle">ул. Профессора Попова (д. 5)</text>

          <line x1="564" y1="26" x2="564" y2="386" class="map-road" />
          <text x="580" y="210" class="map-street" text-anchor="middle" transform="rotate(-90 580 210)">Аптекарский проспект</text>

          <line x1="16" y1="386" x2="584" y2="386" class="map-road" />
          <text x="330" y="403" class="map-street" text-anchor="middle">ул. Инструментальная</text>
          <text x="22" y="403" class="map-street" style="fill:var(--blue);font-size:10px;">↙ к м. Петроградская</text>

          <g transform="translate(514, 62)">
            <circle cx="0" cy="0" r="14" fill="var(--surface)" stroke="var(--border)" />
            <text x="0" y="4" class="map-street" text-anchor="middle" style="font-weight:800;font-size:10px;">С ↑</text>
          </g>

          <line x1="258" y1="128" x2="258" y2="164" stroke="var(--border)" stroke-width="6" />
          <line x1="200" y1="210" x2="232" y2="210" stroke="var(--border)" stroke-width="6" />
          <line x1="336" y1="210" x2="366" y2="210" stroke="var(--border)" stroke-width="6" />
          <line x1="284" y1="252" x2="284" y2="286" stroke="var(--border)" stroke-width="6" />

          <g class="map-bldg ${selectedId === "5" ? "active" : ""}" data-bldg="5">
            <rect x="172" y="56" width="176" height="72" rx="10" class="map-bldg-shape" />
            <text x="260" y="88" class="map-bldg-num">5</text>
            <text x="260" y="109" class="map-street" text-anchor="middle" style="font-size:10px;">Главный вход</text>
          </g>

          <g class="map-bldg ${selectedId === "4" ? "active" : ""}" data-bldg="4">
            <rect x="384" y="64" width="108" height="70" rx="10" class="map-bldg-shape" />
            <text x="438" y="99" class="map-bldg-num">4</text>
          </g>

          <g class="map-bldg ${selectedId === "8" ? "active" : ""}" data-bldg="8">
            <rect x="444" y="152" width="72" height="58" rx="10" class="map-bldg-shape" />
            <text x="480" y="181" class="map-bldg-num">8</text>
          </g>

          <g class="map-bldg ${selectedId === "2" ? "active" : ""}" data-bldg="2">
            <rect x="74" y="154" width="126" height="66" rx="10" class="map-bldg-shape" />
            <text x="137" y="187" class="map-bldg-num">2</text>
          </g>

          <g class="map-bldg ${selectedId === "3" ? "active" : ""}" data-bldg="3">
            <rect x="232" y="164" width="104" height="88" rx="10" class="map-bldg-shape" />
            <text x="284" y="208" class="map-bldg-num">3</text>
          </g>

          <g class="map-bldg ${selectedId === "6" ? "active" : ""}" data-bldg="6">
            <rect x="366" y="182" width="66" height="106" rx="10" class="map-bldg-shape" />
            <text x="399" y="235" class="map-bldg-num">6</text>
          </g>

          <g class="map-bldg ${selectedId === "7" ? "active" : ""}" data-bldg="7">
            <rect x="446" y="240" width="72" height="104" rx="10" class="map-bldg-shape" />
            <text x="482" y="292" class="map-bldg-num">7</text>
          </g>

          <g class="map-bldg ${selectedId === "1" ? "active" : ""}" data-bldg="1">
            <rect x="220" y="286" width="144" height="62" rx="10" class="map-bldg-shape" />
            <text x="292" y="317" class="map-bldg-num">1</text>
          </g>

          <g class="map-bldg ${selectedId === "D" ? "active" : ""}" data-bldg="D">
            <rect x="64" y="264" width="114" height="72" rx="10" class="map-bldg-shape" />
            <text x="121" y="300" class="map-bldg-num">D</text>
          </g>
        </svg>
      </div>
      <div class="year-chips">
        ${ETU_CAMPUS_BUILDINGS.map(
          (item) =>
            `<button class="year-chip ${selectedId === item.id ? "active" : ""}" data-bchip="${esc(item.id)}" type="button">${esc(item.id === "D" ? "D / Технопарк" : `${item.id} корп.`)}</button>`
        ).join("")}
      </div>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <b style="font-size:15px;">${esc(b.label)}</b>
          <span class="pill pill-blue">${esc(b.rooms)}</span>
        </div>
        <div class="small muted" style="margin-top:3px;">${esc(b.subtitle)}</div>
        <div class="small" style="margin-top:8px;line-height:1.45;">${esc(b.desc)}</div>
      </div>
    `;

    body.querySelectorAll("[data-bldg], [data-bchip]").forEach((el) => {
      el.onclick = () => {
        selectedId = el.dataset.bldg || el.dataset.bchip;
        draw();
      };
    });
    attachChipFades(body);
  }

  draw();
}

function campusSectionHtml() {
  return `
    <div class="section-label">Кампус ЛЭТИ</div>
    <div class="lk-grid">
      <button class="lk-tile" id="campus-tile-canteen" type="button">
        <div class="lk-tile-head"><span>🍽️ Буфет ЛЭТИ</span><span>›</span></div>
        <div class="lk-tile-val" style="font-size:17px;">Меню и цены</div>
        <div class="lk-tile-sub">Основное меню и напитки</div>
      </button>
      <button class="lk-tile" id="campus-tile-map" type="button">
        <div class="lk-tile-head"><span>🗺️ Карта</span><span class="pill pill-orange" style="font-size:10px;padding:1px 6px;">Бета</span></div>
        <div class="lk-tile-val" style="font-size:17px;">Корпуса</div>
        <div class="lk-tile-sub">Ориентировочная схема</div>
      </button>
    </div>
  `;
}

function nativeSettingsHtml() {
  if (!isNativeApp()) return "";
  const ns = state.nativeSettings || {
    lessonReminders: false,
    leadMinutes: 10,
    lkAlerts: false,
    permission: "unknown",
  };
  const leads = [5, 10, 15, 20, 30];
  return `
    <div class="section-label">Уведомления и виджет</div>
    <div class="card" style="padding:4px 14px;">
      <label class="list-item" style="cursor:pointer;">
        <div>
          <div>Напоминания о парах</div>
          <div class="small muted">Локально перед началом занятия</div>
        </div>
        <input type="checkbox" id="ns-reminders" ${ns.lessonReminders ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--blue);" />
      </label>
      ${
        ns.lessonReminders
          ? `<div class="list-item" style="flex-direction:column;align-items:stretch;gap:8px;">
              <span>Напомнить заранее</span>
              <div class="seg-compact" id="ns-lead-seg">
                ${leads
                  .map(
                    (m) =>
                      `<button class="seg-btn ${Number(ns.leadMinutes) === m ? "active" : ""}" data-lead="${m}" type="button">${m} мин</button>`
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }
      <label class="list-item" style="cursor:pointer;">
        <div>
          <div>Уведомления из ЛК</div>
          <div class="small muted">${state.native?.platform === "ios" ? "Фоновая проверка новых сообщений (best-effort)" : "Фоновая проверка новых сообщений"}</div>
        </div>
        <input type="checkbox" id="ns-lk-alerts" ${ns.lkAlerts ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--blue);" />
      </label>
      ${
        ns.permission === "denied"
          ? `<div class="list-item" style="color:var(--orange);font-size:12px;">
              <span>Разрешение на уведомления отключено в настройках системы</span>
            </div>`
          : ""
      }
      <div class="list-item" id="ns-test" style="cursor:pointer;">
        <span style="color:var(--blue);">Проверить уведомление</span>
        <span class="muted">›</span>
      </div>
      <div class="list-item" id="ns-sync-widget" style="cursor:pointer;">
        <span style="color:var(--blue);">Обновить виджет расписания</span>
        <span class="muted">↻</span>
      </div>
    </div>
  `;
}

function renderProfile(main) {
  if (state.authPending) {
    main.innerHTML = `<div class="card center muted" style="padding:28px 16px;">Загрузка…</div>`;
    return;
  }
  const isStandalone =
    isNativeApp() ||
    window.navigator.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches;

  const installCard = !isStandalone && isLocalHostOrigin()
    ? `<div class="card">
        <div style="font-weight:700;font-size:15px;">📲 Установить как приложение на iPhone</div>
        <p class="small muted" style="margin:6px 0 0;">
          В Safari нажмите кнопку <b>«Поделиться»</b> (квадрат со стрелкой вверх) и выберите <b>«На экран „Домой“»</b>. Приложение появится с иконкой рядом с обычными программами!
        </p>
        ${
          state.serverInfo?.ips?.length
            ? `<div class="small muted" style="margin-top:8px;">Адрес для iPhone в этой Wi-Fi сети: <b>http://${esc(state.serverInfo.ips[0])}:${state.serverInfo.port}</b></div>`
            : ""
        }
      </div>`
    : "";

  const userCard = state.user
    ? `<div class="card">
        <div style="display:flex;align-items:center;gap:14px;">
          <div class="avatar">${esc((state.user.surname?.[0] || "") + (state.user.name?.[0] || ""))}</div>
          <div>
            <div style="font-weight:700;font-size:16px;">${esc(fullName(state.user))}</div>
            ${state.user.email ? `<div class="small muted">${esc(state.user.email)}</div>` : ""}
            <div class="meta-row" style="margin-top:6px;margin-bottom:0;">
              <span class="pill pill-blue">Группа ${esc(userGroupNumber(state.user) || state.groupNumber)}</span>
              ${isPermanentLeader() ? `<span class="pill pill-indigo">👑 Староста</span>` : ""}
            </div>
          </div>
        </div>
        <button class="btn btn-danger btn-full" id="pr-logout" style="margin-top:12px;">Выйти из ETU ID</button>
      </div>`
    : `<div class="card">
        <div style="font-weight:700;font-size:16px;">Гостевой режим</div>
        <p class="small muted" style="margin:6px 0 12px;">Войдите через официальный ETU ID, чтобы загрузить посещаемость, зачётку, баланс общежития, статистику и СКУД.</p>
        <button class="btn btn-primary btn-full" id="pr-login">Войти через ETU ID</button>
      </div>`;

  let lkHtml = "";
  if (state.user) {
    if (!state.lkConnected) {
      lkHtml = `
        <div class="card">
          <div style="font-weight:700;font-size:15px;">🎓 Зачётка, общежитие и стипендия</div>
          <p class="small muted" style="margin:6px 0 10px;">Перезайдите один раз через ETU ID, чтобы подключить данные с <b>lk.etu.ru</b>.</p>
          <button class="btn btn-primary btn-sm" id="pr-lk-connect" type="button">Подключить ЛК ЛЭТИ</button>
        </div>
      `;
    } else {
      if (!state.lkGradebook && !state.lkHostel && !state.lkNotifications && !state.lkCounters && !state.loading.lk) {
        loadLkData();
      }
      const gpaInfo = state.lkGradebook ? computeGpa(state.lkGradebook.grades) : null;
      const hostelList = (Array.isArray(state.lkHostel?.contracts) ? state.lkHostel.contracts : []).filter(hasHostelData);
      const firstHostel = hostelList[0] || null;
      const hostelBalValid =
        firstHostel &&
        firstHostel.balance !== undefined &&
        firstHostel.balance !== null &&
        firstHostel.balance !== "" &&
        Number.isFinite(Number(firstHostel.balance));
      const hostelBalNum = hostelBalValid ? Number(firstHostel.balance) : null;
      const hostelPayNum = Number(firstHostel?.monthly_payment ?? 0);
      const hostelSub = firstHostel ? hostelDormLabel(firstHostel) || (firstHostel.number ? `Договор ${firstHostel.number}` : "Договор и баланс") : "";
      const schList = Array.isArray(state.lkScholarships?.scholarships) ? state.lkScholarships.scholarships : [];
      const notifList = Array.isArray(state.lkNotifications?.notifications) ? state.lkNotifications.notifications : [];
      const notifUnread = unreadNotificationsCount();
      const msgUnread = Number(state.lkCounters?.messages || 0);
      const annUnread = Number(state.lkCounters?.announcements || 0);

      lkHtml = `
        <div class="section-label">
          <span>Личный кабинет ЛЭТИ</span>
          <span class="spacer"></span>
          <button class="sheet-text-btn small" id="pr-lk-ref">Обновить</button>
        </div>
        <div class="lk-grid">
          <button class="lk-tile" id="lk-tile-gb" type="button">
            <div class="lk-tile-head"><span>🎓 Зачётка</span><span>›</span></div>
            <div class="lk-tile-val">${gpaInfo ? gpaInfo.gpa : state.loading.lk ? "..." : "—"}</div>
            <div class="lk-tile-sub">${gpaInfo ? `Оценок: ${gpaInfo.totalGrades}${gpaInfo.debts ? ` • долги: ${gpaInfo.debts}` : ""}` : "Средний балл и оценки"}</div>
          </button>
          ${
            firstHostel
              ? `<button class="lk-tile" id="lk-tile-hostel" type="button">
                  <div class="lk-tile-head"><span>🏠 Общежитие</span><span>›</span></div>
                  <div class="lk-tile-val" style="${hostelBalNum !== null ? `color:${hostelBalNum >= hostelPayNum ? "var(--green)" : "var(--red)"};` : ""}">
                    ${hostelBalNum !== null ? `${hostelBalNum} ₽` : "Открыть"}
                  </div>
                  <div class="lk-tile-sub">${esc(hostelSub)}</div>
                </button>`
              : ""
          }
          <button class="lk-tile" id="lk-tile-msg" type="button">
            <div class="lk-tile-head"><span>💬 Сообщения</span><span>›</span></div>
            <div class="lk-tile-val" style="${msgUnread > 0 ? "color:var(--blue);" : ""}">
              ${state.lkCounters ? (msgUnread > 0 ? `${msgUnread} новых` : "Диалоги") : state.loading.lk ? "..." : "Открыть"}
            </div>
            <div class="lk-tile-sub">Преподаватели и деканат</div>
          </button>
          <button class="lk-tile" id="lk-tile-ann" type="button">
            <div class="lk-tile-head"><span>📣 Объявления</span><span>›</span></div>
            <div class="lk-tile-val" style="${annUnread > 0 ? "color:var(--blue);" : ""}">
              ${state.lkCounters ? (annUnread > 0 ? `${annUnread} новых` : "Список") : state.loading.lk ? "..." : "Открыть"}
            </div>
            <div class="lk-tile-sub">Рассылки и файлы</div>
          </button>
          <button class="lk-tile" id="lk-tile-notif" type="button">
            <div class="lk-tile-head"><span>🔔 Уведомления</span><span>›</span></div>
            <div class="lk-tile-val" style="${notifUnread > 0 ? "color:var(--blue);" : ""}">
              ${state.lkNotifications ? (notifUnread > 0 ? `${notifUnread} новых` : notifList.length) : state.loading.lk ? "..." : "—"}
            </div>
            <div class="lk-tile-sub">
              ${state.lkNotifications ? (notifUnread > 0 ? `Всего сообщений: ${notifList.length}` : notifList.length ? "Все прочитаны" : "Новых сообщений нет") : "Оповещения из ЛК ЛЭТИ"}
            </div>
          </button>
          ${(() => {
            const ms = medicalTileSummary();
            return `
              <button class="lk-tile" id="lk-tile-med" type="button">
                <div class="lk-tile-head"><span>🩺 Здравпункт</span><span>›</span></div>
                <div class="lk-tile-val" style="${ms.color ? `color:${ms.color};` : ""}">${esc(ms.val)}</div>
                <div class="lk-tile-sub">${esc(ms.sub)}</div>
              </button>
            `;
          })()}
          ${
            schList.length
              ? `<button class="lk-tile" id="lk-tile-sch" type="button">
                  <div class="lk-tile-head"><span>💳 Стипендия</span><span>›</span></div>
                  <div class="lk-tile-val" style="color:var(--green);">${esc(schList[0].sum ?? 0)} ₽</div>
                  <div class="lk-tile-sub">${esc(schList[0].title || schList[0].name || "Назначенная выплата")}</div>
                </button>`
              : ""
          }
        </div>
      `;
    }
  }

  let pacsHtml = "";
  if (state.user) {
    if (!state.pacsRecords.length && !state.loading.pacs && !state.errors.pacs) {
      loadPacs();
    }
    const shownPacs = state.showAllPacs ? state.pacsRecords : state.pacsRecords.slice(0, 15);
    pacsHtml = `
      <div class="section-label">
        <span>Мой СКУД</span>
        <span class="spacer"></span>
        <button class="sheet-text-btn small" id="pr-pacs-ref">Обновить</button>
      </div>
      <div class="card" style="padding:4px 14px;">
        ${
          state.loading.pacs && !state.pacsRecords.length
            ? `<div class="center muted" style="padding:14px;">Загружаем проходы...</div>`
            : shownPacs.length
            ? shownPacs
                .map((r) => {
                  const rawTitle = r.source?.title || "Турникет ЛЭТИ";
                  const timeStr = formatDateTime(r.time);
                  const displayTitle =
                    rawTitle === "Неизвестный турникет" && timeStr.endsWith("23:59")
                      ? "Авто-выход системы"
                      : rawTitle;
                  return `
              <div class="list-item">
                <div>
                  <div style="font-size:14px;font-weight:600;">${esc(displayTitle)}</div>
                  <div class="small muted">${esc(timeStr)}</div>
                </div>
                <span class="pill ${r.type === "enter" ? "pill-green" : "pill-gray"}">${r.type === "enter" ? "Вход" : "Выход"}</span>
              </div>
            `;
                })
                .join("") +
              (state.pacsRecords.length > 15
                ? `<div class="list-item" id="pr-pacs-more" style="cursor:pointer;justify-content:center;color:var(--blue);font-size:13px;font-weight:600;">
                    ${state.showAllPacs ? "Свернуть" : `Показать все (${state.pacsRecords.length})`}
                  </div>`
                : "")
            : `<div class="center muted" style="padding:14px;">Нет записей о проходах</div>`
        }
      </div>
    `;
  }

  main.innerHTML = `
    ${userCard}
    ${lkHtml}
    ${campusSectionHtml()}
    ${installCard}
    ${pacsHtml}
    ${nativeSettingsHtml()}
    <div class="section-label">Настройки</div>
    <div class="card" style="padding:4px 14px;">
      <div class="list-item" id="pr-grp" style="cursor:pointer;">
        <span>Группа по умолчанию</span>
        <span class="muted">${esc(state.groupNumber)} ▾</span>
      </div>
      <div class="list-item" style="flex-direction:column;align-items:stretch;gap:8px;">
        <span>Тема оформления</span>
        <div class="segmented" id="pr-theme-seg">
          ${[
            ["auto", "Системная"],
            ["light", "Светлая"],
            ["dark", "Тёмная"],
          ]
            .map(
              ([k, lbl]) =>
                `<button class="seg-btn ${state.theme === k ? "active" : ""}" data-theme-val="${k}" type="button">${lbl}</button>`
            )
            .join("")}
        </div>
      </div>
      <div class="list-item" id="pr-clear-cache" style="cursor:pointer;">
        <span style="color:var(--red);">Очистить кэш расписания</span>
      </div>
    </div>
    <div class="section-label">Порталы ЛЭТИ</div>
    <div class="card" style="padding:4px 14px;">
      ${
        state.user && state.lkConnected && state.lkMaxLink?.url
          ? `<a class="list-item" href="${esc(state.lkMaxLink.url)}" target="_blank" rel="noopener" style="text-decoration:none;color:var(--blue);">Чат группы${state.lkMaxLink.groupName ? ` ${esc(state.lkMaxLink.groupName)}` : ""} в MAX ↗</a>`
          : ""
      }
      <a class="list-item" href="https://lk.etu.ru/student" target="_blank" rel="noopener" style="text-decoration:none;color:var(--blue);">Личный кабинет (lk.etu.ru) ↗</a>
      <a class="list-item" href="https://digital.etu.ru/attendance/student" target="_blank" rel="noopener" style="text-decoration:none;color:var(--blue);">ИС Посещаемость (digital.etu.ru) ↗</a>
    </div>
  `;

  if (document.getElementById("pr-login")) document.getElementById("pr-login").onclick = () => openLoginSheet();
  if (document.getElementById("pr-lk-connect")) document.getElementById("pr-lk-connect").onclick = () => openLoginSheet();
  if (document.getElementById("pr-lk-ref")) document.getElementById("pr-lk-ref").onclick = () => loadLkData(true);
  if (document.getElementById("lk-tile-gb")) document.getElementById("lk-tile-gb").onclick = () => openGradebookSheet();
  if (document.getElementById("lk-tile-hostel")) document.getElementById("lk-tile-hostel").onclick = () => openHostelSheet();
  if (document.getElementById("lk-tile-msg")) document.getElementById("lk-tile-msg").onclick = () => openMessagesSheet();
  if (document.getElementById("lk-tile-ann")) document.getElementById("lk-tile-ann").onclick = () => openAnnouncementsSheet();
  if (document.getElementById("lk-tile-notif")) document.getElementById("lk-tile-notif").onclick = () => openNotificationsSheet();
  if (document.getElementById("lk-tile-med")) document.getElementById("lk-tile-med").onclick = () => openMedicalSheet();
  if (document.getElementById("lk-tile-sch")) document.getElementById("lk-tile-sch").onclick = () => openScholarshipsSheet();
  if (document.getElementById("campus-tile-canteen")) document.getElementById("campus-tile-canteen").onclick = () => openCanteenSheet();
  if (document.getElementById("campus-tile-map")) document.getElementById("campus-tile-map").onclick = () => openCampusMapSheet();
  async function saveNativePref(patch) {
    const cur = state.nativeSettings || { lessonReminders: false, leadMinutes: 10, lkAlerts: false };
    const next = { ...cur, ...patch };
    state.nativeSettings = next;
    render();
    try {
      const res = await apiFetch("/api/native/settings", { method: "POST", body: JSON.stringify(next) });
      if (res?.permission && res.permission !== "requested") {
        state.nativeSettings.permission = res.permission;
      }
      if (res?.permission === "denied" && (next.lessonReminders || next.lkAlerts)) {
        toast("Разрешите уведомления в настройках телефона", "error");
      }
      await syncNativeSchedule();
      render();
    } catch (err) {
      toast(err.message || "Ошибка сохранения настроек", "error");
    }
  }
  if (document.getElementById("ns-reminders")) {
    document.getElementById("ns-reminders").onchange = (e) => saveNativePref({ lessonReminders: e.target.checked });
  }
  document.querySelectorAll("#ns-lead-seg [data-lead]").forEach((btn) => {
    btn.onclick = () => saveNativePref({ leadMinutes: Number(btn.dataset.lead) });
  });
  if (document.getElementById("ns-lk-alerts")) {
    document.getElementById("ns-lk-alerts").onchange = (e) => saveNativePref({ lkAlerts: e.target.checked });
  }
  if (document.getElementById("ns-test")) {
    document.getElementById("ns-test").onclick = async () => {
      try {
        const res = await apiFetch("/api/native/test-notification", { method: "POST", body: "{}" });
        if (res?.ok) toast("Тестовое уведомление отправлено", "success");
        else toast(res?.error || "Нет разрешения на уведомления", "error");
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }
  if (document.getElementById("ns-sync-widget")) {
    document.getElementById("ns-sync-widget").onclick = () => syncNativeSchedule(true);
  }
  if (document.getElementById("pr-logout")) document.getElementById("pr-logout").onclick = () => logout();
  if (document.getElementById("pr-pacs-ref")) document.getElementById("pr-pacs-ref").onclick = () => loadPacs();
  if (document.getElementById("pr-pacs-more")) {
    document.getElementById("pr-pacs-more").onclick = () => {
      state.showAllPacs = !state.showAllPacs;
      render();
    };
  }
  document.getElementById("pr-grp").onclick = () => openGroupPickerSheet();
  document.querySelectorAll("#pr-theme-seg [data-theme-val]").forEach((btn) => {
    btn.onclick = () => {
      applyTheme(btn.dataset.themeVal);
      render();
    };
  });
  document.getElementById("pr-clear-cache").onclick = () => {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(LS_CACHE))
      .forEach((k) => localStorage.removeItem(k));
    toast("Кэш очищен (личные заметки сохранены)");
  };
}

function isScrolledToTop(target) {
  const panel = document.getElementById("sheet-panel");
  let el = target instanceof Element ? target : null;
  while (el && el !== panel) {
    if (el.scrollHeight > el.clientHeight + 2) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll") {
        if (el.scrollTop > 1) return false;
      }
    }
    el = el.parentElement;
  }
  return true;
}

function initSheetGestures() {
  const backdrop = document.getElementById("sheet-backdrop");
  const panel = document.getElementById("sheet-panel");
  let startY = 0;
  let startTime = 0;
  let dragging = false;
  let currentDy = 0;

  backdrop.addEventListener(
    "touchmove",
    (e) => {
      if (e.target === backdrop) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  panel.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      const onChrome = !!e.target.closest(".sheet-handle, .sheet-header");
      const atTop = isScrolledToTop(e.target);

      if (onChrome || atTop) {
        startY = e.touches[0].clientY;
        startTime = Date.now();
        dragging = onChrome;
        currentDy = 0;
      } else {
        dragging = false;
        startY = 0;
      }
    },
    { passive: true }
  );

  panel.addEventListener(
    "touchmove",
    (e) => {
      if (!startY || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const onChrome = !!e.target.closest(".sheet-handle, .sheet-header");
      const atTop = isScrolledToTop(e.target);

      if (!dragging && dy > 8 && (onChrome || atTop)) {
        dragging = true;
        startY = e.touches[0].clientY;
      }
      if (!dragging) return;

      if (dy > 0) {
        e.preventDefault();
        currentDy = dy;
        panel.style.transition = "none";
        panel.style.transform = `translateY(${dy}px)`;
        const alpha = Math.max(0.08, 0.45 * (1 - Math.min(dy / 420, 1)));
        backdrop.style.background = `rgba(0, 0, 0, ${alpha.toFixed(3)})`;
      }
    },
    { passive: false }
  );

  function finishDrag() {
    if (!dragging && currentDy <= 0) {
      startY = 0;
      return;
    }
    const dt = Date.now() - startTime;
    const dy = currentDy;
    dragging = false;
    startY = 0;
    currentDy = 0;

    if (dy > 85 || (dy > 35 && dt < 220)) {
      panel.style.transition = "transform 0.16s ease-out";
      panel.style.transform = "translateY(100%)";
      backdrop.style.background = "rgba(0, 0, 0, 0)";
      setTimeout(() => closeSheet(), 160);
    } else {
      panel.style.transition = "transform 0.18s ease-out";
      panel.style.transform = "translateY(0)";
      backdrop.style.background = "";
      setTimeout(() => {
        panel.style.transition = "";
        panel.style.transform = "";
      }, 190);
    }
  }

  panel.addEventListener("touchend", finishDrag, { passive: true });
  panel.addEventListener("touchcancel", finishDrag, { passive: true });
}

// --- Boot ---
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    state.tab = btn.dataset.tab;
    render();
  };
});
document.getElementById("sheet-cancel").onclick = () => closeSheet();
document.getElementById("sheet-backdrop").onclick = (e) => {
  if (e.target.id === "sheet-backdrop") closeSheet();
};
if (document.getElementById("lb-close")) {
  document.getElementById("lb-close").onclick = () => closeImageLightbox();
}
if (document.getElementById("lb-stage")) {
  document.getElementById("lb-stage").onclick = (e) => {
    if (e.target.id === "lb-stage") closeImageLightbox();
  };
}
if (document.getElementById("lb-save")) {
  document.getElementById("lb-save").onclick = () => {
    if (__lightboxMeta.url) {
      downloadLkAttachment(__lightboxMeta.url, __lightboxMeta.name, "save", document.getElementById("lb-save"));
    }
  };
}
initSheetGestures();

bootstrap();
