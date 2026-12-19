import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const PYODIDE_INDEX = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

let pyodide;
let nextInputRequestId = 1;
const pendingInputs = new Map();

function send(type, extra = {}) {
  self.postMessage({ type, ...extra });
}

function requestInput() {
  return new Promise((resolve) => {
    const requestId = nextInputRequestId++;
    pendingInputs.set(requestId, resolve);
    send('stdin-request', { requestId });
  });
}

// Expose a Promise-returning function to Python's `js` module.
// Python's input() wrapper below uses pyodide.ffi.run_sync() to wait for it
// without SharedArrayBuffer or Atomics.
self.byteRequestInput = requestInput;

async function initialize() {
  try {
    send('status', { message: 'تحميل محرك Python لأول مرة…' });

    const hasJSPI =
      typeof WebAssembly.promising === 'function' &&
      typeof WebAssembly.Suspending === 'function';

    if (!hasJSPI) {
      throw new Error(
        'المتصفح لا يدعم WebAssembly JS Promise Integration المطلوبة للإدخال التفاعلي. حدّث Chrome أو Edge إلى إصدار حديث.'
      );
    }

    pyodide = await loadPyodide({ indexURL: PYODIDE_INDEX });

    pyodide.setStdout({
      batched(message) {
        send('output', { stream: 'stdout', text: message });
      }
    });

    pyodide.setStderr({
      batched(message) {
        send('output', { stream: 'stderr', text: message });
      }
    });

    // Keep the normal Python syntax input("...") while bridging the
    // asynchronous UI response through Pyodide's JSPI stack switching.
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
    send('fatal', { message: error?.stack || error?.message || String(error) });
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
      // runPythonAsync is required: run_sync() only works when Python
      // execution was entered through an asynchronous Pyodide call.
      await pyodide.runPythonAsync(code, { globals });
    } finally {
      globals.destroy();
    }

    send('finished');
  } catch (error) {
    send('finished', { error: error?.message || String(error) });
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
