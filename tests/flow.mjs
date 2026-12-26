// Visos eigos patikra telefono dydžio naršyklėje su netikru mikrofonu ir netikru AI. Paleidimas: node tests/flow.mjs [scenarijus] [ekranų aplankas]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/json' };
const srv = createServer(async (q, r) => {
  const path = new URL(q.url, 'http://x').pathname;
  try {
    const f = path === '/' ? 'index.html' : path.slice(1);
    if (f.endsWith('.php')) throw 0;
    const body = await readFile(join(ROOT, f));
    r.writeHead(200, { 'content-type': TYPES[extname(f)] || 'text/plain' }); r.end(body);
  } catch { r.writeHead(404); r.end(); }
}).listen(0);
const U = `http://localhost:${srv.address().port}/`;
const [only, SHOTS] = process.argv.slice(2);
const IDS = ['zanras', 'tema', 'tikslas', 'autoriaus_poziuris', 'savo_poziuris', 'isvada'];
const TEXT = 'Iš tiesų žodis „meilė“ yra smarkiai nuvalkiotas. Kaip teigia Erichas Fromas, tikroji meilė sau neišvengiamai susijusi su meile aplinkiniams. Humanistinės psichologijos pradininkai Abrahamas Maslou ir Karlas Rodžersas laikė, kad svarbiausias asmenybės požymis yra savasties samprata. '
  + 'Besąlygiška meilė reiškia priėmimą, savivertė formuojasi vaikystėje, narcisizmas prieštarauja nuoširdžiam bendravimui, pasitikėjimas suteikia drąsos, atsakomybė ugdo brandą, supratingumas stiprina santykius, nepriklausomybė reikalauja pastangų, bendruomeniškumas padeda išgyventi sunkumus. ';
const evaluation = (o = {}) => ({
  steps: IDS.map((id, i) => ({ id, status: ['yra', 'yra', 'silpna', 'truksta', 'silpna', 'yra'][i], evidence: '', advice: 'Patarimas žingsniui.' })),
  quoted: false, ownArguments: { types: [], comment: '' }, language: { issues: [], count: 0 }, timing: 't', topFix: 'Pacituok autorę.', summary: 'Santrauka.', questions: ['K1?', 'K2?', 'K3?'], ...o,
});
const fb = (status) => ({ status, comment: `Pastaba ${status}`, tip: 'Patarimas atsakymui.', language: { issues: [], count: 0 } });

async function open(b, { attempts = [], texts, settings = {} } = {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['microphone'], hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const m = { p, errs: [], prompts: [], chats: [], stt: async () => 'Atsakymo tekstas iš įrašo.', grade: async () => fb('silpnai'), gen: async () => ({ title: 'Naujas tekstas AI', author: 'Rasa Rasaitė', text: TEXT }) };
  p.on('pageerror', (e) => m.errs.push(String(e)));
  p.on('dialog', (d) => { m.dialog = d.message(); return m.dismiss ? d.dismiss() : d.accept(); });
  await ctx.exposeFunction('__hint', (h) => { m.prompts.push(h); });
  await ctx.addInitScript(() => {
    const f = window.fetch;
    window.fetch = (u, o) => { if (o?.body instanceof FormData) window.__hint(o.body.get('prompt')); return f(u, o); };
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await ctx.route('https://api.nexos.ai/**', async (r) => {
    const q = r.request(), json = (o, status = 200) => r.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(o) }).catch(() => {});
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    try {
      if (q.url().endsWith('/models')) return json({ data: [{ id: 'm' }, { id: 'whisper-1' }] });
      if (q.url().includes('transcriptions')) return json({ text: await m.stt() });
      const body = q.postDataJSON(), sys = body.messages[0].content, user = body.messages[1].content[0].text;
      const kind = sys.includes('uždavei jam klausimą') ? 'grade' : sys.includes('dar lygiai 3 klausimus') ? 'more' : sys.includes('rašai treniruočių') ? 'gen' : 'eval';
      m.chats.push({ kind, user, sys });
      const out = kind === 'grade' ? await m.grade(user) : kind === 'more' ? { questions: ['P1?', 'P2?', 'P3?'] } : kind === 'gen' ? await m.gen() : evaluation();
      return json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(out) } }] });
    } catch (e) { return json({ error: { message: String(e) } }, 500); }
  });
  await p.goto(U);
  await p.evaluate((d) => localStorage.setItem('lt-kalbejimas', JSON.stringify(d)), {
    version: 1, texts: texts || [{ id: 't1', title: 'Meilės spalvos', author: 'Ieva Testė (išgalvotas autorius, AI tekstas)', text: TEXT, createdAt: 1, notes: {} }],
    attempts, settings: { apiKey: 'nexos-k', provider: 'nexos', model: 'm', targetMinSec: 120, targetMaxSec: 180, prepSec: 1500, ...settings },
  });
  await p.reload();
  m.btn = (name) => p.getByRole('button', { name, exact: true });
  m.go = async (hash) => { await p.goto(U + hash); await p.waitForTimeout(100); };
  m.data = () => p.evaluate(() => JSON.parse(localStorage.getItem('lt-kalbejimas')));
  m.see = (t) => p.getByText(t, { exact: false }).first().waitFor({ timeout: 8000 });
  m.count = (t) => p.getByText(t, { exact: false }).count();
  m.voice = async (ms = 2400) => {
    await p.waitForTimeout(750); await m.btn('Atsakyti balsu').click();
    await m.btn('Baigti atsakymą').waitFor(); await p.waitForTimeout(ms); await m.btn('Baigti atsakymą').click();
  };
  m.type = async (t) => { await p.waitForTimeout(750); await p.getByText('Atsakyti raštu').click(); await p.fill('#q-answer', t); await m.btn('Toliau').click(); };
  m.dunno = async () => { await p.waitForTimeout(750); await m.btn('Nežinau – kitas klausimas').click(); };
  m.shot = async (n) => { if (SHOTS) await p.screenshot({ path: join(SHOTS, `${n}.png`) }); };
  return m;
}
const attempt = (o = {}) => ({ id: 'a1', textId: 't1', createdAt: 1000, durationSec: 130, transcript: 'mano kalba', evaluation: evaluation(), ...o });
const deferred = () => { let ok; const pr = new Promise((r) => { ok = r; }); return { pr, ok }; };

const scenarios = {
  async full(b) { // kalba → 3 atsakymai balsu be laukimo → peržiūra → vertinimas → dar kartą → dar 3
    const m = await open(b), { p } = m;
    await m.go('#/t/t1'); await p.getByRole('button', { name: /Pradėti pasiruošimą/ }).click(); await p.locator('.prepbar').waitFor();
    await m.go('#/t/t1/kalbeti'); m.stt = async () => 'Tai straipsnis apie meilę ir jis man labai patiko nes tema aktuali.';
    await m.btn('Pradėti').click(); await m.btn('Baigti').waitFor(); await p.waitForTimeout(1200); await m.btn('Baigti').click();
    await p.waitForFunction(() => document.querySelector('#transcript')?.value.includes('patiko'));
    await m.btn('Vertinti').click(); await m.see('Klausimas 1 iš 3');
    assert.equal(await p.evaluate(() => sessionStorage.getItem('kalbejimas-pasiruosimas')), null, 'laikmatis išvalytas');
    const slow = deferred(); m.stt = () => slow.pr;
    await m.shot('1-klausimas'); await m.voice(); await m.see('Klausimas 2 iš 3');
    await m.voice(); await m.see('Klausimas 3 iš 3'); await m.voice(); await m.see('Tavo atsakymai');
    assert.equal(await m.count('Svarbiausia pataisyti'), 0, 'vertinimas paslėptas');
    assert.ok(await m.btn('Vertinti atsakymus').isDisabled(), 'laukiama teksto');
    await m.btn('Įrašyti ranka').first().click(); await p.fill('#ans-0', 'Rankinis atsakymas čia.');
    slow.ok('Iš įrašo gautas tekstas.'); await p.waitForFunction(() => document.querySelector('#ans-2')?.value.includes('Iš įrašo'));
    assert.equal(await p.inputValue('#ans-0'), 'Rankinis atsakymas čia.', 'ranka įvestas neperrašytas');
    const hint = m.prompts.at(-1);
    assert.ok(hint.endsWith('K3?') && hint.includes('Erichas') && hint.length <= 500 && !hint.includes('išgalvotas'), hint);
    await m.shot('2-perziura');
    m.grade = async (u) => fb(u.includes('K2?') ? 'silpnai' : 'gerai');
    await m.btn('Vertinti atsakymus').click(); await m.see('Svarbiausia pataisyti');
    assert.equal(m.chats.filter((c) => c.kind === 'grade').length, 3); assert.ok(m.chats.at(-1).user.includes('<stenograma>'));
    assert.deepEqual((await m.data()).attempts[0].qa.map((e) => e.feedback.status), ['gerai', 'silpnai', 'gerai']);
    m.grade = async () => fb('gerai');
    await m.btn('Atsakyti dar kartą').click(); await m.see('Atsakyk dar kartą'); await m.type('Dabar atsakau daug geriau ir su pavyzdžiu.');
    await m.btn('Vertinti atsakymus').click(); await m.see('Ankstesni atsakymai (1)');
    assert.equal(await m.btn('Atsakyti dar kartą').count(), 0); await m.shot('3-dar-karta');
    await m.btn('Dar 3 klausimai').click(); await m.see('P1?'); await m.type('Atsakymas į papildomą klausimą.');
    await p.waitForTimeout(750); await m.btn('Užteks – vertinti, ką atsakiau').click(); await m.btn('Vertinti atsakymus').click();
    await m.btn('Atsakyti į likusius klausimus (2)').waitFor(); assert.equal(await m.btn('Dar 3 klausimai').count(), 0);
    const asked = m.chats.find((c) => c.kind === 'more').user; assert.ok(asked.includes('- K1?'));
    await m.go('#/istorija'); assert.equal(await m.count('Laukia atsakymų'), 0);
    return m;
  },
  async failures(b) { // nepavyksta tekstas ir vertinimas; perkrovimas vidury
    const m = await open(b, { attempts: [attempt()] }), { p } = m;
    m.stt = async () => { throw 1; };
    await m.go('#/a/a1'); await m.voice(); await m.see('Klausimas 2 iš 3'); await m.dunno(); await m.see('Klausimas 3 iš 3');
    await p.reload(); await m.see('Klausimas 3 iš 3'); await m.dunno(); await m.see('Tavo atsakymai'); await m.see('Įrašo teksto nėra');
    m.dismiss = true; await m.btn('Vertinti atsakymus').click(); assert.match(m.dialog, /be teksto/); m.dismiss = false;
    await p.fill('#ans-0', 'Įrašau ranka savo atsakymą.');
    m.grade = async () => { throw 1; };
    await m.btn('Vertinti atsakymus').click(); await m.see('gali bandyti dar kartą'); assert.equal(await m.count('Svarbiausia pataisyti'), 0);
    await m.btn('Praleisti ir rodyti vertinimą').click(); await m.see('neįvertinta');
    m.grade = async () => fb('gerai'); await m.btn('Vertinti atsakymus').click(); await m.btn('Vertinti atsakymus').click(); await m.see('✓ gerai');
    return m;
  },
  async sttRetry(b) {
    const m = await open(b, { attempts: [attempt({ evaluation: evaluation({ questions: ['K1?'] }) })] });
    m.stt = async () => { throw 1; };
    await m.go('#/a/a1'); await m.voice(); await m.btn('Bandyti dar kartą').waitFor();
    m.stt = async () => 'Antras kartas pavyko.'; await m.btn('Bandyti dar kartą').click();
    await m.p.waitForFunction(() => document.querySelector('#ans-0')?.value.includes('Antras'));
    return m;
  },
  async mic(b) { // dvigubas bakstelėjimas; išėjimas, kol mikrofonas jungiasi
    const m = await open(b, { attempts: [attempt()] }), { p } = m;
    await p.addInitScript(() => {
      const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__tracks = [];
      navigator.mediaDevices.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, window.__delay || 0)); const s = await g(c); window.__tracks.push(...s.getTracks()); return s; };
    });
    await m.go('#/a/a1'); await p.reload(); await p.waitForTimeout(750);
    await m.btn('Atsakyti balsu').click(); await m.btn('Baigti atsakymą').click(); await p.waitForTimeout(300);
    assert.equal(await m.btn('Baigti atsakymą').count(), 1, 'greitas antras bakstelėjimas ignoruotas');
    assert.ok(await m.btn('Nežinau – kitas klausimas').isDisabled());
    await p.waitForTimeout(600); await m.btn('Baigti atsakymą').click(); await m.see('Įrašas per trumpas');
    await p.evaluate(() => { window.__delay = 800; }); await m.btn('Atsakyti balsu').click(); await m.go('#/istorija'); await p.waitForTimeout(1200);
    assert.ok(await p.evaluate(() => window.__tracks.every((t) => t.readyState === 'ended')), 'mikrofonas paleistas');
    await m.go('#/t/t1/kalbeti'); await m.btn('Pradėti').click(); await m.go('#/istorija'); await p.waitForTimeout(1200);
    assert.ok(await p.evaluate(() => window.__tracks.every((t) => t.readyState === 'ended')), 'mikrofonas paleistas (kalba)');
    await m.go('#/t/t1/kalbeti'); await m.btn('Pradėti').waitFor();
    return m;
  },
  async legacy(b) { // seno formato bandymai
    const old = (q, status) => ({ question: q, answer: 'Senas atsakymas', feedback: fb(status) });
    const m = await open(b, { attempts: [
      attempt({ id: 'done', qa: [old('K1?', 'gerai'), old('K2?', 'silpnai'), old('K3?', 'gerai')] }),
      attempt({ id: 'skip', qa: [old('K1?', 'silpnai')], revealed: true }),
      attempt({ id: 'part', qa: [old('K1?', 'gerai')] }),
      attempt({ id: 'noq', evaluation: evaluation({ questions: undefined }) })] });
    await m.go('#/a/done'); await m.see('Svarbiausia pataisyti'); await m.btn('Dar 3 klausimai').waitFor();
    await m.go('#/a/done/klausimai'); await m.see('Svarbiausia pataisyti');
    await m.go('#/a/part'); await m.see('Klausimas 2 iš 3');
    await m.go('#/a/noq'); await m.btn('Užduoti 3 klausimus').waitFor();
    await m.go('#/a/skip'); await m.btn('Atsakyti į likusius klausimus (2)').waitFor(); await m.btn('Atsakyti dar kartą').click();
    await m.see('Atsakyk dar kartą'); await m.type('Naujas mano atsakymas.'); await m.btn('Vertinti atsakymus').click();
    await m.btn('Atsakyti į likusius klausimus (2)').waitFor();
    assert.deepEqual((await m.data()).attempts[1].qa.map((e) => e.question), ['K1?', 'K2?', 'K3?', 'K1?']);
    await m.go('#/a/part'); await m.p.waitForTimeout(750); await m.btn('Praleisti klausimus').click(); await m.see('Svarbiausia pataisyti');
    return m;
  },
  async goal(b) {
    const texts = [1, 2].map((n) => ({ id: `t${n}`, title: `Tekstas ${n}`, author: 'A', text: TEXT, createdAt: n, notes: {} }));
    const all = evaluation({ quoted: true, steps: IDS.map((id) => ({ id, status: 'yra', evidence: '', advice: '' })) });
    const empty = evaluation({ steps: IDS.map((id) => ({ id, status: 'truksta', evidence: '', advice: '' })), questions: [] });
    const m = await open(b, { texts, attempts: [attempt({ id: 'hidden', evaluation: evaluation({ topFix: 'SLAPTA' }) }), attempt({ id: 'empty', evaluation: empty }), attempt({ revealed: true })] });
    await m.go('#/t/t1/kalbeti'); await m.see('Pacituok autorę.'); assert.equal(await m.count('SLAPTA'), 0); await m.shot('4-tikslas');
    await m.go('#/t/t1'); await m.btn('Planas').click(); await m.see('Pacituok autorę.');
    await m.go('#/t/t2/kalbeti'); await m.see('Praeitą kartą trūko: Citata iš teksto; Autoriaus požiūris ir problema.');
    const n = await open(b, { attempts: [attempt({ revealed: true, evaluation: all })] });
    await n.go('#/t/t1/kalbeti'); await n.btn('Pradėti').waitFor(); assert.equal(await n.count('Šįkart svarbiausia'), 0);
    return m;
  },
};

const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let bad = 0;
for (const [name, fn] of Object.entries(scenarios)) {
  if (only && only !== 'all' && only !== name) continue;
  try { const m = await fn(b); assert.deepEqual(m.errs, []); console.log('ok  ', name); }
  catch (e) { bad += 1; console.log('FAIL', name, '\n', String(e.stack).slice(0, 1200)); }
}
await b.close(); srv.close(); process.exit(bad ? 1 : 0);
