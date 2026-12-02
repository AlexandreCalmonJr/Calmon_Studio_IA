import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DEFAULT_SIDECAR_URL,
  getRegisteredSidecarStatus,
  getRegisteredSidecarSupervisor,
  isSidecarAutostartEnabled,
  nextRestartDelay,
  parseSidecarPort,
  registerSidecarStatusSource,
  registerSidecarSupervisor,
  resolvePythonBinary,
  resolveSidecarEntry,
} from './pythonSidecarSupervisor.ts';

test('parseSidecarPort lê a porta da URL e cai no fallback', () => {
  assert.equal(parseSidecarPort('http://127.0.0.1:8001'), 8001);
  assert.equal(parseSidecarPort('http://localhost:9000/'), 9000);
  assert.equal(parseSidecarPort('http://127.0.0.1'), 8001);
  assert.equal(parseSidecarPort('url-invalida', 8123), 8123);
  assert.equal(DEFAULT_SIDECAR_URL, 'http://127.0.0.1:8001');
});

test('isSidecarAutostartEnabled respeita CALMON_ENABLE_PYTHON_WORKER', () => {
  assert.equal(isSidecarAutostartEnabled({}), true);
  assert.equal(isSidecarAutostartEnabled({ CALMON_ENABLE_PYTHON_WORKER: '1' }), true);
  assert.equal(isSidecarAutostartEnabled({ CALMON_ENABLE_PYTHON_WORKER: '0' }), false);
});

test('nextRestartDelay aplica backoff e satura no último degrau', () => {
  assert.equal(nextRestartDelay(0), 1000);
  assert.equal(nextRestartDelay(1), 5000);
  assert.equal(nextRestartDelay(2), 15000);
  assert.equal(nextRestartDelay(3), 60000);
  assert.equal(nextRestartDelay(99), 60000);
  assert.equal(nextRestartDelay(-5), 1000);
});

test('resolveSidecarEntry prefere o worker completo e aceita o sidecar leve', () => {
  const root = 'C:/repo';
  const workerFile = path.join(root, 'services', 'python-worker', 'app', 'main.py');
  const lightFile = path.join(root, 'server', 'python_sidecar', 'main.py');
  const entryWorker = resolveSidecarEntry(root, (candidate) => candidate === workerFile);
  assert.ok(entryWorker);
  assert.equal(entryWorker?.module, 'app.main:app');

  const entryLight = resolveSidecarEntry(root, (candidate) => candidate === lightFile);
  assert.ok(entryLight);
  assert.equal(entryLight?.module, 'server.python_sidecar.main:app');

  assert.equal(resolveSidecarEntry(root, () => false), null);
});

test('resolvePythonBinary usa PYTHON_BIN, depois venv, depois PATH', () => {
  const root = 'C:/repo';
  assert.equal(resolvePythonBinary(root, 'win32', { PYTHON_BIN: 'C:/py/python.exe' }, () => true), 'C:/py/python.exe');

  const venv = resolvePythonBinary(root, 'win32', {}, (candidate) => candidate.endsWith('python.exe'));
  assert.ok(venv.endsWith('python.exe'));

  assert.equal(resolvePythonBinary(root, 'win32', {}, () => false), 'python');
  assert.equal(resolvePythonBinary(root, 'linux', {}, () => false), 'python3');
});

test('registerSidecarStatusSource expõe o estado e falha de forma segura', () => {
  registerSidecarStatusSource(() => ({
    state: 'running',
    url: 'http://127.0.0.1:8001',
    pid: 123,
    restarts: 1,
    lastError: null,
  }));
  assert.equal(getRegisteredSidecarStatus()?.state, 'running');
  assert.equal(getRegisteredSidecarStatus()?.pid, 123);

  registerSidecarStatusSource(() => {
    throw new Error('fonte quebrada');
  });
  assert.equal(getRegisteredSidecarStatus(), null);

  registerSidecarStatusSource(null);
  assert.equal(getRegisteredSidecarStatus(), null);
});

test('registerSidecarSupervisor expõe start/stop para as rotas HTTP', async () => {
  const fake = {
    status: () => ({
      state: 'stopped' as const,
      url: 'http://127.0.0.1:8001',
      pid: null,
      restarts: 0,
      lastError: null,
    }),
    start: async () => true,
    stop: async () => {},
  };
  registerSidecarSupervisor(fake);
  assert.equal(getRegisteredSidecarSupervisor(), fake);
  assert.equal(await getRegisteredSidecarSupervisor()?.start(), true);

  registerSidecarSupervisor(null);
  assert.equal(getRegisteredSidecarSupervisor(), null);
});
