const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const app = read('app.js').split('init().catch(')[0];
const plans = read('plans.js');
const plan = JSON.parse(read('plan.json'));
const key = 'vshape.training.1';

function fixture({ online = false, locks = true } = {}) {
  let raw = JSON.stringify({ plan, active: null, history: [] }), queue = Promise.resolve();
  const storage = {
    getItem: name => name === key ? raw : null,
    setItem(name, value) { assert.equal(name, key); raw = value; }
  };
  const navigator = locks ? { locks: { request(name, callback) {
    assert.equal(name, key);
    const result = queue.then(callback);
    queue = result.catch(() => {});
    return result;
  } } } : {};
  function tab() {
    const listeners = {};
    let exported;
    const elements = new Map();
    const el = { classList: { add() {}, toggle() {} }, replaceChildren() {}, setAttribute() {} };
    const view = { dataset: {}, addEventListener(type, cb) { listeners[type] = cb; }, contains: () => false, querySelector: () => ({ ...el, scrollTop: 0 }) };
    function byId(id) {
      if (!elements.has(id)) elements.set(id, id === 'view' ? view : { ...el, valueAsNumber: 6, reportValidity: () => true });
      return elements.get(id);
    }
    const document = { getElementById: byId, querySelector: () => null, createTextNode: x => x, createElement: () => ({ click() {} }) };
    const context = vm.createContext({ document, localStorage: storage, navigator, fetch: async () => {
      if (!online) throw Error('offline');
      return { ok: true, json: async () => structuredClone(plan) };
    }, structuredClone, setTimeout: () => 0, clearTimeout() {}, confirm: () => true, Blob,
    URL: { createObjectURL(blob) { exported = blob; return 'blob:backup'; }, revokeObjectURL() {} } });
    vm.runInContext(plans + '\n' + app, context);
    return {
      init: () => vm.runInContext('init()', context),
      click: action => listeners.click({ target: { closest: s => s === '[data-action]' ? { dataset: { action } } : null } }),
      draft: async value => {
        byId('reps').value = value;
        listeners.input({ target: { closest: s => s === '#entry' } });
        await queue;
      },
      restore: data => listeners.change({ target: { id: 'backup', files: [{ text: async () => JSON.stringify({ schema: 1, data }) }] } }),
      exported: async () => JSON.parse(await exported.text()).data,
      notice: () => byId('notice').textContent,
      html: () => view.innerHTML
    };
  }
  return { tab, saved: () => JSON.parse(raw) };
}

async function finish(tab) {
  await tab.click('start-0');
  await tab.click('save-set');
  await tab.click('early');
}

test('a stale start or restore cannot overwrite a finished workout; stale export reads the latest journal', async () => {
  const { tab, saved } = fixture();
  const a = tab(), b = tab();
  await Promise.all([a.init(), b.init()]);
  const old = saved();
  await finish(a);
  await b.click('start-0');
  assert.match(b.notice(), /данные изменились/);
  await b.restore(old);
  assert.match(b.notice(), /данные изменились/);
  await b.click('export');
  assert.equal((await b.exported()).history.length, 1);
  assert.equal(saved().history.length, 1);
  const c = tab();
  await c.init();
  await c.click('start-1');
  assert.equal(saved().history.length, 1);
  assert.ok(saved().active);
});

test('same-time edits sharing the lock allow only one tab to write from that version', async () => {
  const { tab, saved } = fixture();
  const a = tab(), b = tab();
  await Promise.all([a.init(), b.init()]);
  await Promise.all([a.click('start-0'), b.click('start-1')]);
  assert.match(b.notice(), /данные изменились/);
  assert.equal(saved().active.day.id, plan.days[0].id);
});

test('offline start, draft, record, undo, finish and backup still work', async () => {
  const { tab, saved } = fixture();
  const a = tab();
  await a.init();
  await a.click('start-0');
  await a.draft('7');
  assert.equal(saved().active.draft.reps, '7');
  await a.click('save-set');
  assert.equal(saved().active.log.length, 1);
  assert.match(a.html(), /Подход 1 из 4 записан/);
  await a.click('undo');
  assert.equal(saved().active.log.length, 0);
  await a.click('save-set');
  await a.click('early');
  assert.equal(saved().active, null);
  await a.click('export');
  const backup = await a.exported();
  assert.equal(backup.history.length, 1);
  await a.click('clear-history');
  assert.equal(saved().history.length, 0);
  await a.restore(backup);
  assert.equal(saved().history.length, 1);
});

test('sequential stale writes are also blocked when Web Locks are unavailable', async () => {
  const { tab, saved } = fixture({ locks: false });
  const a = tab(), b = tab();
  await Promise.all([a.init(), b.init()]);
  await finish(a);
  await b.click('start-0');
  assert.match(b.notice(), /данные изменились/);
  assert.equal(saved().history.length, 1);
});
