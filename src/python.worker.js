import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const PYODIDE_INDEX = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
const INPUT_STATE_EMPTY = 0;
const INPUT_STATE_READY = 1;
const INPUT_STATE_EOF = 2;

let pyodide;
let stdinControl;
let stdinBytes;
let interruptView;

function send(type, extra = {}) {
  self.postMessage({ type, ...extra });
}

function createStdinHandler() {
  return {
    read(targetBuffer) {
      send('stdin-request');
      while (true) {
        const state = Atomics.load(stdinControl, 0);
        if (state === INPUT_STATE_EOF) {
          Atomics.store(stdinControl, 0, INPUT_STATE_EMPTY);
          return 0;
        }
        if (state === INPUT_STATE_READY) {
          const totalLength = Atomics.load(stdinControl, 1);
          const offset = Atomics.load(stdinControl, 2);
          const count = Math.min(targetBuffer.length, totalLength - offset);
          if (count <= 0) {
            Atomics.store(stdinControl, 0, INPUT_STATE_EMPTY);
            return 0;
          }
          targetBuffer.set(stdinBytes.subarray(offset, offset + count));
          const nextOffset = offset + count;
          Atomics.store(stdinControl, 2, nextOffset);
          if (nextOffset >= totalLength) {
            Atomics.store(stdinControl, 0, INPUT_STATE_EMPTY);
          }
          return count;
        }
        Atomics.wait(stdinControl, 0, INPUT_STATE_EMPTY, 250);
        if (pyodide) pyodide.checkInterrupt();
      }
    }
  };
}

async function initialize(message) {
  stdinControl = new Int32Array(message.stdinBuffer, 0, 3);
  stdinBytes = new Uint8Array(message.stdinBuffer, 12);
  interruptView = new Int32Array(message.interruptBuffer);

  try {
    send('status', { message: 'تحميل محرك Python لأول مرة…' });
    pyodide = await loadPyodide({ indexURL: PYODIDE_INDEX });
    pyodide.setInterruptBuffer(interruptView);
    pyodide.setStdin(createStdinHandler());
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
    Atomics.store(interruptView, 0, 0);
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
    send('finished', { error: error?.message || String(error) });
  }
}

self.addEventListener('message', async (event) => {
  const message = event.data;
  if (message.type === 'init') {
    await initialize(message);
  } else if (message.type === 'run') {
    await runPython(message.code);
  }
});
