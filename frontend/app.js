/* FL Humanize — Frontend logic */

// Auto-detectar la URL del backend
// En produccion (Render) el frontend y backend estan en el mismo servidor
// En desarrollo local apunta a localhost:8000
const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:8000'
  : '';  // mismo origen en produccion

// ── Elementos ──────────────────────────────────────────────
const dropZone    = document.getElementById('dropZone');
const fileInput   = document.getElementById('fileInput');
const fileInfo    = document.getElementById('fileInfo');
const fileName    = document.getElementById('fileName');
const fileSize    = document.getElementById('fileSize');
const btnRemove   = document.getElementById('btnRemove');
const btnProcess  = document.getElementById('btnProcess');
const levelSel    = document.getElementById('level');
const bpmInput    = document.getElementById('bpm');
const progressWrap = document.getElementById('progressWrap');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const result      = document.getElementById('result');
const btnDownload = document.getElementById('btnDownload');
const btnNew      = document.getElementById('btnNew');
const error       = document.getElementById('error');
const errorMsg    = document.getElementById('errorMsg');
const btnRetry    = document.getElementById('btnRetry');

let selectedFile = null;

// ── Formato de tamano ───────────────────────────────────────
function fmtSize(bytes) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

// ── Seleccion de archivo ────────────────────────────────────
function setFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.wav')) {
    showError('Solo se aceptan archivos .wav');
    return;
  }
  if (file.size > 150 * 1024 * 1024) {
    showError('El archivo supera el limite de 150 MB.');
    return;
  }
  selectedFile = file;
  fileName.textContent = file.name;
  fileSize.textContent = fmtSize(file.size);
  fileInfo.style.display = 'flex';
  dropZone.style.display = 'none';
  btnProcess.disabled = false;
  hideAll();
}

function clearFile() {
  selectedFile = null;
  fileInput.value = '';
  fileInfo.style.display = 'none';
  dropZone.style.display = '';
  btnProcess.disabled = true;
  hideAll();
}

function hideAll() {
  progressWrap.style.display = 'none';
  result.style.display       = 'none';
  error.style.display        = 'none';
}

// ── Drag & drop ─────────────────────────────────────────────
dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => setFile(e.target.files[0]));

dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', ()  => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  setFile(e.dataTransfer.files[0]);
});

btnRemove.addEventListener('click', clearFile);
btnNew.addEventListener('click', clearFile);
btnRetry.addEventListener('click', clearFile);

// ── Procesar ────────────────────────────────────────────────
btnProcess.addEventListener('click', async () => {
  if (!selectedFile) return;

  hideAll();
  progressWrap.style.display = '';
  progressFill.style.width   = '0%';
  progressText.textContent   = 'Subiendo archivo...';
  btnProcess.disabled        = true;

  const form = new FormData();
  form.append('file',  selectedFile);
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  try {
    // Simular progreso mientras procesa
    let prog = 0;
    const timer = setInterval(() => {
      prog = Math.min(prog + (prog < 30 ? 3 : prog < 70 ? 1.5 : 0.5), 92);
      progressFill.style.width = prog + '%';
      if (prog < 30)      progressText.textContent = 'Subiendo archivo...';
      else if (prog < 60) progressText.textContent = 'Aplicando efectos...';
      else                progressText.textContent = 'Finalizando...';
    }, 400);

    const res = await fetch(`${API_BASE}/process`, { method: 'POST', body: form });
    clearInterval(timer);

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.detail || 'Error en el servidor (' + res.status + ')');
    }

    // Descargar blob
    const blob = await res.blob();
    const url  = URL.createObjectURL(blob);
    const base = selectedFile.name.replace(/\.wav$/i, '');

    progressFill.style.width = '100%';
    progressText.textContent = '¡Listo!';

    setTimeout(() => {
      progressWrap.style.display = 'none';
      btnDownload.href           = url;
      btnDownload.download       = base + '_humanized.wav';
      result.style.display       = 'flex';
      btnProcess.disabled        = false;
    }, 500);

  } catch (err) {
    progressWrap.style.display = 'none';
    btnProcess.disabled        = false;
    showError(err.message || 'Error desconocido. Intenta de nuevo.');
  }
});

function showError(msg) {
  errorMsg.textContent     = msg;
  error.style.display      = 'flex';
  progressWrap.style.display = 'none';
  result.style.display       = 'none';
}
