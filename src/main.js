import { basicSetup, EditorView } from 'codemirror';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import './style.css';

const PYODIDE_VERSION = '314.0.8';
const STARTER_CODE = `name = input("What is your name? ")
print("Hello", name)

age = input("How old are you? ")
print("You are", age, "years old.")
`;
const EXECUTION_LIMIT_MS = 10_000;
const INPUT_LIMIT_BYTES = 60 * 1024;
const INPUT_WAIT_LIMIT_MS = 120_000;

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
let executionTimer;
let inputTimer;
let isRunning = false;
let isReady = false;
let currentInputRequestId = null;

function appendTerminal(text, kind = 'output') {
  if (text === undefined || text === null || text === '') return;
  const line = document.createElement('span');
  line.className = `terminal-line ${kind}`;
  line.textContent = text;
  terminal.appendChild(line);
  terminal.scrollTop = terminal.scrollHeight;
}

function appendSystem(text, kind = 'system') {
  appendTerminal(`\n${text}\n`, kind);
}

function setRuntimeState(text, state = 'loading') {
  runtimeStatus.className = `runtime-status ${state}`;
  runtimeStatus.innerHTML = '<i></i>';
  runtimeStatus.append(document.createTextNode(text));
}

function clearTimers() {
  window.clearTimeout(executionTimer);
  window.clearTimeout(inputTimer);
  executionTimer = undefined;
  inputTimer = undefined;
}

function hideInput() {
  stdinForm.hidden = true;
  currentInputRequestId = null;
  window.clearTimeout(inputTimer);
  inputTimer = undefined;
}

function setRunning(running) {
  isRunning = running;
  runButton.disabled = running || !isReady;
  stopButton.disabled = !running;
  terminalStatus.textContent = running ? 'قيد التشغيل' : 'جاهز';
  terminalStatus.classList.toggle('busy', running);
}

function failRuntime(title, details) {
  clearTimers();
  hideInput();
  worker?.terminate();
  worker = undefined;
  isReady = false;
  isRunning = false;
  runButton.disabled = true;
  stopButton.disabled = true;
  terminalStatus.textContent = 'غير جاهز';
  terminalStatus.classList.remove('busy');
  setRuntimeState(title, 'error');
  appendSystem(details, 'error');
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
        '.cm-scroller': { fontFamily: 'Consolas, "Cascadia Code", "Fira Code", monospace', fontSize: '15px', lineHeight: '1.75', direction: 'ltr' },
        '.cm-content': { padding: '18px 0', minHeight: '280px' },
        '.cm-gutters': { backgroundColor: '#1e1e1e', border: 'none', color: '#858585' },
        '.cm-activeLineGutter': { backgroundColor: '#2a2d2e' },
        '.cm-activeLine': { backgroundColor: '#2a2d2e' },
        '.cm-cursor': { borderLeftColor: '#aeafad' },
        '.cm-selectionBackground': { background: '#264f78 !important' }
      })
    ]
  });
}

function createWorker() {
  try {
    isReady = false;
    runButton.disabled = true;
    stopButton.disabled = true;
    setRuntimeState(`تحميل محرك Python ${PYODIDE_VERSION}…`, 'loading');
    worker = new Worker(new URL('./python.worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', handleWorkerMessage);
    worker.addEventListener('error', (event) => {
      failRuntime(
        'حدث خطأ في محرك Python',
        `تعذر تشغيل محرك Python: ${event.message || 'خطأ غير معروف'}. تحقق من اتصال الشبكة وتحميل ملفات Pyodide من CDN.`
      );
    });
    worker.postMessage({ type: 'init' });
  } catch (error) {
    failRuntime('تعذر بدء بيئة Python', error?.message || String(error));
  }
}

function startExecutionTimer() {
  window.clearTimeout(executionTimer);
  executionTimer = window.setTimeout(() => {
    if (!isRunning) return;
    restartWorker(
      'تم إيقاف البرنامج بعد تجاوز حد التشغيل البالغ 10 ثوانٍ. أُعيد تشغيل محرك Python.',
      'error'
    );
  }, EXECUTION_LIMIT_MS);
}

function restartWorker(message, kind = 'system') {
  clearTimers();
  hideInput();
  worker?.terminate();
  worker = undefined;
  isReady = false;
  isRunning = false;
  runButton.disabled = true;
  stopButton.disabled = true;
  terminalStatus.textContent = 'إعادة التهيئة';
  terminalStatus.classList.remove('busy');
  if (message) appendSystem(message, kind);
  setRuntimeState('إعادة تحميل محرك Python…', 'loading');
  createWorker();
}

function showInput(requestId) {
  if (!isRunning || currentInputRequestId !== null) return;
  window.clearTimeout(executionTimer);
  executionTimer = undefined;
  currentInputRequestId = requestId;
  stdinForm.hidden = false;
  stdinLabel.textContent = 'البرنامج ينتظر إدخالاً منك';
  stdinInput.value = '';
  stdinInput.focus();
  inputTimer = window.setTimeout(() => {
    if (currentInputRequestId !== null) {
      restartWorker('انتهت مهلة انتظار الإدخال. أُعيد تشغيل محرك Python.', 'error');
    }
  }, INPUT_WAIT_LIMIT_MS);
}

function submitInput(value) {
  if (currentInputRequestId === null || !worker) return;

  const encoded = new TextEncoder().encode(value);
  if (encoded.length > INPUT_LIMIT_BYTES) {
    appendSystem('قيمة الإدخال طويلة جداً. الحد الأقصى 60KB.', 'error');
    return;
  }

  worker.postMessage({
    type: 'stdin-response',
    requestId: currentInputRequestId,
    value
  });
  appendTerminal(`${value}\n`, 'stdin-echo');
  hideInput();
  startExecutionTimer();
}

function handleWorkerMessage(event) {
  const message = event.data;
  switch (message.type) {
    case 'status':
      setRuntimeState(message.message, 'loading');
      break;
    case 'ready':
      isReady = true;
      runButton.disabled = isRunning;
      setRuntimeState(`Python جاهز · ${PYODIDE_VERSION}`, 'ready');
      if (!isRunning) terminalStatus.textContent = 'جاهز';
      break;
    case 'output':
      appendTerminal(message.text, message.stream === 'stderr' ? 'error' : 'output');
      break;
    case 'stdin-request':
      showInput(message.requestId);
      break;
    case 'finished':
      clearTimers();
      hideInput();
      setRunning(false);
      if (message.error) appendSystem(message.error, 'error');
      else appendSystem('انتهى التنفيذ.', 'system');
      break;
    case 'fatal':
      failRuntime('تعذر تحميل Python', message.message);
      break;
  }
}

function runCode() {
  if (!isReady || isRunning || !worker) return;
  clearTimers();
  hideInput();
  terminal.replaceChildren();
  appendSystem('تشغيل main.py · Python 3', 'system');
  setRunning(true);
  startExecutionTimer();
  worker.postMessage({ type: 'run', code: editor.state.doc.toString() });
}

function stopCode() {
  if (!isRunning) return;
  restartWorker('تم إيقاف البرنامج بناءً على طلبك. أُعيد تشغيل محرك Python.', 'system');
}

function downloadCode() {
  const blob = new Blob([editor.state.doc.toString()], { type: 'text/x-python;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'main.py';
  anchor.click();
  URL.revokeObjectURL(url);
}

function bindEvents() {
  runButton.addEventListener('click', runCode);
  stopButton.addEventListener('click', stopCode);
  $('#clearBtn').addEventListener('click', () => {
    terminal.replaceChildren();
    appendSystem('تم مسح نافذة النتائج.', 'system');
  });
  $('#resetBtn').addEventListener('click', () => {
    if (isRunning) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: STARTER_CODE } });
  });
  $('#downloadBtn').addEventListener('click', downloadCode);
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
  window.addEventListener('beforeunload', () => worker?.terminate());
}

createEditor();
bindEvents();
createWorker();
