// Round-1 FIX-PLAN-ROUND1.md Item 3 (audit F-09b, P1): the setup screen must
// not hang forever on "Checking saved instance..." when the native plugin
// call stalls. The plugin get() is raced against a bounded timeout that
// reveals the URL form with a recovery message, and the whole init chain is
// wrapped so no unexpected error can strand the spinner. Harness mirrors
// tests/android-first-run.test.js (vm + FakeElement, no jsdom).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function firstRunScript() {
  const html = read('web/public/index.html');
  const match = html.match(/<script>\s*([\s\S]*?)\s*<\/script>\s*<\/body>/);
  assert.ok(match, 'missing Android first-run script');
  return match[1];
}

class FakeElement {
  constructor(id) {
    this.id = id;
    this.attributes = new Map();
    this.hidden = false;
    this.listeners = new Map();
    this.textContent = '';
    this.value = '';
    this.focused = false;
    this.disabled = false;
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  focus() {
    this.focused = true;
  }

  getAttribute(name) {
    return this.attributes.get(name) || null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
}

// getPlugin: () => object with a get() method, or null for "no plugin".
async function loadSetupPage(getPlugin) {
  const elements = {
    server_url_setup: new FakeElement('server_url_setup'),
    startup_status: new FakeElement('startup_status'),
    server_url_form: new FakeElement('server_url_form'),
    server_url: new FakeElement('server_url'),
    server_url_error: new FakeElement('server_url_error'),
    server_url_submit: new FakeElement('server_url_submit')
  };
  elements.server_url_form.hidden = true;
  elements.server_url_error.hidden = true;

  const redirects = [];
  const store = new Map();

  const context = {
    URL,
    document: {
      // 'loading' so init() runs only when the test calls it, after it can
      // tune the exposed SETUP_CHECK_TIMEOUT_MS testability hook.
      readyState: 'loading',
      addEventListener() {},
      getElementById(id) {
        return elements[id] || null;
      }
    },
    window: {
      // The setup script races the native get() against window.setTimeout
      setTimeout: setTimeout,
      clearTimeout: clearTimeout,
      localStorage: {
        getItem(key) {
          return store.has(key) ? store.get(key) : null;
        },
        removeItem(key) {
          store.delete(key);
        },
        setItem(key, value) {
          store.set(key, String(value));
        }
      },
      location: {
        replace(url) {
          redirects.push(url);
        }
      }
    }
  };
  const plugin = getPlugin();
  if (plugin) {
    context.window.Capacitor = { Plugins: { CaldaverInstance: plugin } };
  }

  vm.runInNewContext(firstRunScript(), context);
  const setup = context.window.CaldaverAndroidServerSetup;
  assert.ok(setup, 'setup hook object missing');
  assert.equal(typeof setup.SETUP_CHECK_TIMEOUT_MS, 'number', 'timeout must be exposed for testability');
  return { elements, redirects, store, setup, context };
}

async function flushPromises() {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('F-09b: a stalled native get() times out and reveals the recovery form', async () => {
  const page = await loadSetupPage(() => ({
    get() {
      return new Promise(() => {}); // never resolves — the tmp5-tmp8 deadlock
    }
  }));

  // Spinner still up before init; nothing revealed yet
  assert.equal(page.elements.server_url_form.hidden, true);
  assert.equal(page.elements.startup_status.hidden, false);

  page.setup.SETUP_CHECK_TIMEOUT_MS = 50;
  page.setup.init();

  await sleep(250);

  assert.equal(page.elements.server_url_form.hidden, false, 'form must appear after the timeout');
  assert.equal(page.elements.startup_status.hidden, true, 'spinner must be dismissed');
  assert.equal(page.elements.server_url_error.hidden, false);
  assert.notEqual(page.elements.server_url_error.textContent, '');
  assert.match(page.elements.server_url_error.textContent, /saved server|connection/i);
});

test('F-09b: a plugin resolving with no saved URL shows the form immediately', async () => {
  const page = await loadSetupPage(() => ({
    get() {
      return Promise.resolve({ url: '' });
    }
  }));

  page.setup.init();
  await flushPromises();

  assert.equal(page.elements.server_url_form.hidden, false);
  assert.equal(page.elements.startup_status.hidden, true);
  assert.deepEqual(page.redirects, []);
});

test('F-09b: a plugin resolving a saved URL still redirects (happy path guard)', async () => {
  const page = await loadSetupPage(() => ({
    get() {
      return Promise.resolve({ url: 'https://caldaver.example.test/team' });
    }
  }));

  page.setup.init();
  await flushPromises();

  assert.deepEqual(page.redirects, ['https://caldaver.example.test/team']);
  assert.equal(page.elements.server_url_form.hidden, true);
});