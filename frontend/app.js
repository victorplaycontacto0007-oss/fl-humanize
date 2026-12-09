/* FL Humanize Pro — Frontend v3 */

const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:8000' : '';

// ── Estado ─────────────────────────────────────────────────
let pendingFiles  = [];   // archivos por procesar
let doneFiles     = [];   // archivos procesados (blob URLs)
let isProcessing  = false;
let jobId         = null;
let startTime     = null;
let timerInterval = null;
let totalProcessed = 0;
let totalTime      = 0;

// ── Elementos ──────────────────────────────────────────────
const dropZone      = document.getElementById('dropZone');
const btnSelect     = document.getElementById('btnSelect');
const fileInput     = document.getElementById('fileInput');
const queueList     = document.getElementById('queueList');
const btnProcess    = document.getElementById('btnProcess');
const levelSel      = document.getElementById('level');
const bpmInput      = document.getElementById('bpm');
// col 2
const circleFg      = document.getElementById('circleFg');
const circlePct     = document.getElementById('circlePct');
const circleLabel   = document.getElementById('circleLabel');
const cfName        = document.getElementById('cfName');
const cfSub         = document.getElementById('cfSub');
const progressFlat  = document.getElementById('progressFlat');
const timeElapsed   = document.getElementById('timeElapsed');
const timeEst       = document.getElementById('timeEst');
const queueItems    = document.getElementById('queueItems');
const queueTitle    = document.getElementById('queueTitle');
// col 3
const doneList      = document.getElementById('doneList');
const doneEmpty     = document.getElementById('doneEmpty');
const doneBadge     = document.getElementById('doneBadge');
const btnDlAll      = document.getElementById('btnDlAll');
const btnClear      = document.getElementById('btnClear');
// status
const statToday     = document.getElementById('statToday');
const statQueue     = document.getElementById('statQueue');
const statTime      = document.getElementById('statTime');

// ── Utilidades ─────────────────────────────────────────────
function fmtSize(b) {
  return b < 1024*1024 ? (b/1024).toFixed(1)+' KB' : (b/1024/1024).toFixed(1)+' MB';
}
function fmtTime(s) {
  const h = Math.floor(s/3600), m = Math.floor(s%3600/60), sec = Math.floor(s%60);
  return [h,m,sec].map(x => String(x).padStart(2,'0')).join(':');
}
function setCircle(pct) {
  const c = 326.7;
  circleFg.style.strokeDashoffset = c - (c * pct / 100);
  circlePct.textContent = Math.round(pct) + '%';
}

// ── Archivos pendientes ─────────────────────────────────────
function addFiles(newFiles) {
  for (const f of newFiles) {
    const ext = f.name.split('.').pop().toLowerCase();
    if (!['wav','mp3','flac','m4a'].includes(ext)) continue;
    if (f.size > 150*1024*1024) continue;
    if (!pendingFiles.find(x => x.name===f.name && x.size===f.size))
      pendingFiles.push(f);
  }
  renderPending();
}

function renderPending() {
  statQueue.textContent = pendingFiles.length;
  if (pendingFiles.length === 0) {
    queueList.style.display = 'none';
    btnProcess.disabled     = true;
    return;
  }
  queueList.style.display = '';
  btnProcess.disabled     = isProcessing;
  queueList.innerHTML     = '';
  pendingFiles.forEach((f, i) => {
    const d = document.createElement('div');
    d.className = 'queue-pending-item';
    d.innerHTML = `
      <span class="qi-name">🎵 ${f.name}</span>
      <span class="qi-size">${fmtSize(f.size)}</span>
      <button class="btn-qi-remove" data-i="${i}">✕</button>`;
    queueList.appendChild(d);
  });
  queueList.querySelectorAll('.btn-qi-remove').forEach(b =>
    b.addEventListener('click', () => {
      pendingFiles.splice(+b.dataset.i, 1);
      renderPending();
    })
  );
}

// ── Drag & drop ─────────────────────────────────────────────
dropZone.addEventListener('click', () => fileInput.click());
btnSelect.addEventListener('click', e => { e.stopPropagation(); fileInput.click(); });
fileInput.addEventListener('change', e => addFiles(Array.from(e.target.files)));
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', ()  => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', e => {
  e.preventDefault(); dropZone.classList.remove('drag-over');
  addFiles(Array.from(e.dataTransfer.files));
});

// ── Procesar ────────────────────────────────────────────────
btnProcess.addEventListener('click', async () => {
  if (isProcessing || pendingFiles.length === 0) return;
  isProcessing    = true;
  btnProcess.disabled = true;
  startTime       = Date.now();
  timerInterval   = setInterval(updateTimer, 1000);

  const files = [...pendingFiles];
  pendingFiles = [];
  renderPending();
  renderQueue(files, -1);

  try {
    if (files.length === 1) {
      await runSingle(files[0]);
    } else {
      await runBatch(files);
    }
  } catch (e) {
    cfSub.textContent = '❌ ' + (e.message || 'Error desconocido');
  } finally {
    isProcessing = false;
    btnProcess.disabled = pendingFiles.length === 0;
    clearInterval(timerInterval);
    totalTime += Math.floor((Date.now() - startTime) / 1000);
    statTime.textContent = fmtTime(totalTime);
    circleLabel.textContent = 'Completado';
  }
});

// ── Archivo único ───────────────────────────────────────────
async function runSingle(file) {
  renderQueue([file], 0);
  cfName.textContent = file.name;
  cfSub.textContent  = 'Procesando efectos y humanización...';
  setCircle(20);
  circleLabel.textContent = 'Procesando';

  const form = new FormData();
  form.append('file',  file);
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  // Simular progreso visual
  let prog = 20;
  const sim = setInterval(() => {
    prog = Math.min(prog + 1.5, 90);
    setCircle(prog);
    progressFlat.style.width = prog + '%';
  }, 400);

  const res = await fetch(`${API_BASE}/process`, { method:'POST', body:form });
  clearInterval(sim);

  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.detail || 'Error ' + res.status);
  }

  setCircle(100);
  progressFlat.style.width = '100%';
  cfSub.textContent = '✅ Completado';

  const blob = await res.blob();
  const url  = URL.createObjectURL(blob);
  const base = file.name.replace(/\.[^.]+$/, '');
  addDone({ name: base + '_humanized.wav', size: blob.size, url, orig: file.name });
  renderQueue([file], -1, true);
}

// ── Lote ────────────────────────────────────────────────────
async function runBatch(files) {
  renderQueue(files, 0);
  cfName.textContent = 'Subiendo ' + files.length + ' archivos...';
  cfSub.textContent  = 'Preparando lote...';
  setCircle(5);

  const form = new FormData();
  files.forEach(f => form.append('files', f));
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  const res = await fetch(`${API_BASE}/process-batch`, { method:'POST', body:form });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.detail || 'Error al iniciar lote');
  }
  const { job_id, total } = await res.json();
  jobId = job_id;

  await new Promise((resolve, reject) => {
    const es = new EventSource(`${API_BASE}/batch/${job_id}/progress`);
    es.onmessage = e => {
      const d = JSON.parse(e.data);
      const pct = total > 0 ? d.done / total * 100 : 0;
      setCircle(pct);
      progressFlat.style.width = pct + '%';
      circleLabel.textContent  = 'Procesando';
      if (d.current) {
        cfName.textContent = d.current;
        cfSub.textContent  = 'Procesando efectos y humanización...';
      }
      // Marcar completados en la cola
      renderQueue(files, d.done - 1, false, d.results);
      if (d.status === 'done') {
        es.close();
        cfSub.textContent = '✅ ' + d.done + ' canciones completadas';
        // Actualizar done list con link al ZIP
        btnDlAll.onclick = () => {
          window.location.href = `${API_BASE}/batch/${job_id}/download`;
        };
        btnDlAll.disabled = false;
        // Añadir items individuales si hay resultados ok
        d.results.forEach(r => {
          if (r.ok) {
            addDone({ name: r.name.replace(/\.[^.]+$/, '') + '_humanized.wav',
                      size: null, url: null, orig: r.name, batchId: job_id });
          }
        });
        renderQueue(files, files.length, false, d.results);
        resolve();
      }
    };
    es.onerror = () => { es.close(); reject(new Error('Conexión perdida')); };
  });
}

// ── Renderizar cola (col 2) ─────────────────────────────────
function renderQueue(files, activeIdx, allDone=false, results=[]) {
  queueTitle.textContent = 'Cola de procesamiento (' + files.length + ')';
  queueItems.innerHTML   = '';
  files.forEach((f, i) => {
    const res = results.find(r => r.name === f.name);
    let status = 'queued', label = 'En cola';
    if (res) {
      status = res.ok ? 'done' : 'error';
      label  = res.ok ? '✓ Listo' : '✗ Error';
    } else if (i === activeIdx) {
      status = 'active';
      label  = Math.round((activeIdx / files.length) * 100) + '%';
    } else if (allDone || i < activeIdx) {
      status = 'done'; label = '✓ Listo';
    }
    const div = document.createElement('div');
    div.className = 'qi';
    div.innerHTML = `
      <span class="qi-num">${i+1}</span>
      <span class="qi-name">${f.name}</span>
      <span class="qi-status ${status}">${label}</span>`;
    queueItems.appendChild(div);
  });
}

// ── Añadir a completadas (col 3) ────────────────────────────
function addDone({ name, size, url, orig, batchId }) {
  doneFiles.push({ name, size, url, orig, batchId });
  totalProcessed++;
  statToday.textContent = totalProcessed;
  doneBadge.textContent = doneFiles.length + ' completadas';
  renderDone();
}

function renderDone() {
  doneList.innerHTML = '';
  if (doneFiles.length === 0) {
    doneList.appendChild(doneEmpty);
    btnDlAll.disabled = true;
    return;
  }
  btnDlAll.disabled = false;
  doneFiles.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'done-item';
    const meta = [
      'WAV', '44.1 kHz',
      f.size ? (f.size/1024/1024).toFixed(1)+' MB' : '—'
    ].join(' · ');
    div.innerHTML = `
      <div class="done-check"><svg viewBox="0 0 20 20"><path d="M4 10l4 4 8-8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="done-music"><svg viewBox="0 0 20 20"><path d="M9 15V5l7-2v10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="15" r="3" stroke="currentColor" stroke-width="1.8"/><circle cx="16" cy="13" r="3" stroke="currentColor" stroke-width="1.8"/></svg></div>
      <div class="done-info">
        <div class="done-name">${f.name}</div>
        <div class="done-meta">${meta}</div>
      </div>
      <button class="btn-dl-one" title="Descargar" data-i="${i}">
        <svg viewBox="0 0 20 20"><path d="M10 3v10M6 9l4 4 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>`;
    doneList.appendChild(div);
  });

  doneList.querySelectorAll('.btn-dl-one').forEach(b => {
    b.addEventListener('click', () => {
      const f = doneFiles[+b.dataset.i];
      if (f.url) {
        const a = document.createElement('a');
        a.href = f.url; a.download = f.name; a.click();
      } else if (f.batchId) {
        window.location.href = `${API_BASE}/batch/${f.batchId}/download`;
      }
    });
  });
}

// ── Descargar todo ──────────────────────────────────────────
btnDlAll.addEventListener('click', () => {
  // Si hay lote activo, el onclick ya fue asignado por runBatch
  // Si es archivo único, descargar todos los blobs
  if (!jobId) {
    doneFiles.forEach(f => {
      if (f.url) {
        const a = document.createElement('a');
        a.href = f.url; a.download = f.name; a.click();
      }
    });
  }
});

// ── Limpiar lista ───────────────────────────────────────────
btnClear.addEventListener('click', () => {
  doneFiles.forEach(f => { if (f.url) URL.revokeObjectURL(f.url); });
  doneFiles     = [];
  jobId         = null;
  doneBadge.textContent = '0 completadas';
  btnDlAll.disabled     = true;
  btnDlAll.onclick      = null;
  renderDone();
  doneList.innerHTML = '';
  doneList.appendChild(doneEmpty);
});

// ── Timer ───────────────────────────────────────────────────
function updateTimer() {
  const s = Math.floor((Date.now() - startTime) / 1000);
  timeElapsed.textContent = fmtTime(s);
  if (pendingFiles.length === 0 && s > 5) {
    const est = Math.max(0, Math.round(s * 0.3));
    timeEst.textContent = fmtTime(est);
  }
}

// ── Nav tabs (visual only) ──────────────────────────────────
document.querySelectorAll('.nav-tab').forEach(t => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.nav-tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
  });
});
