const PYODIDE_MODULE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';
const PYODIDE_INDEX = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

let pyodide;
let nextInputRequestId = 1;
const pendingInputs = new Map();

function describeError(error) {
  if (error == null) return 'No error details were provided by the browser.';
  if (typeof error === 'string') return error;
  const parts = [];
  if (error.name) parts.push(`Name: ${error.name}`);
  if (error.message) parts.push(`Message: ${error.message}`);
  if (error.stack) parts.push(`Stack: ${error.stack}`);
  if (error.cause) {
    const cause = error.cause;
    parts.push(`Cause: ${cause?.message || String(cause)}`);
  }
  return parts.join('\n') || String(error);
}

function send(type, extra = {}) {
  self.postMessage({ type, ...extra });
}

// Report worker-level failures where possible instead of leaving the UI with
// only a generic ErrorEvent from the main thread.
self.addEventListener('error', (event) => {
  event.preventDefault?.();
  send('fatal', {
    message: `Worker error${event.filename ? ` in ${event.filename}` : ''}${event.lineno ? ` at line ${event.lineno}` : ''}${event.colno ? `, column ${event.colno}` : ''}: ${event.message || 'The browser did not expose the underlying error.'}`
  });
});

self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault?.();
  send('fatal', {
    message: `Unhandled worker promise rejection:\n${describeError(event.reason)}`
  });
});

function requestInput() {
  return new Promise((resolve) => {
    const requestId = nextInputRequestId++;
    pendingInputs.set(requestId, resolve);
    send('stdin-request', { requestId });
  });
}

// Expose a Promise-returning function to Python's `js` module.
self.byteRequestInput = requestInput;

async function initialize() {
  try {
    send('status', { message: 'فحص دعم JSPI في محرك المتصفح…' });

    const hasJSPI =
      typeof WebAssembly.promising === 'function' &&
      typeof WebAssembly.Suspending === 'function';

    if (!hasJSPI) {
      throw new Error(
        'هذا المتصفح لا يوفّر WebAssembly JSPI داخل Web Worker. ' +
        `WebAssembly.promising: ${typeof WebAssembly.promising}; ` +
        `WebAssembly.Suspending: ${typeof WebAssembly.Suspending}.`
      );
    }

    send('status', { message: 'تحميل مكتبة Pyodide من CDN…' });

    // Dynamic import lets us catch CDN, CORS, MIME, and module-load failures
    // and send their actual details to the page instead of a generic Worker error.
    const pyodideModule = await import(/* @vite-ignore */ PYODIDE_MODULE_URL);
    if (typeof pyodideModule.loadPyodide !== 'function') {
      throw new Error('تم تحميل وحدة Pyodide، لكن loadPyodide غير متاحة في الملف المستورد.');
    }

    send('status', { message: 'تهيئة بيئة Python…' });
    pyodide = await pyodideModule.loadPyodide({ indexURL: PYODIDE_INDEX });

    pyodide.setStdout({
      batched(message) {
        send('output', { stream: 'stdout', text: `${message}\n` });
      }
    });

    pyodide.setStderr({
      batched(message) {
        send('output', { stream: 'stderr', text: `${message}\n` });
      }
    });

    pyodide.runPython(`
import builtins
from js import byteRequestInput
from pyodide.ffi import run_sync

def _byte_input(prompt=""):
    if prompt:
        print(prompt, end="", flush=True)
    value = run_sync(byteRequestInput())
    if value is None:
        raise EOFError("Input was cancelled")
    return str(value)

builtins.input = _byte_input
`);

    send('ready');
  } catch (error) {
    send('fatal', { message: describeError(error) });
  }
}

async function runPython(code) {
  if (!pyodide) {
    send('fatal', { message: 'محرك Python لم يكتمل تحميله بعد.' });
    return;
  }

  try {
    await pyodide.loadPackagesFromImports(code);
    const globalsFactory = pyodide.globals.get('dict');
    const globals = globalsFactory();

    try {
      await pyodide.runPythonAsync(code, { globals });
    } finally {
      globals.destroy();
    }

    send('finished');
  } catch (error) {
    send('finished', { error: describeError(error) });
  }
}

self.addEventListener('message', async (event) => {
  const message = event.data;

  if (message.type === 'init') {
    await initialize();
    return;
  }

  if (message.type === 'stdin-response') {
    const resolve = pendingInputs.get(message.requestId);
    if (resolve) {
      pendingInputs.delete(message.requestId);
      resolve(String(message.value ?? ''));
    }
    return;
  }

  if (message.type === 'run') {
    await runPython(message.code);
  }
});
