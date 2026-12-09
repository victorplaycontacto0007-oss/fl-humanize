/* FL Humanize v2 — Frontend con soporte de lotes */

const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:8000'
  : '';

// ── Elementos ──────────────────────────────────────────────
const dropZone      = document.getElementById('dropZone');
const fileInput     = document.getElementById('fileInput');
const fileList      = document.getElementById('fileList');
const fileItems     = document.getElementById('fileItems');
const fileCount     = document.getElementById('fileCount');
const btnRemoveAll  = document.getElementById('btnRemoveAll');
const btnProcess    = document.getElementById('btnProcess');
const levelSel      = document.getElementById('level');
const bpmInput      = document.getElementById('bpm');
const batchProgress = document.getElementById('batchProgress');
const batchCounter  = document.getElementById('batchCounter');
const progressFill  = document.getElementById('progressFill');
const batchCurrent  = document.getElementById('batchCurrent');
const batchResults  = document.getElementById('batchResults');
const result        = document.getElementById('result');
const resultTitle   = document.getElementById('resultTitle');
const btnDownload   = document.getElementById('btnDownload');
const btnNew        = document.getElementById('btnNew');
const errorBox      = document.getElementById('errorBox');
const errorMsg      = document.getElementById('errorMsg');
const btnRetry      = document.getElementById('btnRetry');

let selectedFiles = [];

// ── Utilidades ─────────────────────────────────────────────
function fmtSize(bytes) {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function hideAll() {
  batchProgress.style.display = 'none';
  result.style.display        = 'none';
  errorBox.style.display      = 'none';
}

// ── Seleccion de archivos ───────────────────────────────────
function addFiles(newFiles) {
  for (const f of newFiles) {
    if (!f.name.toLowerCase().endsWith('.wav')) continue;
    if (f.size > 150 * 1024 * 1024) continue;
    // No duplicados
    if (!selectedFiles.find(x => x.name === f.name && x.size === f.size)) {
      selectedFiles.push(f);
    }
  }
  renderFileList();
}

function renderFileList() {
  if (selectedFiles.length === 0) {
    fileList.style.display = 'none';
    dropZone.style.display = '';
    btnProcess.disabled    = true;
    return;
  }
  fileList.style.display = '';
  dropZone.style.display = 'none';
  btnProcess.disabled    = false;

  const totalSize = selectedFiles.reduce((a, f) => a + f.size, 0);
  fileCount.textContent = selectedFiles.length + ' archivo(s) · ' + fmtSize(totalSize);

  fileItems.innerHTML = '';
  selectedFiles.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'file-item';
    div.innerHTML = `
      <span class="file-icon">🎼</span>
      <span class="file-name">${f.name}</span>
      <span class="file-size">${fmtSize(f.size)}</span>
      <button class="btn-remove" data-i="${i}" title="Quitar">✕</button>
    `;
    fileItems.appendChild(div);
  });

  fileItems.querySelectorAll('.btn-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedFiles.splice(parseInt(btn.dataset.i), 1);
      renderFileList();
    });
  });
}

function clearAll() {
  selectedFiles  = [];
  fileInput.value = '';
  hideAll();
  renderFileList();
  batchResults.innerHTML = '';
}

// ── Drag & drop ─────────────────────────────────────────────
dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => addFiles(Array.from(e.target.files)));
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', ()  => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  addFiles(Array.from(e.dataTransfer.files));
});

btnRemoveAll.addEventListener('click', clearAll);
btnNew.addEventListener('click',   clearAll);
btnRetry.addEventListener('click', clearAll);

// ── Procesar lote ───────────────────────────────────────────
btnProcess.addEventListener('click', async () => {
  if (selectedFiles.length === 0) return;

  hideAll();
  batchProgress.style.display = '';
  batchResults.innerHTML      = '';
  batchCurrent.textContent    = 'Subiendo archivos...';
  progressFill.style.width    = '0%';
  batchCounter.textContent    = '0 / ' + selectedFiles.length;
  btnProcess.disabled         = true;

  try {
    if (selectedFiles.length === 1) {
      // Archivo unico — endpoint simple
      await processSingle(selectedFiles[0]);
    } else {
      // Lote — endpoint batch
      await processBatch(selectedFiles);
    }
  } catch (err) {
    showError(err.message || 'Error desconocido.');
  }
});

// ── Archivo unico ───────────────────────────────────────────
async function processSingle(file) {
  batchCurrent.textContent = 'Procesando ' + file.name + '...';
  progressFill.style.width = '30%';

  const form = new FormData();
  form.append('file',  file);
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  const res = await fetch(`${API_BASE}/process`, { method: 'POST', body: form });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.detail || 'Error ' + res.status);
  }

  progressFill.style.width = '100%';
  batchCurrent.textContent = '¡Listo!';

  const blob     = await res.blob();
  const url      = URL.createObjectURL(blob);
  const base     = file.name.replace(/\.wav$/i, '');
  btnDownload.href     = url;
  btnDownload.download = base + '_humanized.wav';
  btnDownload.textContent = '⬇️ Descargar ' + base + '_humanized.wav';

  setTimeout(() => {
    batchProgress.style.display = 'none';
    resultTitle.textContent = '¡Listo! Tu canción fue procesada.';
    result.style.display    = 'flex';
    btnProcess.disabled     = false;
  }, 400);
}

// ── Lote ────────────────────────────────────────────────────
async function processBatch(files) {
  batchCurrent.textContent = 'Subiendo ' + files.length + ' archivos...';

  const form = new FormData();
  files.forEach(f => form.append('files', f));
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  const res = await fetch(`${API_BASE}/process-batch`, { method: 'POST', body: form });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.detail || 'Error al iniciar el lote');
  }

  const { job_id, total } = await res.json();

  // Escuchar SSE de progreso
  await listenProgress(job_id, total);
}

async function listenProgress(jobId, total) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`${API_BASE}/batch/${jobId}/progress`);

    es.onmessage = (e) => {
      const d = JSON.parse(e.data);

      // Actualizar barra
      const pct = total > 0 ? (d.done / total * 100) : 0;
      progressFill.style.width = pct + '%';
      batchCounter.textContent = d.done + ' / ' + total;

      if (d.current) {
        batchCurrent.textContent = 'Procesando: ' + d.current;
      }

      // Actualizar lista de resultados
      batchResults.innerHTML = '';
      d.results.forEach(r => {
        const div = document.createElement('div');
        div.className = 'batch-result-item ' + (r.ok ? 'ok' : 'fail');
        div.innerHTML = (r.ok ? '✅' : '❌') + ' ' + r.name;
        batchResults.appendChild(div);
      });

      if (d.status === 'done') {
        es.close();
        batchCurrent.textContent = '¡Todas procesadas!';
        progressFill.style.width = '100%';

        const ok   = d.results.filter(r => r.ok).length;
        const fail = d.results.filter(r => !r.ok).length;

        btnDownload.href         = `${API_BASE}/batch/${jobId}/download`;
        btnDownload.download     = 'fl_humanize_batch.zip';
        btnDownload.textContent  = '⬇️ Descargar ZIP (' + ok + ' canciones)';
        resultTitle.textContent  = ok + ' procesadas correctamente' +
          (fail > 0 ? ', ' + fail + ' con error' : '') + '.';

        setTimeout(() => {
          batchProgress.style.display = 'none';
          result.style.display        = 'flex';
          btnProcess.disabled         = false;
          resolve();
        }, 500);
      }
    };

    es.onerror = () => {
      es.close();
      reject(new Error('Se perdió la conexión con el servidor.'));
    };
  });
}

function showError(msg) {
  errorMsg.textContent        = msg;
  errorBox.style.display      = 'flex';
  batchProgress.style.display = 'none';
  result.style.display        = 'none';
  btnProcess.disabled         = false;
}
