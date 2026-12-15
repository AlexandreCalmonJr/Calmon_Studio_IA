import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DEFAULT_SIDECAR_URL,
  getRegisteredSidecarStatus,
  getRegisteredSidecarSupervisor,
  isSidecarAutostartEnabled,
  nextRestartDelay,
  normalizeRuntimePath,
  parseSidecarPort,
  registerSidecarStatusSource,
  registerSidecarSupervisor,
  resolvePythonBinary,
  resolvePythonRuntime,
  resolveSidecarEntry,
} from './pythonSidecarSupervisor.ts';

/** Filesystem fake: compara caminhos já normalizados pela plataforma simulada. */
function fakeFiles(platform: 'win32' | 'linux', files: string[]): (candidate: string) => boolean {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const known = new Set(files.map((file) => pathImpl.normalize(file)));
  return (candidate) => known.has(pathImpl.normalize(candidate));
}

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

test('resolvePythonRuntime segue CALMON_PYTHON_HOME → PYTHON_BIN → .venv → PATH', () => {
  const root = 'C:/repo';
  const home = 'C:/Users/test';
  const calmonHome = 'C:/Users/test/AppData/Local/Calmon Studio/python';
  const calmonPython = path.win32.join(calmonHome, 'Scripts', 'python.exe');
  const pyBin = path.win32.join('C:/py/bin', 'python.exe');
  const venvPython = path.win32.join(root, '.venv', 'Scripts', 'python.exe');
  const pathPython = path.win32.join('C:/Windows/py', 'python.exe');
  const env = { CALMON_PYTHON_HOME: calmonHome, PYTHON_BIN: pyBin, PATH: 'C:/Windows/py' };

  const resolve = (files: string[], overrideEnv: NodeJS.ProcessEnv = env) =>
    resolvePythonRuntime(root, {
      platform: 'win32',
      env: overrideEnv,
      pathExists: fakeFiles('win32', files),
      homeDir: home,
    });

  assert.deepEqual(resolve([calmonPython, pyBin, venvPython, pathPython]), {
    binary: calmonPython,
    source: 'calmon-python-home',
  });
  assert.deepEqual(resolve([pyBin, venvPython, pathPython]), { binary: pyBin, source: 'python-bin' });
  assert.deepEqual(resolve([venvPython, pathPython], { PATH: 'C:/Windows/py' }), {
    binary: venvPython,
    source: 'app-venv',
  });
  assert.deepEqual(resolve([pathPython], { PATH: 'C:/Windows/py' }), {
    binary: pathPython,
    source: 'path',
  });
});

test('CALMON_PYTHON_HOME inválido cai para o próximo candidato (fallback do ADR)', () => {
  const result = resolvePythonRuntime('C:/repo', {
    platform: 'win32',
    env: { CALMON_PYTHON_HOME: 'C:/missing', PYTHON_BIN: 'C:/py/python.exe' },
    pathExists: () => false,
  });
  assert.equal(result.source, 'python-bin');
  assert.equal(result.binary, path.win32.normalize('C:/py/python.exe'));
});

test('resolvePythonRuntime usa bin/python3 no POSIX e expande ~', () => {
  const home = '/home/user';
  const expected = path.posix.join(home, '.calmon', 'python', 'bin', 'python3');
  const result = resolvePythonRuntime('/repo', {
    platform: 'linux',
    env: { CALMON_PYTHON_HOME: '~/.calmon/python' },
    pathExists: (candidate) => candidate === expected,
    homeDir: home,
  });
  assert.deepEqual(result, { binary: expected, source: 'calmon-python-home' });
});

test('normalizeRuntimePath expande ~ e resolve caminhos relativos', () => {
  assert.equal(
    normalizeRuntimePath('~/python', { platform: 'win32', homeDir: 'C:/Users/test', cwd: 'C:/repo' }),
    path.win32.normalize('C:/Users/test/python')
  );
  assert.equal(
    normalizeRuntimePath('runtime/python', { platform: 'linux', homeDir: '/home/u', cwd: '/repo' }),
    '/repo/runtime/python'
  );
  assert.equal(normalizeRuntimePath('/abs/../abs/python3', { platform: 'linux' }), '/abs/python3');
});

test('PYTHON_BIN comando puro é preservado; caminho com ~ é normalizado', () => {
  assert.equal(resolvePythonBinary('C:/repo', 'win32', { PYTHON_BIN: 'python' }, () => false), 'python');
  const result = resolvePythonRuntime('C:/repo', {
    platform: 'win32',
    env: { PYTHON_BIN: '~/venv/Scripts/python.exe' },
    pathExists: () => false,
    homeDir: 'C:/Users/test',
  });
  assert.equal(result.binary, path.win32.normalize('C:/Users/test/venv/Scripts/python.exe'));
  assert.equal(result.source, 'python-bin');
});

test('resolvePythonRuntime lê PATH/Path e ignora entradas vazias', () => {
  const expected = path.win32.join('C:/tools/py', 'python.exe');
  const result = resolvePythonRuntime('C:/repo', {
    platform: 'win32',
    env: { Path: ';;C:/tools/py;' },
    pathExists: (candidate) => candidate === expected,
  });
  assert.deepEqual(result, { binary: expected, source: 'path' });
});

test('resolvePythonRuntime no POSIX prefere python3 no PATH', () => {
  const result = resolvePythonRuntime('/repo', {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    pathExists: (candidate) => candidate === '/usr/bin/python3' || candidate === '/usr/bin/python',
  });
  assert.equal(result.binary, '/usr/bin/python3');
});

test('resolvePythonRuntime falha com erro claro quando nada existe', () => {
  assert.throws(
    () => resolvePythonRuntime('C:/repo', { platform: 'win32', env: {}, pathExists: () => false }),
    /Runtime Python não encontrado/
  );
  assert.throws(
    () =>
      resolvePythonRuntime('C:/repo', {
        platform: 'win32',
        env: { CALMON_PYTHON_HOME: 'C:/missing' },
        pathExists: () => false,
      }),
    /missing.*Scripts.*python\.exe/i
  );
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
