// Visi moduliai kraunami su ta pačia versijos žyme (iš index.html), kad naršyklė nesumaišytų senų ir naujų failų.
const V = new URL(import.meta.url).search;
const [{ STEPS }, store, { Timer, Recorder, Recognizer, speechSupported }] = await Promise.all([
  import(`./plan.js${V}`), import(`./store.js${V}`), import(`./speech.js${V}`),
]);

// AI modulis kraunamas atskirai, kad programėlė (planas, laikmatis) veiktų ir be jo.
let ai = null;
try { ai = await import(`./ai.js${V}`); } catch (e) { console.warn('AI modulio įkelti nepavyko', e); }
// Serverio režimas: jei šalia yra api.php, raktas guli serveryje, o programėlė atrakinama serverio slaptažodžiu.
let server = null;
try { server = ai ? await ai.serverStatus() : null; } catch { server = null; }

const app = document.getElementById('app');

/* ---------- pagalbinės ---------- */

/** Kuria DOM elementą; tekstas visada dedamas kaip tekstiniai mazgai (jokio innerHTML). */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const fmt = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const fmtDate = (ts) => new Date(ts).toLocaleString('lt-LT', { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, one, few, many) =>
  `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;
const attemptsLabel = (n) => plural(n, 'bandymas', 'bandymai', 'bandymų');
const issuesLabel = (n) => plural(n, 'kalbos klaida', 'kalbos klaidos', 'kalbos klaidų');
const go = (hash) => { location.hash = hash; };

const header = (title, back, sub) =>
  h('header', { class: 'view-head' },
    back && h('a', { class: 'back', href: back, 'aria-label': 'Atgal' }, '‹'),
    h('div', { class: 'grow' }, h('h1', null, title), sub && h('p', { class: 'muted small' }, sub)));

const alertBox = (msg, kind = 'error') => h('p', { class: `alert ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, msg);
const spinner = (label) => h('p', { class: 'loading', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), label);

/* ---------- AI kvietimai ---------- */

let flash = ''; // vienkartinis pranešimas kitam rodiniui
let returnTo = ''; // kur grįžti įvedus API raktą

/** Grąžina {apiKey, model} arba null: be rakto nukreipia į Nustatymus, be AI modulio – kviečia showError. */
function aiOptions(showError) {
  if (!ai) {
    showError('AI modulio įkelti nepavyko. Patikrink interneto ryšį ir perkrauk puslapį.');
    return null;
  }
  const s = store.settings();
  if (server) return { apiKey: ai.serverKey(server), model: server.model || s.model || ai.DEFAULT_MODEL };
  if (!s.apiKey) {
    flash = 'Šiam veiksmui reikia API rakto. Įvesk jį čia ir grįžk atgal.';
    returnTo = location.hash;
    go('#/nustatymai');
    return null;
  }
  return { apiKey: providerKey(s), model: s.model || ai.DEFAULT_MODEL };
}

/** Raktas su tiekėjo žyme: jei nustatymuose pasirinkta nexos.ai, o raktas neprasideda „nexos-“. */
const providerKey = (s, key = s.apiKey) => (s.provider === 'nexos' && key && !/^nexos-/i.test(key) ? `nx:${key}` : key);

const aiErrorText = (e) => {
  if (e && e.code === 'login' && server) { server.authed = false; setTimeout(render); } // sesija baigėsi – rodome prisijungimą
  if (e && e.code && e.message) return e.message;
  console.error(e);
  // Programėlės vidinė klaida – rodome priežastį, kad ją būtų galima nustatyti iš ekrano nuotraukos.
  return `Įvyko nenumatyta klaida. Perkrauk puslapį ir bandyk dar kartą. (${String((e && e.message) || e).slice(0, 160)})`;
};

/* ---------- maršrutizatorius ---------- */

const routes = [
  [/^$/, viewTexts, 'tekstai'],
  [/^naujas$/, () => viewTextForm(null), 'tekstai'],
  [/^bandomoji$/, viewMock, 'tekstai'],
  [/^t\/([^/]+)$/, viewPrep, 'tekstai'],
  [/^t\/([^/]+)\/redaguoti$/, viewTextForm, 'tekstai'],
  [/^t\/([^/]+)\/kalbeti$/, viewSpeak, 'tekstai'],
  [/^a\/([^/]+)$/, viewEvaluation, 'istorija'],
  [/^a\/([^/]+)\/klausimai$/, viewQuestions, 'istorija'],
  [/^istorija(?:\/([^/]+))?$/, viewHistory, 'istorija'],
  [/^nustatymai$/, viewSettings, 'nustatymai'],
];

let cleanup = null; // dabartinio rodinio išėjimo veiksmas
let lastPath = null;

/* ---------- užraktas (tik širma nuo smalsių akių, ne šifravimas) ---------- */

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hashPassword(pw, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256));
}
const UNLOCK_KEY = 'kalbejimas-atrakinta';
const sessionGet = () => { try { return sessionStorage.getItem(UNLOCK_KEY); } catch { return null; } };
const sessionSet = (v) => { try { v ? sessionStorage.setItem(UNLOCK_KEY, v) : sessionStorage.removeItem(UNLOCK_KEY); } catch { /* privatus langas */ } };
let unlockedHash = sessionGet(); // atrakinta, kol atidarytas šis skirtukas
const isLocked = () => {
  if (server) return !server.authed;
  const l = store.settings().lock;
  return !!(l && l.hash) && unlockedHash !== l.hash;
};

function viewServerLogin() {
  if (server.error) return [header('Serveris nesukonfigūruotas', null, 'Kalbėjimo įskaitos treniruoklis'), alertBox(server.error)];
  const pw = h('input', { id: 'l-pw', type: 'password', autocomplete: 'current-password' });
  const status = h('div', { 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, 'Prisijungti');
  return [
    header('Prisijungimas', null, 'Kalbėjimo įskaitos treniruoklis'),
    h('form', {
      class: 'card stack',
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          Object.assign(server, await ai.serverLogin(pw.value));
          render();
        } catch (err) {
          status.replaceChildren(alertBox(err && err.message ? err.message : 'Prisijungti nepavyko.'));
          pw.value = ''; pw.focus();
        } finally {
          btn.disabled = false;
        }
      },
    },
      h('label', { for: 'l-pw' }, 'Slaptažodis'), pw, status, btn),
  ];
}

function viewLock() {
  if (server) return viewServerLogin();
  const pw = h('input', { id: 'l-pw', type: 'password', autocomplete: 'current-password' });
  const status = h('div', { 'aria-live': 'polite' });
  return [
    header('Užrakinta', null, 'Kalbėjimo įskaitos treniruoklis'),
    h('form', {
      class: 'card stack',
      onsubmit: async (e) => {
        e.preventDefault();
        const l = store.settings().lock;
        let got = '';
        try { got = await hashPassword(pw.value, l.salt); } catch { /* nesaugus kontekstas */ }
        if (got === l.hash) { unlockedHash = got; sessionSet(got); render(); }
        else { status.replaceChildren(alertBox('Neteisingas slaptažodis.')); pw.value = ''; pw.focus(); }
      },
    },
      h('label', { for: 'l-pw' }, 'Slaptažodis'), pw, status,
      h('button', { class: 'btn primary block', type: 'submit' }, 'Atrakinti')),
    h('button', {
      class: 'btn danger block', type: 'button',
      onclick: () => {
        if (!confirm('Pamiršai slaptažodį? Vienintelis kelias – ištrinti VISUS tekstus, bandymus ir nustatymus (taip pat API raktą). Tęsti?')) return;
        store.clearAll(); sess = null; unlockedHash = null; sessionSet(null); go('#/'); render();
      },
    }, 'Pamiršau slaptažodį – ištrinti viską'),
  ];
}

function render() {
  const path = location.hash.replace(/^#\/?/, '').replace(/\/$/, '');
  cleanup?.();
  cleanup = null;
  const tabsEl = document.getElementById('tabs');
  if (isLocked()) {
    if (tabsEl) tabsEl.hidden = true;
    app.replaceChildren(...viewLock().flat(Infinity).filter(Boolean));
    return;
  }
  if (tabsEl) tabsEl.hidden = false;
  let view = notFound, tab = '', args = [];
  for (const [re, fn, t] of routes) {
    const m = path.match(re);
    if (m) { view = fn; tab = t; args = m.slice(1).map((a) => a && decodeURIComponent(a)); break; }
  }
  const nodes = [view(...args)].flat(Infinity).filter(Boolean);
  if (flash && view !== viewSettings) { nodes.splice(1, 0, alertBox(flash)); flash = ''; }
  app.replaceChildren(...nodes);
  document.querySelectorAll('#tabs a').forEach((a) =>
    a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (path !== lastPath) { window.scrollTo(0, 0); lastPath = path; }
  if (scrollToId) { document.getElementById(scrollToId)?.scrollIntoView(); scrollToId = ''; }
}

function notFound() {
  return [header('Nerasta', '#/'), h('p', { class: 'muted' }, 'Tokio puslapio ar įrašo nėra.'),
    h('a', { class: 'btn', href: '#/' }, 'Į tekstų sąrašą')];
}

/* ---------- 1. Tekstai ---------- */

const TOPICS = ['Žmogus ir meilė', 'Draugystė', 'Šeima ir kartų santykiai', 'Technologijos ir jaunimas', 'Gamta ir atsakomybė', 'Laisvė ir pasirinkimas', 'Mokykla ir mokymasis', 'Tapatybė ir savivertė',
  'Savanorystė', 'Sportas ir sveikata', 'Vartotojiškumas', 'Knygos ir skaitymas', 'Emigracija ir namai', 'Tradicijos ir šiuolaikybė', 'Žiniasklaida ir tiesa', 'Baimė ir drąsa', 'Pinigai ir laimė', 'Muzika ir menas'];
const AI_AUTHOR = ' (išgalvotas autorius, AI tekstas)';
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function viewTexts() {
  const list = store.texts();
  const sim = simActive();
  return [
    header('Tekstai', null, 'Kalbėjimo įskaitos treniruoklis'),
    h('a', { class: 'btn primary block', href: '#/naujas' }, '+ Naujas tekstas'),
    h('a', { class: 'btn block', href: sim ? `#/t/${sim.id}${sim.startAt ? '' : '/kalbeti'}` : '#/bandomoji' }, sim ? 'Tęsti bandomąją įskaitą' : 'Bandomoji įskaita'),
    list.length === 0
      ? h('div', { class: 'empty' },
        h('p', null, 'Dar nėra nė vieno teksto.'),
        h('p', { class: 'muted' }, 'Nufotografuok mokytojos duotą tekstą arba įklijuok jį – ir pradėk ruoštis.'))
      : h('ul', { class: 'list' }, list.map((t) => {
        const n = store.attempts(t.id).length;
        return h('li', { class: 'card row' },
          h('a', { class: 'grow item-link', href: `#/t/${t.id}` },
            h('strong', null, t.title || 'Be pavadinimo'),
            h('span', { class: 'muted small' }, [t.author, attemptsLabel(n)].filter(Boolean).join(' · '))),
          h('button', {
            class: 'icon-btn danger', type: 'button', 'aria-label': `Ištrinti tekstą „${t.title}“`,
            onclick: () => {
              if (confirm(`Ištrinti tekstą „${t.title}“ ir visus jo bandymus?`)) { store.deleteText(t.id); render(); }
            },
          }, '✕'));
      })),
  ];
}

/** Bandomoji įskaita: nematytas tekstas; laikas pradedamas tik mokiniui paspaudus. */
function viewMock() {
  const box = h('section', { class: 'card stack' });
  let ctrl = null, gone = false;
  cleanup = () => { gone = true; ctrl?.abort(); }; // išėjus tekstas nebereikalingas
  const intro = (error) => box.replaceChildren(...[
    h('p', null, `Kaip tikroje įskaitoje: nematytas tekstas, ${fmt(store.settings().prepSec)} pasiruošti, viena kalba ir mokytojos klausimai. Plano kortelių nebus. Iš viso užtruks apie 35–40 min.`),
    error && alertBox(error),
    h('button', { class: 'btn primary big block', type: 'button', onclick: make }, error ? 'Bandyti dar kartą' : 'Paruošti tekstą')].filter(Boolean));
  async function make() {
    const opts = aiOptions(intro);
    if (!opts) return;
    ctrl = new AbortController();
    const mine = ctrl;
    box.replaceChildren(spinner('Ruošiu įskaitos tekstą… Tai gali užtrukti iki minutės.'),
      h('button', { class: 'btn block', type: 'button', onclick: () => { ctrl = null; mine.abort(); intro(); } }, 'Atšaukti'));
    try {
      const res = await ai.generateText({ topic: pick(TOPICS), genre: pick(ai.GENRES), avoid: store.texts().map((t) => t.title) }, { ...opts, signal: mine.signal });
      if (gone || ctrl !== mine) return;
      box.replaceChildren(h('h2', null, 'Tekstas paruoštas'),
        h('p', null, 'Laikas prasidės, kai paspausi mygtuką.'),
        h('button', {
          class: 'btn primary big block', type: 'button',
          onclick: () => {
            const t = store.addText({ title: res.title, author: `${res.author}${AI_AUTHOR}`.trim(), text: res.text });
            setPrep({ id: t.id, startAt: Date.now(), sim: true });
            location.replace(`#/t/${t.id}`);
          },
        }, 'Pradėti pasiruošimą'));
    } catch (e) {
      if (!gone && ctrl === mine) intro(aiErrorText(e));
    }
  }
  intro();
  return [header('Bandomoji įskaita', '#/'), box];
}

/** Sumažina nuotrauką iki maxSide ilgosios kraštinės ir grąžina JPEG base64. */
async function fileToImage(file, maxSide = 1600, quality = 0.85) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * k);
    canvas.height = Math.round(img.naturalHeight * k);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return { mediaType: 'image/jpeg', base64: canvas.toDataURL('image/jpeg', quality).split(',')[1] };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function viewTextForm(id) {
  const existing = id ? store.getText(id) : null;
  if (id && !existing) return notFound();

  const title = h('input', { id: 'f-title', type: 'text', value: existing?.title || '', autocomplete: 'off' });
  const author = h('input', { id: 'f-author', type: 'text', value: existing?.author || '', autocomplete: 'off' });
  const text = h('textarea', { id: 'f-text', rows: 12, value: existing?.text || '', placeholder: 'Įklijuok arba įrašyk tekstą čia…' });
  const status = h('div', { 'aria-live': 'polite' });
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'visually-hidden', id: 'f-photos' });
  const photoBtn = h('label', { class: 'btn block', for: 'f-photos' }, 'Fotografuoti arba pasirinkti nuotraukas');

  file.addEventListener('change', async () => {
    const files = [...file.files];
    file.value = '';
    if (!files.length) return;
    const opts = aiOptions((m) => status.replaceChildren(alertBox(m)));
    if (!opts) return;
    photoBtn.classList.add('disabled');
    status.replaceChildren(spinner(`Skaitau tekstą iš ${files.length === 1 ? 'nuotraukos' : 'nuotraukų'}… Tai gali užtrukti iki minutės.`));
    try {
      let images;
      try { images = await Promise.all(files.map((f) => fileToImage(f))); }
      catch { throw { code: 'image', message: 'Nepavyko atidaryti nuotraukos. Pabandyk kitą failą (JPEG arba PNG).' }; }
      const res = await ai.extractText(images, opts);
      title.value = res?.title || title.value;
      author.value = res?.author || author.value;
      text.value = res?.text || text.value;
      status.replaceChildren(alertBox('Tekstas nuskaitytas. Peržiūrėk ir pataisyk, jei kas nors nuskaityta klaidingai.', 'ok'));
    } catch (e) {
      status.replaceChildren(alertBox(aiErrorText(e)));
    } finally {
      photoBtn.classList.remove('disabled');
    }
  });

  const topic = h('input', { id: 'g-topic', type: 'text', autocomplete: 'off', placeholder: 'pvz., Žmogus ir meilė' });
  topic.setAttribute('list', 'g-topics'); // „list“ savybė tik skaitoma
  const genre = h('select', { id: 'g-genre' }, (ai?.GENRES || ['straipsnis']).map((g) => h('option', { value: g }, g)));
  const genBtn = h('button', {
    class: 'btn block', type: 'button',
    onclick: async () => {
      const opts = aiOptions((m) => status.replaceChildren(alertBox(m)));
      if (!opts) return;
      if (text.value.trim() && !confirm('Laukuose jau yra tekstas. Pakeisti jį sugeneruotu?')) return;
      genBtn.disabled = true;
      status.replaceChildren(spinner('Rašau treniruočių tekstą… Tai gali užtrukti iki minutės.'));
      try {
        const res = await ai.generateText({ topic: topic.value, genre: genre.value }, opts);
        title.value = res.title;
        author.value = `${res.author}${AI_AUTHOR}`.trim();
        text.value = res.text;
        status.replaceChildren(alertBox('Tekstas sugeneruotas. Autorius išgalvotas – tai tik treniruotei.', 'ok'));
      } catch (e) {
        status.replaceChildren(alertBox(aiErrorText(e)));
      } finally {
        genBtn.disabled = false;
      }
    },
  }, 'Sugeneruoti tekstą');
  const genCard = !existing && h('section', { class: 'card stack' },
    h('p', { class: 'muted small' }, 'Neturi teksto? AI parašys panašų į įskaitos tekstus pagal pasirinktą temą ir žanrą.'),
    h('label', { for: 'g-topic' }, 'Tema'), topic,
    h('datalist', { id: 'g-topics' }, TOPICS.map((t) => h('option', { value: t }))),
    h('label', { for: 'g-genre' }, 'Žanras'), genre,
    genBtn);

  const form = h('form', {
    class: 'stack',
    onsubmit: (e) => {
      e.preventDefault();
      const data = { title: title.value.trim() || 'Be pavadinimo', author: author.value.trim(), text: text.value.trim() };
      if (!data.text) { status.replaceChildren(alertBox('Įrašyk arba nuskaityk tekstą.')); text.focus(); return; }
      if (existing) {
        if (data.text !== existing.text) data.marks = []; // pasikeitus tekstui, žymėjimų vietos nebetinka
        store.updateText(existing.id, data); go(`#/t/${existing.id}`);
      }
      else go(`#/t/${store.addText(data).id}`);
    },
  },
    h('label', { for: 'f-title' }, 'Pavadinimas'), title,
    h('label', { for: 'f-author' }, 'Autorius'), author,
    h('label', { for: 'f-text' }, 'Tekstas'), text,
    h('button', { class: 'btn primary block', type: 'submit' }, 'Išsaugoti'));

  return [
    header(existing ? 'Redaguoti tekstą' : 'Naujas tekstas', existing ? `#/t/${existing.id}` : '#/'),
    h('section', { class: 'card stack' },
      h('p', { class: 'muted small' }, 'Nufotografuok teksto puslapius – AI perrašys juos į laukus žemiau. Arba tiesiog įklijuok tekstą ranka.'),
      file, photoBtn),
    genCard,
    status,
    form,
  ];
}

/* ---------- 2. Pasiruošimas ---------- */

let prepMode = { id: null, plan: false }; // kuriam tekstui rodomos plano kortelės (kitaip – skaitymo režimas)

/** Žymėjimai [nuo, iki): surikiuoti, sulieti persidengiantys, apkarpyti iki teksto ilgio. */
function normMarks(marks, len) {
  const list = (Array.isArray(marks) ? marks : [])
    .map((m) => [Math.max(0, Math.min(len, m[0] | 0)), Math.max(0, Math.min(len, m[1] | 0))])
    .filter(([f, t]) => t > f)
    .sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const m of list) {
    const last = out[out.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else out.push(m);
  }
  return out;
}

/* Pasiruošimo laikmatis: vienas atgalinis skaičiavimas skaitymui ir planui (kaip per įskaitą). */
const PREP_KEY = 'kalbejimas-pasiruosimas';
const prepLoad = () => { try { return JSON.parse(sessionStorage.getItem(PREP_KEY)) || null; } catch { return null; } };
const prepSave = (v) => { try { v ? sessionStorage.setItem(PREP_KEY, JSON.stringify(v)) : sessionStorage.removeItem(PREP_KEY); } catch { /* privatus langas */ } };
let prepMem = prepLoad(); // {id, startAt, sim?}; bandomojoje įskaitoje pradėjus kalbėti lieka {id, sim}
const setPrep = (v) => { prepMem = v; prepSave(v); };
/** Pradėjus kalbėti (ar įkėlus įrašą) šio teksto pasiruošimo laikas baigtas. */
const clearPrep = (id) => { if (prepMem?.id === id) setPrep(prepMem.sim ? { id, sim: true } : null); };
/** Vykstanti bandomoji įskaita arba null. */
const simActive = () => (prepMem?.sim && store.getText(prepMem.id) ? prepMem : null);
const simQuit = () => h('button', {
  class: 'btn block danger-text', type: 'button',
  onclick: () => { if (confirm('Nutraukti bandomąją įskaitą? Tekstas liks sąraše.')) { setPrep(null); render(); } },
}, 'Nutraukti bandomąją įskaitą');

/** Grąžina { el, stop }: mygtuką „Pradėti pasiruošimą“ arba prisegtą juostą su likusiu laiku. */
function prepBar(id) {
  const total = Math.max(10, Number(store.settings().prepSec) || 1500);
  if (!prepMem || prepMem.id !== id) {
    return {
      stop: () => {},
      el: h('button', {
        class: 'btn block', type: 'button',
        onclick: () => {
          if (simActive() && !confirm('Dabar vyksta bandomoji įskaita. Nutraukti ją?')) return;
          setPrep({ id, startAt: Date.now() }); render();
        },
      }, `Pradėti pasiruošimą (${fmt(total)})`),
    };
  }
  const { startAt, sim } = prepMem;
  const warnAt = Math.min(300, total * 0.2);
  const timeEl = h('strong', { class: 'prepbar-time', role: 'timer' });
  const label = h('span', { class: 'small' }, 'Pasiruošimas');
  const el = h('div', { class: 'prepbar' },
    h('div', { class: 'grow' }, label, timeEl),
    h('a', { class: 'btn small-btn primary', href: `#/t/${id}/kalbeti` }, 'Kalbėti'),
    !sim && h('button', {
      class: 'btn small-btn', type: 'button', 'aria-label': 'Pradėti pasiruošimo laiką iš naujo',
      onclick: () => { if (confirm('Pradėti pasiruošimo laiką iš naujo?')) { setPrep(null); render(); } },
    }, 'Iš naujo'));
  const awake = keepAwake();
  let wasDone = (Date.now() - startAt) / 1000 >= total;
  const tick = () => {
    const rem = total - (Date.now() - startAt) / 1000;
    const state = rem <= 0 ? 'done' : rem <= warnAt ? 'warn' : 'ok';
    el.dataset.state = state;
    timeEl.textContent = rem <= 0 ? 'Laikas baigėsi' : fmt(Math.ceil(rem));
    label.textContent = rem <= 0 ? 'Pasiruošimas baigtas – metas kalbėti' : 'Liko pasiruošti';
    if (state === 'done' && !wasDone) { wasDone = true; try { navigator.vibrate?.([300, 150, 300]); } catch { /* nepalaikoma */ } }
    if (state === 'done' && sim) location.replace(`#/t/${id}/kalbeti`); // laikas baigėsi – kaip per įskaitą, einame kalbėti
  };
  tick();
  const iv = setInterval(tick, 500);
  return { el, stop: () => { clearInterval(iv); awake(); } };
}

/** „Šįkart svarbiausia“ iš naujausio atskleisto bandymo: to paties teksto – jo patarimas, kito – iki dviejų silpnų vietų. */
function goalCard(textId) {
  const prev = store.attempts().find((a) => isRevealed(a) && (a.evaluation?.steps || []).some((st) => st.status && st.status !== 'truksta'));
  if (!prev) return null;
  const ev = prev.evaluation;
  const steps = orderedSteps(ev);
  const weak = [...steps.filter((st) => st.status === 'truksta'), ...steps.filter((st) => st.status === 'silpna')].map((st) => stepTitle(st.id));
  if (!ev.quoted) weak.unshift('Citata iš teksto');
  if (!weak.length) return null;
  const same = prev.textId === textId && ev.topFix;
  return h('section', { class: 'card topfix' }, h('h2', null, 'Šįkart svarbiausia'),
    h('p', null, same ? asText(ev.topFix) : `Praeitą kartą trūko: ${weak.slice(0, 2).join('; ')}.`));
}

function viewPrep(id) {
  const text = store.getText(id);
  if (!text) return notFound();
  const sim = simActive()?.id === id;
  if (sim && !prepMem.startAt) { // po „Pradėti“ prie teksto nebegrįžtama
    return [header(text.title, '#/'), h('p', null, 'Pasiruošimo laikas baigtas.'),
      h('a', { class: 'btn primary block', href: `#/t/${id}/kalbeti` }, 'Kalbėti'), simQuit()];
  }
  const n = store.attempts(id).length;
  const saved = h('span', { class: 'muted small', 'aria-live': 'polite' });
  let timer;
  const saveNote = (stepId, value) => {
    clearTimeout(timer);
    timer = setTimeout(() => { saved.textContent = store.setNote(id, stepId, value) ? 'Užrašai išsaugoti' : 'Nepavyko išsaugoti'; }, 300);
  };

  const bar = prepBar(id);
  const stops = [bar.stop];
  cleanup = () => stops.forEach((f) => f());

  // Skaitymo režimas: tik tekstas ir markeris. Plano kortelės – tik paspaudus mygtuką.
  const showPlan = !sim && prepMode.id === id && prepMode.plan;
  const marks = normMarks(text.marks, text.text.length);
  const setMarks = (m) => { store.updateText(id, { marks: normMarks(m, text.text.length) }); render(); };

  if (!showPlan) {
    // Tekstas suskaidomas į paprastus ir pažymėtus gabalus; textContent lieka lygiai toks pat kaip text.text.
    const reader = h('div', { class: 'reader' });
    let pos = 0;
    for (const [from, to] of marks) {
      if (from > pos) reader.append(text.text.slice(pos, from));
      reader.append(h('mark', {
        title: 'Bakstelk, kad nuimtum žymėjimą',
        onclick: () => setMarks(marks.filter((m) => m[0] !== from)),
      }, text.text.slice(from, to)));
      pos = to;
    }
    if (pos < text.text.length) reader.append(text.text.slice(pos));

    // Pažymėtą (pažymėjimo rankenėlėmis) vietą įsimename, nes bakstelėjus mygtuką naršyklė žymėjimą gali nuimti.
    let pending = null;
    const markBtn = h('button', { class: 'btn primary grow', type: 'button', disabled: true }, 'Pažymėti markeriu');
    const onSel = () => {
      const sel = document.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return; // paskutinį pažymėjimą paliekame mygtukui
      const r = sel.getRangeAt(0);
      if (!reader.contains(r.startContainer) || !reader.contains(r.endContainer)) return;
      const pre = document.createRange();
      pre.selectNodeContents(reader);
      pre.setEnd(r.startContainer, r.startOffset);
      const from = pre.toString().length;
      const to = from + r.toString().length;
      if (to > from) { pending = [from, to]; markBtn.disabled = false; }
    };
    document.addEventListener('selectionchange', onSel);
    stops.push(() => document.removeEventListener('selectionchange', onSel));
    markBtn.addEventListener('click', () => {
      if (!pending) return;
      document.getSelection()?.removeAllRanges();
      setMarks([...marks, pending]);
    });

    return [
      header(text.title, '#/', text.author),
      bar.el,
      h('p', { class: 'muted small' }, 'Skaityk ir žymėkis svarbiausias vietas: pažymėk tekstą pirštu ir spausk „Pažymėti markeriu“. Bakstelėjus pažymėtą vietą, žymėjimas nuimamas.'),
      h('section', { class: 'card' }, reader),
      h('div', { class: 'row between' },
        !sim && h('a', { class: 'small', href: `#/t/${id}/redaguoti` }, 'Redaguoti tekstą'),
        marks.length > 0 && h('button', {
          class: 'btn small-btn danger-text', type: 'button',
          onclick: () => { if (confirm('Nuimti visus žymėjimus?')) setMarks([]); },
        }, 'Nuimti visus žymėjimus')),
      h('div', { class: 'actionbar' },
        markBtn,
        !sim && h('button', { class: 'btn', type: 'button', onclick: () => { prepMode = { id, plan: true }; render(); window.scrollTo(0, 0); } }, 'Planas'),
        !(prepMem && prepMem.id === id) && h('a', { class: 'btn', href: `#/t/${id}/kalbeti` }, 'Kalbėti')), // einant laikmačiui „Kalbėti“ yra juostoje
      sim && simQuit(),
    ];
  }

  const picked = marks.map(([from, to]) => text.text.slice(from, to).trim()).filter(Boolean);
  return [
    header(text.title, '#/', text.author),
    bar.el,
    h('button', { class: 'btn block', type: 'button', onclick: () => { prepMode = { id, plan: false }; render(); window.scrollTo(0, 0); } }, '‹ Grįžti į tekstą'),
    goalCard(id),
    picked.length > 0 && h('details', { class: 'card source', open: true },
      h('summary', null, `Tavo pažymėtos vietos (${picked.length})`),
      h('ul', { class: 'picked' }, picked.map((t) => h('li', null, h('mark', null, t))))),
    h('div', { class: 'row between' }, h('h2', null, 'Kalbos planas'), saved),
    STEPS.map((step, i) => {
      const ta = h('textarea', {
        id: `note-${step.id}`, rows: 3, value: text.notes?.[step.id] || '', placeholder: 'Tavo užrašai šiam punktui…',
        oninput: () => saveNote(step.id, ta.value),
      });
      return h('section', { class: 'card stack step' },
        h('h3', null, h('span', { class: 'num' }, String(i + 1)), step.title),
        h('p', { class: 'muted' }, step.hint),
        h('div', { class: 'chips' }, step.starters.map((s) => h('button', {
          class: 'chip', type: 'button',
          onclick: () => {
            ta.value = ta.value.trim() ? `${ta.value.replace(/\s+$/, '')}\n${s}` : s;
            store.setNote(id, step.id, ta.value);
            saved.textContent = 'Užrašai išsaugoti';
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          },
        }, s))),
        h('label', { class: 'visually-hidden', for: `note-${step.id}` }, `Užrašai: ${step.title}`),
        ta);
    }),
    h('div', { class: 'actionbar' },
      h('a', { class: 'btn primary grow', href: `#/t/${id}/kalbeti` }, 'Kalbėti'),
      n > 0 && h('a', { class: 'btn', href: `#/istorija/${id}` }, `Istorija (${n})`)),
  ];
}

/* ---------- 3. Kalbėjimas ---------- */

let sess = null; // {textId, phase:'idle'|'starting'|'running'|'done', durationSec, transcript, audioUrl, showPlan, notices, error}
let live = null; // {timer, recorder, recognizer, awake, onTick, onText}
let micStarting = null; // Recorder, kol laukiama mikrofono

function newSession(textId) {
  if (sess?.audioUrl) URL.revokeObjectURL(sess.audioUrl);
  sess = { textId, phase: 'idle', durationSec: 0, transcript: '', audioUrl: null, showPlan: sess?.textId === textId && sess.showPlan, notices: [], error: '' };
}

const SPEECH_ERRORS = {
  'not-allowed': 'Kalbos atpažinimui neleista naudoti mikrofono. Stenogramą galėsi įrašyti ranka.',
  'service-not-allowed': 'Kalbos atpažinimas šioje naršyklėje išjungtas. Stenogramą galėsi įrašyti ranka.',
  'audio-capture': 'Kalbos atpažinimas negauna garso iš mikrofono. Stenogramą galėsi įrašyti ranka.',
  network: 'Kalbos atpažinimui reikia interneto ryšio – dabar jis nepasiekiamas. Stenogramą galėsi įrašyti ranka.',
  'language-not-supported': 'Ši naršyklė neatpažįsta lietuvių kalbos. Stenogramą galėsi įrašyti ranka (arba naudok „Chrome“).',
  unavailable: 'Kalbos atpažinimas nutrūko. Stenogramą galėsi papildyti ranka.',
};

function notice(msg) {
  if (!sess.notices.includes(msg)) sess.notices.push(msg);
}

async function startSpeaking() {
  const mine = sess;
  mine.phase = 'starting';
  mine.notices = [];
  mine.error = '';
  render();
  clearPrep(mine.textId);
  const l = { recorder: new Recorder() };
  micStarting = l.recorder;
  let micBlocked = false;
  try {
    await l.recorder.start();
  } catch (e) {
    if (l.recorder.cancelled) return; // išeita, kol jungėsi mikrofonas
    micBlocked = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
    notice(micBlocked
      ? 'Mikrofonas neleistas, todėl nebus nei įrašo, nei stenogramos. Leisk mikrofoną naršyklės nustatymuose arba po kalbėjimo įrašyk stenogramą ranka. Laikmatis veikia.'
      : 'Mikrofono naudoti nepavyko, todėl įrašo nebus. Laikmatis veikia, o stenogramą galėsi įrašyti ranka.');
  }
  if (l.recorder.cancelled || sess !== mine || mine.phase !== 'starting') { l.recorder.stop(); return; } // per tą laiką išeita iš rodinio
  if (!speechSupported) {
    notice('Ši naršyklė nepalaiko kalbos atpažinimo (rekomenduojama „Chrome“). Po kalbėjimo stenogramą įrašyk ranka.');
  } else if (!micBlocked) {
    l.recognizer = new Recognizer({
      onText: (t) => { mine.transcript = t.final; l.onText?.(t); },
      onError: (code) => { notice(SPEECH_ERRORS[code] || SPEECH_ERRORS.unavailable); l.onNotice?.(); },
    });
    l.recognizer.start();
  }
  l.timer = new Timer((s) => { mine.durationSec = s; l.onTick?.(s); });
  l.timer.start();
  l.awake = keepAwake();
  live = l;
  mine.phase = 'running';
  render();
}

async function stopSpeaking() {
  const l = live, mine = sess;
  if (!l || mine.phase !== 'running') return;
  live = null;
  mine.durationSec = l.timer.stop();
  if (l.recognizer) mine.transcript = l.recognizer.stop();
  l.awake();
  mine.phase = 'done';
  const blob = await l.recorder.stop().catch(() => null);
  if (blob && sess === mine) { mine.audioBlob = blob; mine.audioUrl = URL.createObjectURL(blob); }
}

const audioDuration = (url) => new Promise((resolve) => {
  const a = new Audio();
  a.preload = 'metadata';
  a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : 0);
  a.onerror = () => resolve(0);
  a.src = url;
});

/** Ar įrašą galima paversti tekstu per AI (tik su nexos.ai). */
const canTranscribe = () => Boolean(ai) && (server
  ? server.authed && server.provider === 'nexos'
  : ai.isNexos(providerKey(store.settings())));

const HINT_MAX = 500;
const PLAN_PHRASES = 'Autorius teigia, kad. Tekste keliama problema. Pasak autoriaus. Autoriaus tikslas buvo atskleisti. Sutinku su autoriumi, nes. Galima daryti išvadą, kad. Ši tema aktuali.';

/**
 * „Žodynas“ kalbos atpažinimui: Whisper linksta prie užuominoje esančių žodžių ir jų rašybos.
 * Whisper atsižvelgia tik į užuominos pabaigą, todėl svarbiausia (vardai, autorius, klausimas) dedama į galą,
 * o netelpantis tekstas nukerpamas nuo pradžios (pirmiausia – frazės ir rečiausi žodžiai).
 */
function vocabHint(t, extra = '') {
  if (!t) return extra;
  const words = (`${t.text || ''} ${extra}`).match(/[\p{L}][\p{L}-]*/gu) || [];
  const names = new Set(), freq = new Map();
  words.forEach((w, i) => {
    const prev = i ? words[i - 1] : '';
    if (/^\p{Lu}\p{Ll}{2,}/u.test(w) && freq.has(w.toLowerCase()) === false && i > 0 && /^\p{Lu}/u.test(prev)) names.add(prev).add(w); // vardas + pavardė
    if (w.length >= 6) { const k = w.toLowerCase(); freq.set(k, (freq.get(k) || 0) + 1); }
  });
  const key = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 45).map(([w]) => w).reverse();
  const author = (t.author || '').replace(/\s*\(išgalvotas autorius, AI tekstas\)/, '');
  const full = [PLAN_PHRASES, key.length ? `Žodžiai: ${key.join(', ')}.` : '', names.size ? `Vardai: ${[...names].slice(0, 12).join(', ')}.` : '',
    `Mokinys žodžiu pristato tekstą „${t.title}“${author ? `, autorius ${author}` : ''}.`, extra].filter(Boolean).join(' ');
  return full.length <= HINT_MAX ? full : full.slice(-HINT_MAX).replace(/^\S*\s+/, '');
}

/** Garso įrašą paverčia tekstu; textId – žodyno užuominai; extra – papildomi žodžiai (pvz., klausimas). */
async function transcribeBlob(blob, textId, apiKey, extra = '', timeoutMs = 0) {
  const t = store.getText(textId);
  const res = await ai.transcribe(blob, {
    apiKey, sttModel: store.settings().sttModel || store.settings().sttModelUsed,
    hint: vocabHint(t, extra), timeoutMs,
  });
  if (res.model && res.model !== store.settings().sttModelUsed) store.updateSettings({ sttModelUsed: res.model });
  return res.text;
}

/** Siunčia sesijos įrašą transkripcijai; rezultatą įrašo į stenogramą. auto – paleista pačios programėlės po „Baigti“. */
async function transcribeSession(auto = false) {
  const mine = sess;
  if (!mine?.audioBlob || mine.transcribing) return;
  const opts = aiOptions((m) => { mine.error = m; });
  if (!opts) { render(); return; }
  mine.transcribing = true; mine.error = '';
  render();
  try {
    mine.transcript = await transcribeBlob(mine.audioBlob, mine.textId, opts.apiKey);
    mine.sttDone = true;
  } catch (e) {
    const msg = aiErrorText(e);
    // Automatinis bandymas: gyva stenograma lieka, tik paaiškiname, kodėl tikslesnės nėra.
    if (auto) notice(`Tikslesnio teksto iš įrašo gauti nepavyko, palikta gyva stenograma. ${msg}`);
    else mine.error = msg;
  } finally {
    mine.transcribing = false;
    if (sess === mine) render();
  }
}

/** Įkeltas diktofono failas: rodome grotuvą, trukmę imame iš failo, stenogramą – iš transkripcijos. */
async function useAudioFile(file) {
  const mine = sess;
  clearPrep(mine.textId);
  if (file.size > 25 * 1024 * 1024) { mine.error = 'Failas per didelis (daugiausia 25 MB).'; render(); return; }
  if (mine.audioUrl) URL.revokeObjectURL(mine.audioUrl);
  mine.audioBlob = file;
  mine.audioUrl = URL.createObjectURL(file);
  mine.durationSec = await audioDuration(mine.audioUrl);
  if (sess !== mine) return;
  mine.phase = 'done';
  mine.notices = mine.durationSec ? [] : ['Šio failo trukmės nustatyti nepavyko – laikas vertinime bus netikslus.'];
  render();
  transcribeSession();
}

function viewSpeak(id) {
  const text = store.getText(id);
  if (!text) return notFound();
  if (!sess || sess.textId !== id) newSession(id);
  const s = sess;
  const sim = simActive()?.id === id;
  const { targetMinSec: min, targetMaxSec: max } = store.settings();
  const scale = max * 1.25;
  const pct = (v) => `${Math.min(100, (v / scale) * 100)}%`;

  const timeEl = h('div', { class: 'timer-time', role: 'timer' }, fmt(0));
  const fill = h('div', { class: 'bar-fill' });
  const stateEl = h('p', { class: 'timer-state' });
  const timerCard = h('section', { class: 'card timer' },
    timeEl,
    h('div', { class: 'bar', 'aria-hidden': 'true' },
      h('div', { class: 'bar-zone', style: `left:${pct(min)};width:${((max - min) / scale) * 100}%` }), fill),
    h('div', { class: 'bar-labels muted small', 'aria-hidden': 'true' },
      h('span', { style: `left:${pct(min)}` }, fmt(min)), h('span', { style: `left:${pct(max)}` }, fmt(max))),
    stateEl);
  const paint = (sec) => {
    const zone = sec < min ? 'under' : sec <= max ? 'in' : 'over';
    timeEl.textContent = fmt(Math.floor(sec));
    fill.style.width = pct(sec);
    timerCard.dataset.zone = zone;
    stateEl.textContent = s.phase === 'idle' || s.phase === 'starting'
      ? `Tikslas: ${fmt(min)}–${fmt(max)}`
      : { under: `Dar per trumpai – tikslas ${fmt(min)}–${fmt(max)}`, in: 'Tinkama trukmė', over: `Per ilgai – tikslas iki ${fmt(max)}` }[zone];
  };
  paint(s.durationSec);

  const notices = h('div', null, s.notices.map((m) => alertBox(m, 'warn')));
  const planList = h('ol', { class: 'cheat', hidden: !s.showPlan }, STEPS.map((st) => h('li', null, st.title)));
  const planToggle = h('button', {
    class: 'btn small-btn', type: 'button', 'aria-expanded': String(s.showPlan),
    onclick: () => {
      s.showPlan = !s.showPlan;
      planList.hidden = !s.showPlan;
      planToggle.setAttribute('aria-expanded', String(s.showPlan));
      planToggle.textContent = s.showPlan ? 'Slėpti plano punktus' : 'Rodyti plano punktus';
    },
  }, s.showPlan ? 'Slėpti plano punktus' : 'Rodyti plano punktus');
  const plan = !sim && h('section', { class: 'stack' }, planToggle, planList);

  const out = [header(sim ? 'Bandomoji įskaita' : 'Kalbėjimas', sim ? '#/' : `#/t/${id}`, text.title), timerCard];

  if (s.phase === 'idle' || s.phase === 'starting') {
    out.push(
      !sim && goalCard(id),
      h('button', { class: 'btn primary big block', type: 'button', disabled: s.phase === 'starting', onclick: startSpeaking },
        s.phase === 'starting' ? 'Jungiamas mikrofonas…' : 'Pradėti'),
      h('p', { class: 'muted small center' }, 'Paspaudus „Pradėti“, naršyklė paprašys leidimo naudoti mikrofoną. Kalbėk taip, lyg atsakinėtum mokytojai.'),
      s.error && alertBox(s.error),
      !sim && (() => {
        const file = h('input', { type: 'file', accept: 'audio/*,.m4a,.mp3,.wav,.ogg,.aac,.amr,.3gp', class: 'visually-hidden', id: 'f-audio' });
        file.addEventListener('change', () => { const f = file.files[0]; file.value = ''; if (f) useAudioFile(f); });
        return h('section', { class: 'stack' }, file,
          h('label', { class: 'btn block', for: 'f-audio' }, 'Įkelti diktofono įrašą'),
          h('p', { class: 'muted small center' }, 'Jau įrašei kalbą diktofonu? Įkelk failą – jis bus paverstas tekstu ir įvertintas.'));
      })(),
      plan, sim && s.phase === 'idle' && simQuit());
    if (s.phase === 'starting') cleanup = () => { if (s.phase === 'starting') { micStarting?.stop(); s.phase = 'idle'; } };
  } else if (s.phase === 'running') {
    const liveFinal = h('span', null, s.transcript);
    const liveInterim = h('span', { class: 'muted' });
    const liveBox = h('p', { class: 'card live', 'aria-live': 'off' }, liveFinal, ' ', liveInterim);
    live.onTick = paint;
    live.onText = (t) => { liveFinal.textContent = t.final; liveInterim.textContent = t.interim; liveBox.scrollTop = liveBox.scrollHeight; };
    live.onNotice = () => notices.replaceChildren(...s.notices.map((m) => alertBox(m, 'warn')));
    out.push(
      h('button', {
        class: 'btn stop big block', type: 'button',
        onclick: () => stopSpeaking().then(() => { render(); if (sess === s && s.audioBlob && canTranscribe()) transcribeSession(true); }),
      }, 'Baigti'),
      notices, plan,
      !sim && live.recognizer && [h('h2', null, 'Stenograma (gyvai)'), liveBox]);
    cleanup = () => { stopSpeaking(); }; // išėjus iš rodinio – sustabdome, bet bandymo nepametame
  } else {
    const ta = h('textarea', {
      id: 'transcript', rows: 10, value: s.transcript, placeholder: 'Įrašyk, ką pasakei…',
      oninput: () => { s.transcript = ta.value; },
    });
    const status = h('div', { 'aria-live': 'polite' },
      s.transcribing && spinner('Verčiu įrašą į tekstą… Tai gali užtrukti iki minutės.'), s.error && alertBox(s.error));
    const sttBtn = s.audioBlob && !s.transcribing && h('button', { class: 'btn block', type: 'button', onclick: () => transcribeSession() },
      s.transcript.trim() ? 'Perrašyti stenogramą iš įrašo (AI)' : 'Paversti įrašą tekstu (AI)');
    const evalBtn = h('button', { class: 'btn primary big block', type: 'button' }, 'Vertinti');
    const againBtn = h('button', {
      class: 'btn block', type: 'button',
      onclick: () => {
        if (s.transcript.trim() && !confirm('Pradėti iš naujo? Šis bandymas nebus išsaugotas.')) return;
        newSession(id);
        render();
      },
    }, 'Kalbėti iš naujo');
    evalBtn.addEventListener('click', async () => {
      s.error = '';
      if (!s.transcript.trim()) { status.replaceChildren(alertBox('Stenograma tuščia – įrašyk, ką pasakei.')); ta.focus(); return; }
      const opts = aiOptions((m) => status.replaceChildren(alertBox(m)));
      if (!opts) return;
      evalBtn.disabled = againBtn.disabled = ta.disabled = true;
      status.replaceChildren(spinner('Vertinu tavo kalbėjimą… Tai gali užtrukti iki minutės.'));
      try {
        const durationSec = Math.round(s.durationSec);
        const evaluation = await ai.evaluate({
          sourceText: sourceOf(text), asked: askedQuestions(id),
          transcript: s.transcript.trim(), durationSec, targetMinSec: min, targetMaxSec: max, notes: text.notes || {},
        }, opts);
        const a = store.addAttempt({ textId: id, durationSec, transcript: s.transcript.trim(), evaluation, mode: sim ? 'sim' : undefined });
        if (!a) throw { code: 'storage', message: 'Vertinimas gautas, bet jo išsaugoti nepavyko – naršyklės atmintis pilna. Ištrink senų bandymų ar tekstų.' };
        if (sim && prepMem?.id === id) setPrep(null);
        newSession(id);
        go(`#/a/${a.id}`);
      } catch (e) {
        s.error = aiErrorText(e);
        if (sess === s && status.isConnected) {
          status.replaceChildren(alertBox(s.error));
          evalBtn.disabled = againBtn.disabled = ta.disabled = false;
        }
      }
    });
    out.push(
      notices,
      s.audioUrl && h('section', { class: 'stack' }, h('h2', null, 'Įrašas'), h('audio', { controls: true, src: s.audioUrl })),
      h('section', { class: 'stack' },
        h('label', { class: 'h2', for: 'transcript' }, 'Stenograma'),
        s.sttDone && h('p', { class: 'muted small' }, 'Tekstas gautas iš įrašo per AI – jis tikslesnis už gyvą stenogramą.'),
        h('p', { class: 'muted small' }, 'Kalbos atpažinimas netobulas: pataisyk, kas išgirsta neteisingai, bet negražink to, ką iš tikrųjų pasakei – vertinama tavo kalba, ne rašinys.'),
        ta, sttBtn),
      status, evalBtn, (!sim || !s.audioBlob || s.durationSec < 10) && againBtn, sim && simQuit());
    if (s.transcribing) evalBtn.disabled = ta.disabled = true;
  }
  return out;
}

/* ---------- 4. Vertinimas ---------- */

const STATUS = {
  yra: { label: 'yra', mark: '✓' },
  silpna: { label: 'silpna', mark: '~' },
  truksta: { label: 'trūksta', mark: '✕' },
};
const badge = (status) => {
  const st = STATUS[status] || { label: status || '?', mark: '?' };
  return h('span', { class: `badge st-${STATUS[status] ? status : 'none'}` }, `${st.mark} ${st.label}`);
};
const stepTitle = (id) => STEPS.find((s) => s.id === id)?.title || id;
/** Vertinimo punktai plano tvarka (trūkstami – kaip nežinomi). */
const orderedSteps = (ev) => {
  const got = Array.isArray(ev?.steps) ? ev.steps : [];
  return STEPS.map((s) => got.find((g) => g.id === s.id) || { id: s.id });
};
const asText = (v) => (v == null ? '' : typeof v === 'string' ? v : v.comment || v.text || JSON.stringify(v));

const ANSWER_STATUS = {
  gerai: { cls: 'st-yra', label: '✓ gerai' },
  silpnai: { cls: 'st-silpna', label: '~ silpnai' },
  neatsakyta: { cls: 'st-truksta', label: '✕ neatsakyta' },
};

const issueList = (issues) => h('ul', { class: 'issues' }, issues.map((it) => h('li', null,
  it.type && h('span', { class: 'chip static small' }, asText(it.type)),
  h('p', null, h('span', { class: 'wrong' }, asText(it.quote)), h('span', { class: 'arrow', 'aria-label': 'taisyk į' }, ' → '),
    h('span', { class: 'right' }, asText(it.fix))))));

/* Klausimų srautas: klausimai vienas po kito → atsakymų peržiūra → vertinimas viskam kartu. */

const { qaList } = store;
const qGiven = (e) => Boolean(e.feedback) || e.given === true;
/** Ar vertinimas jau matomas: atsakyta ir įvertinta viskas arba klausimai praleisti. */
const isRevealed = (a) => a.revealed === true || qaList(a).every((e) => e.feedback);
const sourceOf = (t) => (t ? [[t.title, t.author].filter(Boolean).join(' – '), t.text].filter(Boolean).join('\n\n') : '');

const ANSWER_TIMEOUT = 120000;
const jobs = new Map(); // „bandymas:vieta“ → {blob, busy, error}; įrašai tik atmintyje
const grading = new Map(); // bandymas → {busy, error}
const moreJobs = new Map(); // bandymas → {busy, error}
let flow = null; // {id, redo: pradinio klausimo vieta arba null, review, draft}
let onJob = null; // atidaryto rodinio atnaujinimas, kai fone kas nors baigiasi
let mounted = ''; // kuris klausimų rodinys atidarytas: „q:<id>“ arba „e:<id>“
let scrollToId = '';

const jobKey = (id, i) => `${id}:${i}`;
const getFlow = (id) => (flow?.id === id ? flow : (flow = { id, redo: null, review: false, draft: '' }));
const replaceHash = (hash) => { if (location.hash === hash) render(); else location.replace(hash); };

/** Neleidžia ekranui užgesti; grąžina funkciją, kuri tai atšaukia. Grįžus į skirtuką užraktas atnaujinamas. */
function keepAwake() {
  let lock = null, off = false;
  const req = () => {
    if (off || document.visibilityState !== 'visible') return;
    navigator.wakeLock?.request('screen').then((w) => { if (off) w.release().catch(() => {}); else lock = w; }).catch(() => {});
  };
  req();
  document.addEventListener('visibilitychange', req);
  return () => { off = true; document.removeEventListener('visibilitychange', req); lock?.release().catch(() => {}); };
}

/** Atsakymo įrašą fone paverčia tekstu. Ranka įvesto ar įvertinto atsakymo neperrašo. */
async function runAnswerJob(id, i) {
  const key = jobKey(id, i), job = jobs.get(key);
  if (!job || job.busy) return;
  job.busy = true; job.error = '';
  onJob?.();
  try {
    const a = store.getAttempt(id);
    const opts = a && aiOptions((m) => { job.error = m; });
    if (!opts) throw { code: 'config', message: job.error || 'Trūksta AI nustatymų.' };
    const text = await transcribeBlob(job.blob, a.textId, opts.apiKey, qaList(a)[i]?.question || '', ANSWER_TIMEOUT);
    if (jobs.get(key) !== job) return; // mokinys nusprendė rašyti ranka
    const e = qaList(store.getAttempt(id))[i];
    if (e && !e.feedback && !(e.answer || '').trim()) store.updateAnswer(id, i, { answer: text });
    jobs.delete(key);
  } catch (e) {
    job.error = aiErrorText(e);
  } finally {
    job.busy = false;
    onJob?.();
  }
}

/** Įvertina visus pateiktus, bet dar neįvertintus atsakymus; kiekvienas rezultatas išsaugomas iškart. */
async function gradeAnswers(id) {
  if (grading.get(id)?.busy) return;
  let msg = '';
  const opts = aiOptions((m) => { msg = m; });
  if (!opts) { if (msg) { grading.set(id, { error: msg }); onJob?.(); } return; }
  const a = store.getAttempt(id);
  const todo = qaList(a).map((e, i) => [e, i]).filter(([e]) => qGiven(e) && !e.feedback);
  grading.set(id, { busy: true });
  onJob?.();
  let error = '';
  await Promise.all(todo.map(async ([e, i]) => {
    try {
      const feedback = await ai.evaluateAnswer({
        sourceText: sourceOf(store.getText(a.textId)), transcript: a.transcript, question: e.question, answer: e.answer || '',
      }, opts);
      store.updateAnswer(id, i, { feedback });
    } catch (err) { error = aiErrorText(err); }
    onJob?.();
  }));
  if (!store.getAttempt(id)) { grading.delete(id); return; }
  if (error) grading.set(id, { error }); else grading.delete(id);
  if (mounted === `e:${id}`) { render(); return; } // vertinimas jau atidarytas – parodome naujus rezultatus
  if (error) { onJob?.(); return; }
  const [first, at] = todo[0] || [];
  reveal(id, a.revealed === true && first ? `q-${first.redoOf ?? at}` : '');
}

/** Parodo vertinimą; ekraną keičia tik tada, jei šio bandymo klausimai tebėra atidaryti. */
function reveal(id, anchor = '') {
  store.updateAttempt(id, { revealed: true });
  if (flow?.id === id) flow = null;
  if (mounted !== `q:${id}`) return;
  scrollToId = anchor;
  if (!anchor) window.scrollTo(0, 0);
  replaceHash(`#/a/${id}`);
}

/** „Dar 3 klausimai“: pirmasis patikslina naujausią silpną atsakymą. */
async function askMore(id) {
  if (moreJobs.get(id)?.busy) return;
  let msg = '';
  const opts = aiOptions((m) => { msg = m; });
  if (!opts) { if (msg) { moreJobs.set(id, { error: msg }); onJob?.(); } return; }
  const a = store.getAttempt(id), text = store.getText(a.textId);
  moreJobs.set(id, { busy: true });
  onJob?.();
  try {
    const list = qaList(a);
    const weak = list.map((e, i) => (e.redoOf == null ? list.filter((x, j) => (j === i || x.redoOf === i) && x.feedback).pop() : null))
      .filter((e) => e && e.feedback.status !== 'gerai').pop();
    const questions = await ai.generateQuestions({
      sourceText: sourceOf(text), transcript: a.transcript, asked: askedQuestions(a.textId),
      weak: weak && { question: weak.question, answer: weak.answer, comment: weak.feedback.comment },
    }, opts);
    moreJobs.delete(id);
    const now = store.getAttempt(id);
    if (!now) return;
    const round = Math.max(1, ...qaList(now).map((e) => e.round || 1)) + 1;
    store.addQuestions(id, questions.map((question) => ({ question, round })));
    if (mounted === `e:${id}`) { flow = null; go(`#/a/${id}/klausimai`); }
  } catch (e) {
    moreJobs.set(id, { error: aiErrorText(e) });
    onJob?.();
  }
}

/** Šiam tekstui jau užduoti klausimai, naujausi pirmi. */
const askedQuestions = (textId) => [...new Set(store.attempts(textId).flatMap((a) => qaList(a).map((e) => e.question).reverse()))];

function viewQuestions(id) {
  const a = store.getAttempt(id);
  if (!a) return notFound();
  const f = getFlow(id), list = qaList(a);
  const next = f.redo != null ? f.redo : f.review ? -1 : list.findIndex((e) => !qGiven(e));
  if (next !== -1 && list[next]) return viewAsk(a, list, next, f);
  if (list.some((e) => qGiven(e) && !e.feedback)) return viewReview(a, list);
  return viewEvaluationPage(a);
}

const questionsHead = (a, title) => header(title, a.revealed ? `#/a/${a.id}` : `#/istorija/${a.textId}`,
  `${store.getText(a.textId)?.title || 'Ištrintas tekstas'} · ${fmtDate(a.createdAt)}`);

function viewAsk(a, list, i, f) {
  const { question, round = 1 } = list[i];
  const batch = list.map((e, j) => ({ ...e, j })).filter((e) => e.redoOf == null && (e.round || 1) === round);
  const pos = batch.findIndex((e) => e.j === i) + 1;
  const voice = canTranscribe();
  const openedAt = Date.now();
  let recorder = null, recAt = 0, iv = null, gone = false;
  const tooSoon = () => Date.now() - Math.max(openedAt, recAt) < 700; // dvigubas bakstelėjimas
  const awake = keepAwake();
  mounted = `q:${a.id}`;
  cleanup = () => { gone = true; recorder?.stop(); clearInterval(iv); awake(); mounted = ''; };

  const status = h('div', { 'aria-live': 'polite' });
  const timeEl = h('p', { class: 'rec-time', role: 'timer', hidden: true }, '0:00');
  const ta = h('textarea', { id: 'q-answer', rows: 4, value: f.draft, placeholder: 'Įrašyk atsakymą…', oninput: () => { f.draft = ta.value; } });

  /** Išsaugo atsakymą ir iškart rodo kitą klausimą. */
  const finish = (answer, spoken, blob) => {
    let at = i;
    const entry = { question, given: true, spoken, answer };
    if (f.redo != null) {
      at = store.addQuestions(a.id, [{ ...entry, redoOf: i }]);
      f.redo = null; f.review = true;
    } else store.updateAnswer(a.id, i, entry);
    f.draft = '';
    if (blob) { jobs.set(jobKey(a.id, at), { blob, busy: false, error: '' }); runAnswerJob(a.id, at); }
    if (!gone) { render(); window.scrollTo(0, 0); }
  };

  const recBtn = h('button', { class: 'btn primary big block', type: 'button' }, 'Atsakyti balsu');
  const others = [];
  const setRec = (state) => { // idle | starting | on
    recBtn.disabled = state === 'starting';
    recBtn.textContent = { idle: 'Atsakyti balsu', starting: 'Jungiamas mikrofonas…', on: 'Baigti atsakymą' }[state];
    recBtn.classList.toggle('stop', state === 'on');
    recBtn.classList.toggle('primary', state !== 'on');
    timeEl.hidden = state !== 'on';
    [...others, ta].forEach((b) => { b.disabled = state !== 'idle'; });
  };
  recBtn.addEventListener('click', async () => {
    if (tooSoon()) return;
    if (!recorder) {
      const r = recorder = new Recorder();
      status.replaceChildren();
      setRec('starting');
      try { await r.start(); } catch {
        if (gone) return;
        recorder = null; setRec('idle');
        typing.open = true;
        status.replaceChildren(alertBox('Mikrofono naudoti nepavyko. Atsakymą įrašyk ranka.', 'warn'));
        return;
      }
      recAt = Date.now();
      timeEl.textContent = '0:00';
      iv = setInterval(() => { timeEl.textContent = fmt(Math.floor((Date.now() - recAt) / 1000)); }, 250);
      setRec('on');
      return;
    }
    const r = recorder, sec = (Date.now() - recAt) / 1000;
    recorder = null; clearInterval(iv); recBtn.disabled = true;
    const blob = await r.stop().catch(() => null);
    if (blob && sec >= 2) { finish('', true, blob); return; }
    if (gone) return;
    setRec('idle');
    status.replaceChildren(alertBox(blob ? 'Įrašas per trumpas. Atsakyk dar kartą.' : 'Įrašo gauti nepavyko. Bandyk dar kartą arba įrašyk ranka.', 'warn'));
  });

  const nextBtn = h('button', {
    class: `btn block${voice ? '' : ' primary'}`, type: 'button',
    onclick: () => {
      if (tooSoon()) return;
      if (!ta.value.trim()) { status.replaceChildren(alertBox('Pirmiausia įrašyk atsakymą.')); return; }
      finish(ta.value.trim(), false);
    },
  }, 'Toliau');
  const typing = voice ? h('details', { class: 'source', open: Boolean(f.draft) }, h('summary', null, 'Atsakyti raštu'), h('div', { class: 'stack' }, ta, nextBtn))
    : h('div', { class: 'stack' }, ta, nextBtn);
  const dunno = h('button', { class: 'btn block', type: 'button', onclick: () => { if (!tooSoon()) finish('', false); } }, 'Nežinau – kitas klausimas');

  const started = list.some((e) => qGiven(e) && !e.feedback);
  const exit = h('button', {
    class: 'btn block danger-text', type: 'button',
    onclick: () => {
      if (tooSoon()) return;
      if (started) { f.redo = null; f.review = true; render(); window.scrollTo(0, 0); }
      else if (a.revealed || confirm('Praleisti klausimus ir iškart rodyti vertinimą?')) reveal(a.id);
    },
  }, started ? 'Užteks – vertinti, ką atsakiau' : a.revealed ? 'Grįžti į vertinimą' : 'Praleisti klausimus');
  others.push(nextBtn, dunno, exit);

  return [
    questionsHead(a, 'Klausimai'),
    h('p', { class: 'muted small' }, a.revealed
      ? 'Atsakyk trumpai, 2–4 sakiniais.'
      : 'Kaip per įskaitą: mokytoja klausia, tu atsakai 2–4 sakiniais. Įvertinimą pamatysi atsakęs į visus.'),
    h('section', { class: 'card stack question' },
      h('h3', null, f.redo != null ? 'Atsakyk dar kartą' : [h('span', { class: 'num' }, String(pos)), `Klausimas ${pos} iš ${batch.length}`]),
      h('p', { class: 'q-text' }, question),
      voice && [timeEl, recBtn], status,
      h('label', { class: 'visually-hidden', for: 'q-answer' }, 'Tavo atsakymas'), typing,
      f.redo == null && dunno),
    exit,
  ];
}

function viewReview(a, list) {
  const id = a.id;
  const shown = list.map((e, i) => i).filter((i) => qGiven(list[i]) && !list[i].feedback);
  const awake = keepAwake();
  mounted = `q:${id}`;
  const status = h('div', { 'aria-live': 'polite' });
  const gradeBtn = h('button', {
    class: 'btn primary big block', type: 'button',
    onclick: () => {
      const now = qaList(store.getAttempt(id));
      const lost = shown.filter((i) => !now[i].feedback && now[i].spoken && !(now[i].answer || '').trim()).length;
      if (lost && !confirm('Vienas ar keli atsakymai be teksto – jie bus įvertinti kaip neatsakyti. Tęsti?')) return;
      gradeAnswers(id);
    },
  }, 'Vertinti atsakymus');

  // Perpiešiama tik ta kortelė, kurios būsena pasikeitė – kitur rašomas tekstas nedingsta.
  const cards = shown.map((i, n) => {
    const box = h('section', { class: 'card stack question' });
    let last = '';
    const paint = () => {
      const e = qaList(store.getAttempt(id))[i];
      if (!e) return;
      const job = jobs.get(jobKey(id, i)), busyGrade = Boolean(grading.get(id)?.busy);
      const key = e.feedback ? 'graded' : job?.busy ? 'busy' : `edit|${job?.error || ''}|${busyGrade}`;
      if (key === last) return;
      last = key;
      const body = [];
      if (e.feedback) body.push(h('p', { class: 'quote' }, e.answer || '(neatsakyta)'), h('p', { class: 'muted small' }, 'Įvertinta'));
      else if (job?.busy) {
        body.push(spinner('Verčiu atsakymą į tekstą…'),
          h('button', { class: 'btn block', type: 'button', onclick: () => { jobs.delete(jobKey(id, i)); refresh(); } }, 'Įrašyti ranka'));
      } else {
        const lostNote = !job?.error && e.spoken && !e.answer && h('p', { class: 'muted small' }, 'Įrašo teksto nėra – įrašyk ranka, ką atsakei.');
        const ta = h('textarea', {
          id: `ans-${i}`, rows: 4, value: e.answer || '', disabled: busyGrade, 'aria-label': 'Tavo atsakymas',
          placeholder: e.spoken ? 'Įrašyk, ką atsakei…' : 'Neatsakyta – gali įrašyti dabar',
          oninput: () => { if (lostNote) lostNote.hidden = true; if (!store.updateAnswer(id, i, { answer: ta.value })) status.replaceChildren(alertBox('Nepavyko išsaugoti – naršyklės atmintis pilna.')); },
        });
        body.push(ta);
        if (job?.error) {
          body.push(alertBox(job.error, 'warn'),
            h('button', { class: 'btn block', type: 'button', disabled: busyGrade, onclick: () => runAnswerJob(id, i) }, 'Bandyti dar kartą'));
        } else if (lostNote) body.push(lostNote);
      }
      box.replaceChildren(h('h3', null, h('span', { class: 'num' }, String(n + 1)), 'Klausimas'), h('p', { class: 'q-text' }, e.question), ...body);
    };
    return { box, paint };
  });

  const refresh = () => {
    cards.forEach((c) => c.paint());
    const g = grading.get(id), waiting = shown.some((i) => jobs.get(jobKey(id, i))?.busy);
    gradeBtn.disabled = Boolean(g?.busy) || waiting;
    status.replaceChildren(...[
      waiting && h('p', { class: 'muted small' }, 'Palauk, kol visi atsakymai virs tekstu.'),
      g?.busy && spinner('Vertinu atsakymus…'),
      g?.error && alertBox(`${g.error} Atsakymai išsaugoti – gali bandyti dar kartą.`)].filter(Boolean));
  };
  onJob = refresh;
  cleanup = () => { onJob = null; mounted = ''; awake(); };
  refresh();

  return [
    questionsHead(a, 'Tavo atsakymai'),
    h('p', { class: 'muted small' }, 'Pataisyk tik tai, kas išgirsta neteisingai. Savo klaidų netaisyk – vertinama tai, ką pasakei.'),
    cards.map((c) => c.box),
    status, gradeBtn,
    h('button', {
      class: 'btn block danger-text', type: 'button',
      onclick: () => { if (a.revealed || grading.get(id)?.error || confirm('Rodyti vertinimą neįvertinus atsakymų? Juos galėsi įvertinti vėliau.')) reveal(id); },
    }, a.revealed ? 'Grįžti į vertinimą' : 'Praleisti ir rodyti vertinimą'),
  ];
}

/** Klausimų dalis vertinimo puslapyje: naujausias įvertintas bandymas, senesni – suskleisti. */
function questionsSection(a) {
  const id = a.id, list = qaList(a);
  const start = (redo, review = false) => { flow = { id, redo, review, draft: '' }; store.updateAttempt(id, { revealed: true }); go(`#/a/${id}/klausimai`); };
  const feedbackBody = (x) => [
    h('p', { class: 'quote' }, x.answer || '(neatsakyta)'),
    x.feedback.comment && h('p', null, asText(x.feedback.comment)),
    x.feedback.tip && h('p', null, h('strong', null, 'Patarimas: '), asText(x.feedback.tip)),
    x.feedback.language?.issues?.length > 0 && issueList(x.feedback.language.issues)];
  const badgeOf = (x) => {
    const st = ANSWER_STATUS[x.feedback.status] || ANSWER_STATUS.silpnai;
    return h('span', { class: `badge ${st.cls}` }, st.label);
  };

  let n = 0;
  const cards = list.map((e, i) => {
    if (e.redoOf != null || !qGiven(e)) return null;
    n += 1;
    const tries = [e, ...list.filter((x) => x.redoOf === i)];
    const graded = tries.filter((x) => x.feedback), latest = graded[graded.length - 1];
    const waiting = tries.some((x) => !x.feedback);
    return h('section', { class: 'card stack tight question', id: `q-${i}` },
      h('div', { class: 'row between' }, h('h3', null, h('span', { class: 'num' }, String(n)), 'Klausimas'),
        latest ? badgeOf(latest) : h('span', { class: 'badge st-none' }, 'neįvertinta')),
      h('p', { class: 'q-text' }, e.question),
      latest ? feedbackBody(latest) : e.answer && h('p', { class: 'quote' }, e.answer),
      graded.length > 1 && h('details', { class: 'source' }, h('summary', null, `Ankstesni atsakymai (${graded.length - 1})`),
        graded.slice(0, -1).reverse().map((x) => h('div', { class: 'stack tight' }, h('p', null, badgeOf(x)), feedbackBody(x)))),
      waiting && latest && h('p', { class: 'muted small' }, 'Naujas atsakymas dar neįvertintas.'),
      latest && !waiting && latest.feedback.status !== 'gerai'
        && h('button', { class: 'btn block', type: 'button', onclick: () => start(i) }, 'Atsakyti dar kartą'));
  });

  const blanks = list.filter((e) => e.redoOf == null && !qGiven(e)).length;
  const ungraded = list.some((e) => qGiven(e) && !e.feedback);
  const foot = h('div', { class: 'stack' });
  const paint = () => {
    const m = moreJobs.get(id);
    foot.replaceChildren(...[
      ungraded && h('button', { class: 'btn primary block', type: 'button', onclick: () => start(null, true) }, 'Vertinti atsakymus'),
      blanks > 0 && h('button', { class: 'btn block', type: 'button', onclick: () => start(null) }, `Atsakyti į likusius klausimus (${blanks})`),
      !blanks && !ungraded && ai && h('button', { class: 'btn block', type: 'button', disabled: Boolean(m?.busy), onclick: () => askMore(id) },
        list.length ? 'Dar 3 klausimai' : 'Užduoti 3 klausimus'),
      m?.busy && spinner('Mokytoja galvoja klausimus…'),
      m?.error && alertBox(m.error)].filter(Boolean));
  };
  paint();
  mounted = `e:${id}`;
  onJob = paint;
  cleanup = () => { onJob = null; mounted = ''; };
  return [h('h2', { id: 'klausimai' }, 'Mokytojos klausimai'), cards, foot];
}

function viewEvaluation(attemptId) {
  const a = store.getAttempt(attemptId);
  if (!a) return notFound();
  return isRevealed(a) ? viewEvaluationPage(a) : viewQuestions(attemptId);
}

function viewEvaluationPage(a) {
  const text = store.getText(a.textId);
  const ev = a.evaluation || {};
  const issues = Array.isArray(ev.language?.issues) ? ev.language.issues : [];
  const count = ev.language?.count ?? issues.length;
  const types = Array.isArray(ev.ownArguments?.types) ? ev.ownArguments.types : [];
  const { targetMinSec: min, targetMaxSec: max } = store.settings();
  const zone = a.durationSec < min ? 'per trumpai' : a.durationSec <= max ? 'tinkama trukmė' : 'per ilgai';

  return [
    header('Vertinimas', `#/istorija/${a.textId}`, `${text?.title || 'Ištrintas tekstas'} · ${fmtDate(a.createdAt)}`),
    ev.topFix && h('section', { class: 'card topfix' }, h('h2', null, 'Svarbiausia pataisyti'), h('p', null, asText(ev.topFix))),
    ev.summary && h('p', { class: 'summary' }, asText(ev.summary)),

    h('h2', null, 'Pagal planą'),
    h('ol', { class: 'list' }, orderedSteps(ev).map((st, i) => h('li', { class: 'card stack tight' },
      h('div', { class: 'row between' }, h('h3', null, h('span', { class: 'num' }, String(i + 1)), stepTitle(st.id)), badge(st.status)),
      st.evidence && h('p', { class: 'quote' }, asText(st.evidence)),
      st.advice && h('p', null, h('strong', null, 'Patarimas: '), asText(st.advice))))),

    h('section', { class: 'card stack tight' },
      h('div', { class: 'row between' }, h('h3', null, 'Citata iš teksto'),
        h('span', { class: `badge ${ev.quoted ? 'st-yra' : 'st-truksta'}` }, ev.quoted ? '✓ yra' : '✕ nėra')),
      !ev.quoted && h('p', { class: 'muted' }, 'Planas reikalauja pacituoti autoriaus mintis.')),

    h('section', { class: 'card stack tight' },
      h('h3', null, 'Savi argumentai'),
      types.length ? h('div', { class: 'chips' }, types.map((t) => h('span', { class: 'chip static' }, asText(t))))
        : h('p', { class: 'muted' }, 'Savų argumentų tipų neatpažinta.'),
      ev.ownArguments?.comment && h('p', null, asText(ev.ownArguments.comment))),

    h('section', { class: 'card stack tight' },
      h('div', { class: 'row between' }, h('h3', null, 'Trukmė'), h('span', { class: 'muted' }, `${fmt(a.durationSec)} · ${zone}`)),
      ev.timing && h('p', null, asText(ev.timing))),

    h('section', { class: 'card stack tight' },
      h('div', { class: 'row between' }, h('h2', null, 'Kalbos taisyklingumas'), h('span', { class: 'muted' }, issuesLabel(count))),
      issues.length === 0
        ? h('p', { class: 'muted' }, 'Kalbos klaidų nepastebėta.')
        : issueList(issues)),

    questionsSection(a),

    h('details', { class: 'card source' }, h('summary', null, 'Stenograma'), h('div', { class: 'source-text' }, a.transcript)),

    h('div', { class: 'stack' },
      text && h('a', { class: 'btn primary block', href: `#/t/${a.textId}/kalbeti` }, 'Bandyti dar kartą'),
      text && h('a', { class: 'btn block', href: `#/t/${a.textId}` }, 'Į pasiruošimą'),
      h('button', {
        class: 'btn block danger-text', type: 'button',
        onclick: () => { if (confirm('Ištrinti šį bandymą?')) { store.deleteAttempt(a.id); go(`#/istorija/${a.textId}`); } },
      }, 'Ištrinti bandymą')),
  ];
}

/* ---------- 5. Istorija ---------- */

function viewHistory(textId) {
  const text = textId ? store.getText(textId) : null;
  const list = store.attempts(text ? textId : undefined);
  return [
    header('Istorija', text ? `#/t/${textId}` : null, text ? text.title : 'Visi bandymai'),
    text && h('a', { class: 'small', href: '#/istorija' }, 'Rodyti visų tekstų bandymus'),
    list.length === 0
      ? h('div', { class: 'empty' }, h('p', null, 'Bandymų dar nėra.'),
        h('p', { class: 'muted' }, 'Įvertintas kalbėjimas atsiras čia – galėsi stebėti, kaip sekasi.'))
      : h('ul', { class: 'list' }, list.map((a) => {
        const ev = a.evaluation || {};
        const count = ev.language?.count ?? ev.language?.issues?.length ?? 0;
        return h('li', null, h('a', { class: 'card stack tight item-link', href: `#/a/${a.id}` },
          h('div', { class: 'row between' },
            h('strong', null, fmtDate(a.createdAt)), h('span', { class: 'muted' }, fmt(a.durationSec))),
          !text && h('span', { class: 'muted small' }, store.getText(a.textId)?.title || 'Ištrintas tekstas'),
          a.mode === 'sim' && h('span', { class: 'chip static small' }, 'bandomoji'),
          !isRevealed(a) ? h('span', { class: 'muted small' }, 'Laukia atsakymų į klausimus – vertinimas dar paslėptas') : h('div', { class: 'row between' },
            h('span', { class: 'dots', role: 'img', 'aria-label': orderedSteps(ev).map((st) => `${stepTitle(st.id)}: ${STATUS[st.status]?.label || 'nežinoma'}`).join('; ') },
              orderedSteps(ev).map((st) => h('span', { class: `dot st-${STATUS[st.status] ? st.status : 'none'}`, 'aria-hidden': 'true' }, STATUS[st.status]?.mark || '?'))),
            h('span', { class: 'muted small' }, issuesLabel(count)))));
      })),
  ];
}

/* ---------- 6. Nustatymai ---------- */

function viewSettings() {
  const s = store.settings();
  const msg = flash;
  flash = '';
  const saved = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const done = (ok = true) => { saved.textContent = ok ? 'Išsaugota' : 'Nepavyko išsaugoti'; };

  const key = h('input', {
    id: 's-key', type: 'password', value: s.apiKey, autocomplete: 'off', spellcheck: false, autocapitalize: 'off',
    oninput: () => done(store.updateSettings({ apiKey: key.value.trim() })),
  });
  const showKey = h('button', {
    class: 'btn small-btn', type: 'button',
    onclick: () => { key.type = key.type === 'password' ? 'text' : 'password'; showKey.textContent = key.type === 'password' ? 'Rodyti' : 'Slėpti'; },
  }, 'Rodyti');
  const model = h('input', {
    id: 's-model', type: 'text', value: s.model, placeholder: ai?.DEFAULT_MODEL || '', autocomplete: 'off', spellcheck: false, autocapitalize: 'off',
    oninput: () => done(store.updateSettings({ model: model.value.trim() })),
  });
  const provider = h('select', { id: 's-provider', onchange: () => done(store.updateSettings({ provider: provider.value })) },
    [['auto', 'Automatiškai (pagal raktą)'], ['nexos', 'nexos.ai'], ['anthropic', 'Anthropic']]
      .map(([v, label]) => h('option', { value: v, selected: (s.provider || 'auto') === v }, label)));
  model.setAttribute('list', 's-models');
  const modelList = h('datalist', { id: 's-models' });
  const modelStatus = h('div', { 'aria-live': 'polite' });
  const loadModels = h('button', {
    class: 'btn block', type: 'button',
    onclick: async () => {
      if (!ai) return;
      loadModels.disabled = true;
      modelStatus.replaceChildren(spinner('Kraunu modelių sąrašą…'));
      try {
        const names = await ai.listModels({ apiKey: server ? ai.serverKey(server) : providerKey(store.settings(), key.value.trim()) });
        modelList.replaceChildren(...names.map((n) => h('option', { value: n })));
        modelStatus.replaceChildren(alertBox(`Rasta modelių: ${names.length}. Bakstelk pavadinimą žemiau (geriausia – Claude Sonnet ar Opus).`, 'ok'),
          h('div', { class: 'chips' }, names.map((n) => h('button', {
            class: 'chip', type: 'button',
            onclick: () => { model.value = n; done(store.updateSettings({ model: n })); },
          }, n))));
      } catch (e) {
        modelStatus.replaceChildren(alertBox(aiErrorText(e)));
      } finally {
        loadModels.disabled = false;
      }
    },
  }, 'Įkelti modelių sąrašą');
  const lock = s.lock && s.lock.hash ? s.lock : null;
  const lockPw = h('input', { id: 's-lock', type: 'password', autocomplete: 'new-password', placeholder: 'Naujas slaptažodis' });
  const lockStatus = h('div', { 'aria-live': 'polite' });
  const lockCard = h('section', { class: 'card stack' },
    h('h2', null, 'Užraktas'),
    h('p', { class: 'muted small' }, 'Atidarius programėlę bus prašoma slaptažodžio. Tai širma nuo smalsių akių šiame telefone, ne tikras šifravimas – duomenys naršyklės atmintyje lieka neužšifruoti.'),
    lock
      ? [h('p', null, 'Užraktas įjungtas.'),
        h('button', { class: 'btn block', type: 'button', onclick: () => { unlockedHash = null; sessionSet(null); render(); } }, 'Užrakinti dabar'),
        h('button', { class: 'btn danger block', type: 'button', onclick: () => { store.updateSettings({ lock: null }); render(); } }, 'Išjungti užraktą')]
      : [h('label', { for: 's-lock' }, 'Slaptažodis'), lockPw, lockStatus,
        h('button', {
          class: 'btn block', type: 'button',
          onclick: async () => {
            if (lockPw.value.length < 4) { lockStatus.replaceChildren(alertBox('Slaptažodis turi būti bent 4 ženklų.')); return; }
            try {
              const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
              const hash = await hashPassword(lockPw.value, salt);
              store.updateSettings({ lock: { salt, hash } });
              unlockedHash = hash; sessionSet(hash);
              render();
            } catch {
              lockStatus.replaceChildren(alertBox('Šioje naršyklėje užrakto įjungti nepavyko (reikia HTTPS).'));
            }
          },
        }, 'Įjungti užraktą')]);
  const sttInput = h('input', {
    id: 's-stt', type: 'text', value: s.sttModel || '', placeholder: 'automatiškai', autocomplete: 'off', spellcheck: false, autocapitalize: 'off',
    oninput: () => done(store.updateSettings({ sttModel: sttInput.value.trim() })),
  });
  const timeErr = h('div', { 'aria-live': 'polite' });
  const saveTimes = () => {
    const a = Number(min.value), b = Number(max.value);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 10 || b <= a) {
      timeErr.replaceChildren(alertBox('Trukmės turi būti sekundėmis, o didžiausia – ilgesnė už mažiausią.'));
      return;
    }
    timeErr.replaceChildren();
    done(store.updateSettings({ targetMinSec: Math.round(a), targetMaxSec: Math.round(b) }));
  };
  const num = (id, value) => h('input', { id, type: 'number', inputMode: 'numeric', min: 10, step: 5, value, oninput: saveTimes });
  const min = num('s-min', s.targetMinSec), max = num('s-max', s.targetMaxSec);
  const prep = h('input', {
    id: 's-prep', type: 'number', inputMode: 'decimal', min: 1, step: 1, value: Math.round(((Number(s.prepSec) || 1500) / 60) * 10) / 10,
    oninput: () => { const m = Number(prep.value); if (Number.isFinite(m) && m > 0) done(store.updateSettings({ prepSec: Math.round(m * 60) })); },
  });

  return [
    header('Nustatymai'),
    msg && alertBox(msg, 'warn'),
    server ? h('section', { class: 'card stack' },
      h('h2', null, 'AI'),
      h('p', { class: 'muted small' }, 'AI veikia per serverį: API raktas laikomas serveryje, ne telefone.'),
      server.model
        ? h('p', null, `Modelis: ${server.model}`)
        : [h('label', { for: 's-model' }, 'Modelis'), model, modelList,
          server.provider === 'nexos' && h('p', { class: 'muted small' }, 'Su nexos.ai modelį pasirinkti būtina:'),
          server.provider === 'nexos' && loadModels, modelStatus],
      h('button', {
        class: 'btn block', type: 'button',
        onclick: async () => { try { await ai.serverLogout(); } catch { /* vis tiek rodome prisijungimą */ } server.authed = false; render(); },
      }, 'Atsijungti')) : h('section', { class: 'card stack' },
      h('label', { for: 's-key' }, 'API raktas'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, key), showKey),
      h('p', { class: 'muted small' }, 'Raktas laikomas tik šios naršyklės atmintyje (localStorage) ir siunčiamas tik AI paslaugai. Jį gali perskaityti kiekvienas, kas naudojasi šia naršykle.'),
      returnTo && h('a', { class: 'btn primary block', href: returnTo, onclick: () => { returnTo = ''; } }, 'Grįžti atgal'),
      h('label', { for: 's-provider' }, 'Tiekėjas'), provider,
      h('label', { for: 's-model' }, 'Modelis'), model, modelList,
      h('p', { class: 'muted small' }, ai ? `Tinka Anthropic arba nexos.ai raktas. Su Anthropic raktu modelį gali palikti tuščią (${ai.DEFAULT_MODEL}). Su nexos.ai raktu modelį pasirinkti būtina:` : 'AI modulis neįkeltas.'),
      loadModels, modelStatus),
    h('section', { class: 'card stack' },
      h('h2', null, 'Tikslinė kalbėjimo trukmė'),
      h('div', { class: 'row' },
        h('div', { class: 'grow stack tight' }, h('label', { for: 's-min' }, 'Mažiausiai (sek.)'), min),
        h('div', { class: 'grow stack tight' }, h('label', { for: 's-max' }, 'Daugiausiai (sek.)'), max)),
      timeErr,
      h('label', { for: 's-prep' }, 'Pasiruošimo laikas (min.)'), prep,
      h('p', { class: 'muted small' }, 'Tiek laiko skiriama tekstui perskaityti ir kalbos planui apgalvoti.')),
    saved,
    ai && canTranscribe() && h('section', { class: 'card stack' },
      h('h2', null, 'Kalbos atpažinimas'),
      h('p', { class: 'muted small' }, 'Baigus kalbėti įrašas paverčiamas tekstu per AI – tiksliau nei gyva stenograma. Modelis parenkamas automatiškai; čia gali įrašyti kitą.'),
      h('label', { for: 's-stt' }, 'Transkripcijos modelis'), sttInput,
      s.sttModelUsed && h('p', { class: 'muted small' }, `Paskutinį kartą naudotas: ${s.sttModelUsed}`)),
    !server && lockCard,
    h('section', { class: 'card stack' },
      h('h2', null, 'Duomenys'),
      h('p', { class: 'muted small' }, 'Tekstai, užrašai ir bandymai laikomi tik šioje naršyklėje.'),
      h('button', {
        class: 'btn danger block', type: 'button',
        onclick: () => {
          if (!confirm('Ištrinti visus tekstus, užrašus, bandymus ir nustatymus (taip pat API raktą)? Šio veiksmo atšaukti negalima.')) return;
          store.clearAll();
          sess = null;
          flash = 'Visi duomenys ištrinti.';
          render();
        },
      }, 'Ištrinti visus duomenis')),
  ];
}

/* ---------- paleidimas ---------- */

window.addEventListener('hashchange', render);
window.addEventListener('unhandledrejection', (e) => { console.warn('Neapdorota klaida', e.reason); e.preventDefault(); });
render();
