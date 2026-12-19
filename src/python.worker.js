const PYODIDE_MODULE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';
const PYODIDE_INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

let pyodide;
let nextInputRequestId = 1;
const pendingInputs = new Map();

function send(type, extra = {}) {
  self.postMessage({ type, ...extra });
}

function describeError(error) {
  if (error == null) return 'The browser did not provide error details.';
  if (typeof error === 'string') return error;
  const parts = [];
  if (error.name) parts.push(`Name: ${error.name}`);
  if (error.message) parts.push(`Message: ${error.message}`);
  if (error.stack) parts.push(`Stack: ${error.stack}`);
  if (error.cause) parts.push(`Cause: ${error.cause?.message || String(error.cause)}`);
  return parts.join('\n') || String(error);
}

function requestInput(promptText = '') {
  return new Promise((resolve) => {
    const requestId = nextInputRequestId++;
    pendingInputs.set(requestId, resolve);
    send('stdin-request', { requestId, prompt: String(promptText || '') });
  });
}

self.byteRequestInput = requestInput;

async function initialize() {
  const hasJSPI =
    typeof WebAssembly !== 'undefined' &&
    typeof WebAssembly.promising === 'function' &&
    typeof WebAssembly.Suspending === 'function';

  send('capabilities', { jspi: hasJSPI });
  if (!hasJSPI) return;

  try {
    send('status', { message: 'تحميل محرك Python داخل Web Worker…' });
    const pyodideModule = await import(/* @vite-ignore */ PYODIDE_MODULE_URL);
    pyodide = await pyodideModule.loadPyodide({ indexURL: PYODIDE_INDEX_URL });

    pyodide.setStdout({
      write(buffer) {
        send('output', { stream: 'stdout', text: new TextDecoder().decode(buffer) });
        return buffer.length;
      }
    });
    pyodide.setStderr({
      write(buffer) {
        send('output', { stream: 'stderr', text: new TextDecoder().decode(buffer) });
        return buffer.length;
      }
    });

    pyodide.runPython(`
import builtins
from js import byteRequestInput
from pyodide.ffi import run_sync

def _byte_input(prompt=""):
    if prompt:
        print(prompt, end="", flush=True)
    value = run_sync(byteRequestInput(str(prompt)))
    if value is None:
        raise EOFError("تم إلغاء الإدخال")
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
    send('fatal', { message: 'محرك Python لم يكتمل تحميله.' });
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

self.addEventListener('error', (event) => {
  send('fatal', {
    message: `Worker error${event.filename ? ` in ${event.filename}` : ''}: ${event.message || 'Unknown worker error'}`
  });
});

self.addEventListener('unhandledrejection', (event) => {
  send('fatal', { message: `Unhandled worker promise rejection: ${describeError(event.reason)}` });
});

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
      resolve(message.value === null ? null : String(message.value ?? ''));
    }
    return;
  }
  if (message.type === 'run') {
    await runPython(message.code);
  }
});
