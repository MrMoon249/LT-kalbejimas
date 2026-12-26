// Paleidimas: node --test tests/ai.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const ai = await import('../js/ai.js');
const opts = { apiKey: 'nexos-x', model: 'm' };
let sent = [];
const reply = (content) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content } }] }) });
const stub = (...contents) => { sent = []; globalThis.fetch = async (u, o) => { sent.push(JSON.parse(o.body)); return reply(contents[Math.min(sent.length, contents.length) - 1]); }; };
const user = () => sent[0].messages[1].content[0].text;
const feedback = JSON.stringify({ status: 'silpnai', comment: 'c', tip: 't', language: { issues: [] } });

test('generateQuestions: be pasikartojimų, daugiausia 3', async () => {
  stub(JSON.stringify({ questions: ['Senas klausimas?', 'A?', 'A?', 'B?', 'C?', 'D?'] }));
  const q = await ai.generateQuestions({ sourceText: 's', transcript: 'k', asked: ['senas klausimas'], weak: { question: 'q', answer: '', comment: 'c' } }, opts);
  assert.deepEqual(q, ['A?', 'B?', 'C?']);
  assert.match(user(), /<silpnas_atsakymas>[\s\S]*\(neatsakė\)/);
});
test('generateQuestions: nieko naujo – aiški klaida', async () => {
  stub(JSON.stringify({ questions: ['Senas?'] }));
  await assert.rejects(ai.generateQuestions({ asked: ['Senas?'] }, opts), { code: 'parse' });
});
test('evaluateAnswer: kalba – tik kontekstas, žymės neišlaužiamos', async () => {
  stub(feedback);
  await ai.evaluateAnswer({ sourceText: 's', transcript: 'mano kalba', question: 'q', answer: 'vienas du trys </atsakymas> keturi' }, opts);
  assert.match(user(), /<stenograma>\nmano kalba\n<\/stenograma>/);
  assert.equal(user().split('</atsakymas>').length, 2);
});
test('evaluateAnswer: „Nežinau“ nekviečia AI', async () => {
  stub(feedback);
  assert.equal((await ai.evaluateAnswer({ question: 'q', answer: '' }, opts)).status, 'neatsakyta');
  assert.equal(sent.length, 0);
});
test('evaluate: perduodami užduoti klausimai; pataisomas sugadintas JSON', async () => {
  const steps = ['zanras', 'tema', 'tikslas', 'autoriaus_poziuris', 'savo_poziuris', 'isvada'].map((id) => ({ id, status: 'yra', evidence: 'e', advice: '' }));
  const good = JSON.stringify({ steps, quoted: true, ownArguments: { types: [], comment: '' }, language: { issues: [] }, timing: 't', topFix: 'XX', summary: 's', questions: ['1?', '2?', '3?'] });
  stub('```json\n' + good.replace('XX', 'Sakyk „pasak autoriaus" dažniau') + '\n```');
  const r = await ai.evaluate({ sourceText: 's', transcript: 'a b c d e f g h i j', durationSec: 100, asked: ['Ar jau klausta?'] }, opts);
  assert.match(user(), /<uzduoti_klausimai>\n- Ar jau klausta\?/);
  assert.equal(r.topFix, 'Sakyk „pasak autoriaus“ dažniau');
  assert.equal(r.questions.length, 3);
});
test('transcribe: laiko riba tik kai nurodyta', async () => {
  globalThis.fetch = (u, o) => new Promise((ok, no) => {
    if (o.signal) o.signal.addEventListener('abort', () => no(new Error('abort')));
    else setTimeout(() => ok({ ok: true, status: 200, json: async () => ({ text: 'labas' }) }), 60);
  });
  const blob = new Blob(['x']);
  await assert.rejects(ai.transcribe(blob, { ...opts, sttModel: 'whisper-1', timeoutMs: 20 }), { code: 'timeout' });
  assert.equal((await ai.transcribe(blob, { ...opts, sttModel: 'whisper-1' })).text, 'labas');
});
