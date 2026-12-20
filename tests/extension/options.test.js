import assert from 'node:assert/strict';
import test from 'node:test';

test('FXTwitter setting defaults on and persists across options reloads', async () => {
  const store = {};
  let fail = false;
  globalThis.chrome = { storage: { local: {
    setAccessLevel: async () => {},
    get: async () => ({ ...store }),
    set: async values => { if (fail) throw new Error('Storage failed'); Object.assign(store, values); },
  } } };
  const element = () => ({ disabled: true, dataset: {}, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; } });
  async function open(version) {
    const fields = { '#portal': element(), '#key': element(), '[type="submit"]': element(), '#disconnect': element(), '#status': element(), '#useFxTwitter': element() };
    const form = element();
    form.elements = Object.values(fields);
    globalThis.document = { querySelector: selector => selector === 'form' ? form : fields[selector] };
    await import('../../extension/options.js?' + version);
    await new Promise(setImmediate);
    return fields;
  }
  let fields = await open('first');
  assert.equal(fields['#useFxTwitter'].checked, true);
  assert.equal(fields['#useFxTwitter'].disabled, false);
  fields['#useFxTwitter'].checked = false;
  fields['#useFxTwitter'].handlers.change();
  await new Promise(setImmediate);
  assert.equal(store.useFxTwitter, false);
  fields = await open('second');
  assert.equal(fields['#useFxTwitter'].checked, false);
  fields['#useFxTwitter'].checked = true;
  fields['#useFxTwitter'].handlers.change();
  await new Promise(setImmediate);
  assert.equal(store.useFxTwitter, true);
  fields = await open('third');
  assert.equal(fields['#useFxTwitter'].checked, true);
  fail = true;
  fields['#useFxTwitter'].checked = false;
  fields['#useFxTwitter'].handlers.change();
  await new Promise(setImmediate);
  assert.equal(fields['#useFxTwitter'].checked, true);
  assert.equal(store.useFxTwitter, true);
  assert.equal(fields['#status'].textContent, 'Storage failed');
});
