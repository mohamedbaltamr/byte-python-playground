import { basicSetup, EditorView } from 'codemirror';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import './style.css';

const PYODIDE_VERSION = '314.0.8';
const PYODIDE_MODULE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.mjs`;
const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const STARTER_CODE = `name = input("What is your name? ")
print("Hello", name)

age = input("How old are you? ")
print("You are", age, "years old.")
`;
const EXECUTION_LIMIT_MS = 10_000;
const INPUT_WAIT_LIMIT_MS = 120_000;
const INPUT_LIMIT_BYTES = 60 * 1024;

const $ = (selector) => document.querySelector(selector);
const terminal = $('#terminal');
const runButton = $('#runBtn');
const stopButton = $('#stopBtn');
const runtimeStatus = $('#runtimeStatus');
const terminalStatus = $('#terminalStatus');
const stdinForm = $('#stdinForm');
const stdinInput = $('#stdinInput');
const stdinLabel = $('#stdinLabel');

let editor;
let worker;
let pyodide;
let engineMode = 'probing'; // probing | worker | main | failed
let isReady = false;
let isRunning = false;
let isStopping = false;
let useWindowJSPI = false;
let currentInputRequestId = null;
let nextInputRequestId = 1;
let executionTimer;
let inputTimer;
let pythonStartGuard;
let pythonStopGuard;
const pendingMainInputs = new Map();

function appendTerminal(text, kind = 'output') {
  if (text === undefined || text === null || text === '') return;
  const line = document.createElement('span');
  line.className = `terminal-line ${kind}`;
  line.textContent = String(text);
  terminal.appendChild(line);
  terminal.scrollTop = terminal.scrollHeight;
}

function appendSystem(text, kind = 'system') {
  appendTerminal(`\n${text}\n`, kind);
}

function setRuntimeState(text, state = 'loading') {
  runtimeStatus.className = `runtime-status ${state}`;
  runtimeStatus.replaceChildren();
  const indicator = document.createElement('i');
  runtimeStatus.append(indicator, document.createTextNode(text));
}

function clearExecutionTimer() {
  window.clearTimeout(executionTimer);
  executionTimer = undefined;
}

function clearInputTimer() {
  window.clearTimeout(inputTimer);
  inputTimer = undefined;
}

function updateButtons() {
  runButton.disabled = !isReady || isRunning;
  // In main-thread fallback mode, Stop can only cancel a pending input.
  const canStop = engineMode === 'worker' || currentInputRequestId !== null;
  stopButton.disabled = !isRunning || !canStop;
}

function setRunning(running) {
  isRunning = running;
  terminalStatus.textContent = running ? 'قيد التشغيل' : (isReady ? 'جاهز' : 'غير جاهز');
  terminalStatus.classList.toggle('busy', running);
  updateButtons();
}

function createEditor() {
  editor = new EditorView({
    doc: STARTER_CODE,
    parent: $('#editor'),
    extensions: [
      basicSetup,
      python(),
      oneDark,
      EditorView.theme({
        '&': { height: '100%', backgroundColor: '#1e1e1e', color: '#d4d4d4' },
        '.cm-scroller': {
          fontFamily: 'Consolas, "Cascadia Code", "Fira Code", monospace',
          fontSize: '15px', lineHeight: '1.75', direction: 'ltr',
          overflowX: 'auto', overflowY: 'auto',
          WebkitOverflowScrolling: 'touch', touchAction: 'pan-x pan-y'
        },
        '.cm-content': { padding: '18px 0', minHeight: '280px', whiteSpace: 'pre' },
        '.cm-line': { whiteSpace: 'pre' },
        '.cm-gutters': { backgroundColor: '#1e1e1e', border: 'none', color: '#858585' },
        '.cm-activeLineGutter': { backgroundColor: '#2a2d2e' },
        '.cm-activeLine': { backgroundColor: '#2a2d2e' },
        '.cm-cursor': { borderLeftColor: '#aeafad' },
        '.cm-selectionBackground': { background: '#264f78 !important' }
      })
    ]
  });
}

function hideInput() {
  stdinForm.hidden = true;
  currentInputRequestId = null;
  clearInputTimer();
  updateButtons();
}

function showInput(requestId, promptText = '') {
  if (!isRunning || currentInputRequestId !== null) return;
  clearExecutionTimer();
  currentInputRequestId = requestId;
  stdinForm.hidden = false;
  stdinLabel.textContent = promptText
    ? `إدخال مطلوب: ${promptText}`
    : 'البرنامج ينتظر إدخالاً منك';
  stdinInput.value = '';
  stdinInput.focus();
  updateButtons();

  clearInputTimer();
  inputTimer = window.setTimeout(() => {
    if (currentInputRequestId !== requestId) return;
    appendSystem('انتهت مهلة انتظار الإدخال. أُوقف البرنامج.', 'error');
    if (engineMode === 'worker' && worker) {
      worker.postMessage({ type: 'stdin-response', requestId, value: null });
    } else {
      const resolve = pendingMainInputs.get(requestId);
      pendingMainInputs.delete(requestId);
      hideInput();
      resolve?.(null);
    }
  }, INPUT_WAIT_LIMIT_MS);
}

function requestMainThreadInput(promptText = '') {
  return new Promise((resolve) => {
    const requestId = nextInputRequestId++;
    pendingMainInputs.set(requestId, resolve);
    showInput(requestId, promptText);
  });
}

function submitInput(value) {
  const encoded = new TextEncoder().encode(String(value));
  if (encoded.length > INPUT_LIMIT_BYTES) {
    appendSystem('قيمة الإدخال طويلة جداً. الحد الأقصى 60KB.', 'error');
    return;
  }

  const requestId = currentInputRequestId;
  if (requestId === null) return;

  appendTerminal(`${value}\n`, 'stdin-echo');
  hideInput();

  if (engineMode === 'worker' && worker) {
    worker.postMessage({ type: 'stdin-response', requestId, value: String(value) });
    startExecutionTimer();
    return;
  }

  const resolve = pendingMainInputs.get(requestId);
  pendingMainInputs.delete(requestId);
  resolve?.(String(value));
}

function startExecutionTimer() {
  clearExecutionTimer();
  executionTimer = window.setTimeout(() => {
    if (!isRunning || engineMode !== 'worker') return;
    appendSystem('تم إيقاف البرنامج بعد تجاوز حد التشغيل البالغ 10 ثوانٍ. أُعيد تشغيل محرك Python.', 'error');
    restartWorker();
  }, EXECUTION_LIMIT_MS);
}

function restartWorker() {
  clearExecutionTimer();
  clearInputTimer();
  worker?.terminate();
  worker = undefined;
  hideInput();
  isRunning = false;
  isReady = false;
  isStopping = false;
  engineMode = 'probing';
  terminalStatus.textContent = 'إعادة التهيئة';
  terminalStatus.classList.remove('busy');
  setRuntimeState('إعادة تحميل محرك Python…', 'loading');
  updateButtons();
  createWorker();
}

function stopCode() {
  if (!isRunning) return;
  if (engineMode === 'worker') {
    appendSystem('تم إيقاف البرنامج بناءً على طلبك.', 'system');
    restartWorker();
    return;
  }
  if (currentInputRequestId !== null) {
    isStopping = true;
    const requestId = currentInputRequestId;
    const resolve = pendingMainInputs.get(requestId);
    pendingMainInputs.delete(requestId);
    hideInput();
    resolve?.(null);
    return;
  }
  appendSystem('في وضع التوافق هذا، يمكن الإيقاف أثناء انتظار الإدخال فقط. البرامج الحسابية لها حد أمان 10 ثوانٍ.', 'system');
}

function handleWorkerMessage(event) {
  const message = event.data;
  switch (message.type) {
    case 'capabilities':
      if (!message.jspi) {
        worker?.terminate();
        worker = undefined;
        initializeMainThread();
      } else {
        engineMode = 'worker';
        setRuntimeState('تحميل محرك Python داخل العامل…', 'loading');
      }
      break;
    case 'status':
      setRuntimeState(message.message, 'loading');
      break;
    case 'ready':
      engineMode = 'worker';
      isReady = true;
      setRuntimeState(`Python جاهز · ${PYODIDE_VERSION} · وضع Worker`, 'ready');
      terminalStatus.textContent = 'جاهز';
      updateButtons();
      break;
    case 'output':
      appendTerminal(message.text, message.stream === 'stderr' ? 'error' : 'output');
      break;
    case 'stdin-request':
      showInput(message.requestId, message.prompt || '');
      break;
    case 'finished':
      clearExecutionTimer();
      hideInput();
      setRunning(false);
      if (message.error) appendSystem(message.error, 'error');
      else appendSystem('انتهى التنفيذ.', 'system');
      break;
    case 'fatal':
      if (!isReady && engineMode !== 'main') {
        worker?.terminate();
        worker = undefined;
        appendSystem('تعذر تشغيل المحرك داخل Web Worker؛ سيتم استخدام وضع توافق المتصفح.', 'system');
        initializeMainThread();
      } else {
        clearExecutionTimer();
        hideInput();
        isReady = false;
        engineMode = 'failed';
        setRuntimeState('تعذر تحميل Python', 'error');
        appendSystem(message.message || 'خطأ غير معروف في محرك Python.', 'error');
        updateButtons();
      }
      break;
  }
}

function createWorker() {
  try {
    engineMode = 'probing';
    setRuntimeState('فحص توافق Web Worker…', 'loading');
    worker = new Worker(new URL('./python.worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', handleWorkerMessage);
    worker.addEventListener('error', (event) => {
      if (!isReady) {
        worker?.terminate();
        worker = undefined;
        appendSystem(`تعذر تشغيل المحرك داخل Web Worker: ${event.message || 'خطأ غير معروف'}. سيتم استخدام وضع التوافق.`, 'system');
        initializeMainThread();
      } else {
        setRuntimeState('حدث خطأ في محرك Python', 'error');
        appendSystem(event.message || 'Worker error', 'error');
        restartWorker();
      }
    });
    worker.postMessage({ type: 'init' });
  } catch (error) {
    worker = undefined;
    initializeMainThread(error?.message || String(error));
  }
}

async function initializeMainThread(previousError = '') {
  if (engineMode === 'main-loading' || engineMode === 'main' || isReady) return;
  engineMode = 'main-loading';
  try {
    clearExecutionTimer();
    setRuntimeState('تحميل محرك Python في وضع التوافق…', 'loading');
    useWindowJSPI =
      typeof WebAssembly !== 'undefined' &&
      typeof WebAssembly.promising === 'function' &&
      typeof WebAssembly.Suspending === 'function';

    const pyodideModule = await import(/* @vite-ignore */ PYODIDE_MODULE_URL);
    pyodide = await pyodideModule.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
    pyodide.setStdout({
      write(buffer) {
        appendTerminal(new TextDecoder().decode(buffer));
        return buffer.length;
      }
    });
    pyodide.setStderr({
      write(buffer) {
        appendTerminal(new TextDecoder().decode(buffer), 'error');
        return buffer.length;
      }
    });

    if (useWindowJSPI) {
      globalThis.byteRequestInput = requestMainThreadInput;
      pyodide.runPython(`
import builtins
from js import byteRequestInput
from pyodide.ffi import run_sync

def _byte_input(prompt=""):
    if prompt:
        print(prompt, end="", flush=True)
    value = run_sync(byteRequestInput(str(prompt)))
    __byte_start_guard(10)
    if value is None:
        raise EOFError("تم إلغاء الإدخال")
    return str(value)

builtins.input = _byte_input
`);
    } else {
      // Legacy-compatible fallback. Native prompt is synchronous and does not
      // require JSPI or SharedArrayBuffer. The UI will be blocked while running.
      globalThis.bytePromptInput = (promptText) => window.prompt(String(promptText || 'أدخل قيمة:'));
      pyodide.runPython(`
import builtins
from js import bytePromptInput

def _byte_input(prompt=""):
    value = bytePromptInput(str(prompt))
    __byte_start_guard(10)
    if value is None:
        raise EOFError("تم إلغاء الإدخال")
    return str(value)

builtins.input = _byte_input
`);
      stdinForm.hidden = true;
      appendSystem('وضع التوافق: سيظهر إدخال input() في نافذة المتصفح الأصلية.', 'system');
    }

    pyodide.runPython(`
import sys
import time

__byte_deadline = 0.0

def __byte_trace(frame, event, arg):
    if event == "line" and __byte_deadline and time.monotonic() > __byte_deadline:
        raise TimeoutError("تجاوز البرنامج حد التنفيذ البالغ 10 ثوانٍ.")
    return __byte_trace

def __byte_start_guard(seconds):
    global __byte_deadline
    __byte_deadline = time.monotonic() + float(seconds)
    sys.settrace(__byte_trace)

def __byte_stop_guard():
    global __byte_deadline
    sys.settrace(None)
    __byte_deadline = 0.0
`);
    pythonStartGuard = pyodide.globals.get('__byte_start_guard');
    pythonStopGuard = pyodide.globals.get('__byte_stop_guard');

    engineMode = 'main';
    isReady = true;
    setRuntimeState(
      useWindowJSPI
        ? `Python جاهز · ${PYODIDE_VERSION} · توافق Safari`
        : `Python جاهز · ${PYODIDE_VERSION} · وضع التوافق`,
      'ready'
    );
    terminalStatus.textContent = 'جاهز';
    updateButtons();
    if (previousError) appendSystem(`تم الانتقال إلى وضع التوافق بعد: ${previousError}`, 'system');
  } catch (error) {
    engineMode = 'failed';
    isReady = false;
    setRuntimeState('تعذر تحميل محرك Python', 'error');
    appendSystem(error?.stack || error?.message || String(error), 'error');
    updateButtons();
  }
}

async function runMainThreadCode(code) {
  let globals;
  try {
    await pyodide.loadPackagesFromImports(code);
    const globalsFactory = pyodide.globals.get('dict');
    globals = globalsFactory();
    pythonStartGuard(EXECUTION_LIMIT_MS / 1000);
    await pyodide.runPythonAsync(code, { globals });
    appendSystem(isStopping ? 'تم إيقاف البرنامج.' : 'انتهى التنفيذ.', 'system');
  } catch (error) {
    const message = error?.message || String(error);
    if (isStopping || /تم إلغاء الإدخال/.test(message)) appendSystem('تم إيقاف البرنامج.', 'system');
    else appendSystem(message, 'error');
  } finally {
    try { pythonStopGuard?.(); } catch { /* Python may already be unwinding. */ }
    globals?.destroy?.();
    hideInput();
    setRunning(false);
    isStopping = false;
  }
}

function runCode() {
  if (!isReady || isRunning) return;
  clearExecutionTimer();
  hideInput();
  terminal.replaceChildren();
  appendSystem('تشغيل main.py · Python 3', 'system');
  setRunning(true);
  const code = editor.state.doc.toString();

  if (engineMode === 'worker' && worker) {
    startExecutionTimer();
    worker.postMessage({ type: 'run', code });
  } else if (engineMode === 'main') {
    runMainThreadCode(code);
  } else {
    setRunning(false);
    appendSystem('محرك Python غير جاهز بعد.', 'error');
  }
}

function downloadCode() {
  const blob = new Blob([editor.state.doc.toString()], { type: 'text/x-python;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'main.py';
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindEvents() {
  runButton.addEventListener('click', runCode);
  stopButton.addEventListener('click', stopCode);
  $('#clearBtn')?.addEventListener('click', () => {
    terminal.replaceChildren();
    appendSystem('تم مسح نافذة النتائج.', 'system');
  });
  $('#resetBtn')?.addEventListener('click', () => {
    if (isRunning) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: STARTER_CODE } });
  });
  $('#downloadBtn')?.addEventListener('click', downloadCode);
  stdinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (currentInputRequestId === null) return;
    submitInput(stdinInput.value);
  });
  editor.dom.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      runCode();
    }
  });
  window.addEventListener('beforeunload', () => {
    worker?.terminate();
    try { pythonStartGuard?.destroy?.(); } catch { /* no-op */ }
    try { pythonStopGuard?.destroy?.(); } catch { /* no-op */ }
    delete globalThis.byteRequestInput;
    delete globalThis.bytePromptInput;
  });
}

createEditor();
bindEvents();
createWorker();
