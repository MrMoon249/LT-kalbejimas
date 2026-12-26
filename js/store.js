// Visi duomenys – vienas versijuotas JSON įrašas localStorage.
const KEY = 'lt-kalbejimas';
const VERSION = 1;
const defaults = () => ({
  version: VERSION,
  texts: [], // {id,title,author,text,createdAt,notes:{stepId:string}}
  attempts: [], // {id,textId,createdAt,durationSec,transcript,evaluation,mode?:'sim',revealed?,qa?:[{question,given,spoken,answer,feedback,round?,redoOf?}]}
  settings: { apiKey: '', model: '', targetMinSec: 120, targetMaxSec: 180, prepSec: 1500 },
});

let state = load();

function load() {
  const d = defaults();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && raw.version === VERSION) {
      return {
        ...d,
        texts: Array.isArray(raw.texts) ? raw.texts : [],
        attempts: Array.isArray(raw.attempts) ? raw.attempts : [],
        settings: { ...d.settings, ...raw.settings },
      };
    }
  } catch { /* sugadinti ar nepasiekiami duomenys – pradedame iš naujo */ }
  return d;
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const texts = () => state.texts;
export const getText = (id) => state.texts.find((t) => t.id === id);

export function addText({ title, author, text }) {
  const t = { id: uid(), title, author, text, createdAt: Date.now(), notes: {} };
  state.texts.unshift(t);
  save();
  return t;
}

export function updateText(id, patch) {
  const t = getText(id);
  if (t) Object.assign(t, patch);
  return save();
}

export function setNote(textId, stepId, value) {
  const t = getText(textId);
  if (t) t.notes = { ...t.notes, [stepId]: value };
  return save();
}

export function deleteText(id) {
  state.texts = state.texts.filter((t) => t.id !== id);
  state.attempts = state.attempts.filter((a) => a.textId !== id);
  save();
}

/** Bandymai, naujausi viršuje; su textId – tik to teksto. */
export const attempts = (textId) => (textId ? state.attempts.filter((a) => a.textId === textId) : state.attempts);
export const getAttempt = (id) => state.attempts.find((a) => a.id === id);

export function addAttempt({ textId, durationSec, transcript, evaluation, mode }) {
  const a = { id: uid(), textId, createdAt: Date.now(), durationSec, transcript, evaluation, ...(mode ? { mode } : {}) };
  state.attempts.unshift(a);
  return save() ? a : null;
}

export function updateAttempt(id, patch) {
  const a = getAttempt(id);
  if (a) Object.assign(a, patch);
  return save();
}

/** Visi bandymo klausimai: išsaugoti įrašai + dar neužduoti pradiniai klausimai (pagal vietą). */
export function qaList(a) {
  const got = Array.isArray(a?.qa) ? a.qa : [];
  const base = (Array.isArray(a?.evaluation?.questions) ? a.evaluation.questions : []).filter(Boolean);
  return [...got, ...base.slice(got.length).map((question) => ({ question }))];
}

/** Pakeičia vieną atsakymą; bandymas perskaitomas rašymo metu, kad lygiagretūs darbai neperrašytų vienas kito. */
export function updateAnswer(attemptId, index, patch) {
  const a = getAttempt(attemptId);
  const list = qaList(a);
  if (!list[index]) return false;
  list[index] = { ...list[index], ...patch };
  a.qa = list;
  return save();
}

/** Prideda klausimų į galą (vertinimas lieka matomas); grąžina pirmo pridėto vietą arba -1. */
export function addQuestions(attemptId, entries) {
  const a = getAttempt(attemptId);
  if (!a) return -1;
  const list = qaList(a);
  a.qa = [...list, ...entries];
  a.revealed = true;
  save();
  return list.length;
}

export function deleteAttempt(id) {
  state.attempts = state.attempts.filter((a) => a.id !== id);
  save();
}

export const settings = () => state.settings;
export function updateSettings(patch) {
  Object.assign(state.settings, patch);
  return save();
}

export function clearAll() {
  try { localStorage.removeItem(KEY); } catch { /* nieko */ }
  state = defaults();
}
