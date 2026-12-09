/* FL Humanize Pro — Frontend v3 */

const API_BASE = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:8000' : '';

// ── Supabase + proteccion de ruta ───────────────────────────
let _supabase = null;
let _authToken = null;

async function initAuth() {
  try {
    const res = await fetch(`${API_BASE}/config`);
    if (!res.ok) return;
    const cfg = await res.json();
    if (!cfg.supabase_url || !cfg.supabase_key) return;
    _supabase = window.supabase.createClient(cfg.supabase_url, cfg.supabase_key);
    const { data: { session } } = await _supabase.auth.getSession();
    if (!session) {
      window.location.replace('/login.html');
      return;
    }
    _authToken = session.access_token;
    // Refrescar token automaticamente
    _supabase.auth.onAuthStateChange((_event, s) => {
      _authToken = s ? s.access_token : null;
      if (!s) window.location.replace('/login.html');
    });
  } catch (_) {
    // Sin Supabase configurado — continuar sin auth
  }
}

function authHeaders() {
  if (!_authToken) return {};
  return { 'Authorization': 'Bearer ' + _authToken };
}

// Boton logout en navbar si existe
document.addEventListener('DOMContentLoaded', () => {
  const userPill = document.querySelector('.user-pill');
  if (userPill && _supabase) {
    userPill.style.cursor = 'pointer';
    userPill.title = 'Cerrar sesión';
    userPill.addEventListener('click', async () => {
      await _supabase.auth.signOut();
      window.location.replace('/login.html');
    });
  }
});

initAuth();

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
  resetStages();

  // Etapa 1: upload
  setStage('upload', 'active', 'Subiendo...', 30);
  cfSub.textContent = 'Subiendo canción...';
  setCircle(10);

  const form = new FormData();
  form.append('file',  file);
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  setStage('upload', 'active', 'Subiendo...', 80);
  const xhr = new XMLHttpRequest();
  const result = await new Promise((resolve, reject) => {
    xhr.open('POST', `${API_BASE}/process`);
    xhr.responseType = 'blob';
    Object.entries(authHeaders()).forEach(([k,v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        const p = e.loaded / e.total * 100;
        setStage('upload', 'active', 'Subiendo... ' + Math.round(p) + '%', p);
        setCircle(p * 0.15);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
      else reject(new Error('Error ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('Error de red'));
    xhr.send(form);
  });

  setStage('upload', 'ok', '✓ Completado', 100);
  setCircle(20);

  // Etapa 2: convert (si no es wav)
  const isWav = file.name.toLowerCase().endsWith('.wav');
  if (!isWav) {
    setStage('convert', 'active', 'Convirtiendo...', 50);
    cfSub.textContent = 'Convirtiendo MP3 a WAV...';
    setCircle(35);
    await new Promise(r => setTimeout(r, 300));
    setStage('convert', 'ok', '✓ Completado', 100);
  } else {
    setStage('convert', 'skip', '— Omitido (ya es WAV)', 0);
  }
  setCircle(40);

  // Etapa 3: process (simular mientras espera respuesta del servidor)
  setStage('process', 'active', 'Procesando efectos...', 0);
  cfSub.textContent = 'Procesando y humanizando...';
  let prog = 40;
  const sim = setInterval(() => {
    prog = Math.min(prog + 1.2, 85);
    setCircle(prog);
    setStage('process', 'active', 'Procesando...', ((prog-40)/45)*100);
  }, 400);

  // La respuesta ya está en result (blob)
  clearInterval(sim);
  setStage('process', 'ok', '✓ Completado', 100);
  setCircle(88);

  // Etapa 4: save
  setStage('save', 'active', 'Guardando...', 50);
  cfSub.textContent = 'Guardando en Supabase...';
  await new Promise(r => setTimeout(r, 400));
  setStage('save', 'ok', '✓ Guardado', 100);

  // Etapa 5: done
  setStage('done', 'ok', '✓ Listo para descargar', 100);
  setCircle(100);
  circleLabel.textContent = 'Completado';
  cfSub.textContent = '✅ Procesado con éxito';

  const url  = URL.createObjectURL(result);
  const base = file.name.replace(/\.[^.]+$/, '');
  addDone({ name: base + '_humanized.wav', size: result.size, url, orig: file.name });
  renderQueue([file], -1, true);
}

// ── Lote ────────────────────────────────────────────────────
async function runBatch(files) {
  renderQueue(files, 0);
  cfName.textContent = 'Subiendo ' + files.length + ' archivos...';
  cfSub.textContent  = 'Preparando lote...';
  resetStages();
  setStage('upload', 'active', 'Subiendo...', 0);
  setCircle(5);

  const form = new FormData();
  files.forEach(f => form.append('files', f));
  form.append('level', levelSel.value);
  form.append('bpm',   bpmInput.value);

  // Upload con progreso real
  const { job_id, total } = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/process-batch`);
    Object.entries(authHeaders()).forEach(([k,v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        const p = e.loaded / e.total * 100;
        setStage('upload', 'active', 'Subiendo... ' + Math.round(p) + '%', p);
        setCircle(p * 0.1);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText));
      } else {
        try { reject(new Error(JSON.parse(xhr.responseText).detail)); }
        catch { reject(new Error('Error ' + xhr.status)); }
      }
    };
    xhr.onerror = () => reject(new Error('Error de red'));
    xhr.send(form);
  });

  setStage('upload', 'ok', '✓ Completado', 100);
  jobId = job_id;

  // Escuchar SSE
  await new Promise((resolve, reject) => {
    const es = new EventSource(`${API_BASE}/batch/${job_id}/progress`);

    es.onmessage = e => {
      const d = JSON.parse(e.data);
      const pct = total > 0 ? d.done / total * 100 : 0;
      setCircle(10 + pct * 0.9);
      circleLabel.textContent = 'Procesando';

      // Mostrar etapas del archivo actual en proceso
      const active = d.files ? d.files.find(f =>
        f.stage !== 'done' && f.stage !== 'error') : null;
      const last   = d.files ? d.files[d.done > 0 ? d.done - 1 : 0] : null;

      if (active) {
        cfName.textContent = active.name;
        updateStagesFromFile(active);
        const labels = {
          upload:  'Subiendo canción...',
          convert: 'Convirtiendo MP3 a WAV...',
          process: 'Procesando y humanizando...',
          save:    'Guardando en Supabase...',
        };
        cfSub.textContent = labels[active.stage] || 'Procesando...';
      } else if (last) {
        updateStagesFromFile(last);
      }

      renderQueue(files, d.done - 1, false, d.files || []);

      if (d.status === 'done') {
        es.close();
        setCircle(100);
        circleLabel.textContent = 'Completado';
        setStage('done', 'ok', '✓ Listo para descargar', 100);
        cfSub.textContent = '✅ ' + d.done + ' canciones completadas';

        // Boton descarga ZIP
        btnDlAll.onclick  = () => {
          window.location.href = `${API_BASE}/batch/${job_id}/download`;
        };
        btnDlAll.disabled = false;

        // Añadir a completadas
        if (d.files) {
          d.files.forEach(f => {
            if (f.ok) {
              const base = f.name.replace(/\.[^.]+$/, '');
              addDone({
                name:    base + '_humanized.wav',
                size:    f.size || null,
                url:     f.url || null,
                orig:    f.name,
                batchId: job_id,
              });
            }
          });
        }
        renderQueue(files, files.length, false, d.files || []);
        resolve();
      }
    };

    es.onerror = () => { es.close(); reject(new Error('Conexión perdida')); };
  });
}

// ── Etapas visuales ────────────────────────────────────────
const STAGE_ORDER = ['upload', 'convert', 'process', 'save', 'done'];
const STAGE_LABELS = {
  upload:  'Subiendo canción',
  convert: 'Convirtiendo a WAV',
  process: 'Procesando',
  save:    'Guardando en Supabase',
  done:    'Completado',
};

function resetStages() {
  STAGE_ORDER.forEach(s => {
    setStage(s, 'idle', 'En espera', 0);
  });
}

function setStage(stage, state, label, pct) {
  const icon = document.querySelector(`#stage-${stage} .stage-icon`);
  const stat = document.getElementById('ss-' + stage);
  const fill = document.getElementById('sf-' + stage);
  if (!icon || !stat || !fill) return;
  icon.className = 'stage-icon ' + state;
  stat.className = 'stage-status ' + state;
  stat.textContent = label;
  fill.className = 'stage-fill ' + (state === 'skip' || state === 'ok' || state === 'error' ? state : '');
  if (state !== 'skip' && state !== 'ok' && state !== 'error') {
    fill.style.width = pct + '%';
  }
}

function updateStagesFromFile(file) {
  if (!file) return;
  const isWav = file.name.toLowerCase().endsWith('.wav');
  const stage = file.stage;
  const pct   = file.pct || 0;

  STAGE_ORDER.forEach(s => setStage(s, 'idle', 'En espera', 0));

  // upload
  if (stage === 'upload') {
    setStage('upload', 'active', 'Subiendo...', pct);
  } else {
    setStage('upload', 'ok', '✓ Completado', 100);
  }

  // convert
  if (!isWav) {
    if (stage === 'convert') setStage('convert', 'active', 'Convirtiendo...', pct);
    else if (STAGE_ORDER.indexOf(stage) > STAGE_ORDER.indexOf('convert'))
      setStage('convert', 'ok', '✓ Completado', 100);
    else setStage('convert', 'idle', 'En espera', 0);
  } else {
    setStage('convert', 'skip', '— Omitido (ya es WAV)', 0);
  }

  // process
  if (stage === 'process') setStage('process', 'active', 'Procesando...', pct);
  else if (STAGE_ORDER.indexOf(stage) > STAGE_ORDER.indexOf('process'))
    setStage('process', 'ok', '✓ Completado', 100);

  // save
  if (stage === 'save') setStage('save', 'active', 'Guardando...', pct);
  else if (stage === 'done') setStage('save', 'ok', '✓ Guardado', 100);

  // done
  if (stage === 'done') setStage('done', 'ok', '✓ Listo para descargar', 100);
  if (stage === 'error') {
    setStage(stage === 'error' ? 'process' : stage, 'error', '✗ Error', 0);
  }
}


function renderQueue(files, activeIdx, allDone=false, results=[]) {
  queueTitle.textContent = 'Cola de procesamiento (' + files.length + ')';
  queueItems.innerHTML   = '';
  files.forEach((f, i) => {
    const res = results.find(r => r.name === f.name);
    let status = 'queued', label = 'En cola';
    if (res) {
      if (res.stage === 'done' || res.ok)        { status = 'done';  label = '✓ Listo'; }
      else if (res.stage === 'error')            { status = 'error'; label = '✗ Error'; }
      else if (res.stage && res.stage !== 'upload') {
        const stageLabel = {convert:'Convirtiendo',process:'Procesando',save:'Guardando'};
        status = 'active'; label = stageLabel[res.stage] || 'Procesando';
      }
    } else if (i === activeIdx) {
      status = 'active'; label = 'Procesando';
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

// ── Historial (localStorage) ────────────────────────────────
function saveToHistory(file) {
  const history = JSON.parse(localStorage.getItem('flh_history') || '[]');
  history.unshift({
    name:    file.name,
    orig:    file.orig,
    size:    file.size,
    url:     file.url,
    batchId: file.batchId,
    date:    new Date().toISOString(),
  });
  // Guardar solo los últimos 50
  localStorage.setItem('flh_history', JSON.stringify(history.slice(0, 50)));
}

function renderHistory() {
  const historyEmpty = document.getElementById('historyEmpty');
  const historyList  = document.getElementById('historyList');
  if (!historyEmpty || !historyList) return;

  const history = JSON.parse(localStorage.getItem('flh_history') || '[]');
  if (history.length === 0) {
    historyEmpty.style.display = '';
    historyList.innerHTML = '';
    return;
  }
  historyEmpty.style.display = 'none';
  historyList.innerHTML = '';

  history.forEach((item, i) => {
    const date = new Date(item.date);
    const dateStr = date.toLocaleDateString('es-ES', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
    const size = item.size ? (item.size / 1024 / 1024).toFixed(1) + ' MB' : '—';
    const div = document.createElement('div');
    div.className = 'history-item';
    div.innerHTML = `
      <span class="history-num">${i + 1}</span>
      <div class="history-icon">
        <svg viewBox="0 0 20 20"><path d="M9 15V5l7-2v10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="15" r="3" stroke="currentColor" stroke-width="1.8"/><circle cx="16" cy="13" r="3" stroke="currentColor" stroke-width="1.8"/></svg>
      </div>
      <div class="history-info">
        <div class="history-name">${item.name}</div>
        <div class="history-meta">WAV · 44.1 kHz · ${size} · ${dateStr}</div>
      </div>
      <span class="history-status">✓ Procesado</span>
      <button class="btn-history-dl" title="Descargar" data-url="${item.url || ''}" data-name="${item.name}" data-batch="${item.batchId || ''}">
        <svg viewBox="0 0 20 20"><path d="M10 3v10M6 9l4 4 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>`;
    historyList.appendChild(div);
  });

  // Descargar desde historial
  historyList.querySelectorAll('.btn-history-dl').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.url) {
        const a = document.createElement('a');
        a.href = btn.dataset.url;
        a.download = btn.dataset.name;
        a.click();
      } else if (btn.dataset.batch) {
        window.location.href = `${API_BASE}/batch/${btn.dataset.batch}/download`;
      } else {
        alert('Archivo no disponible. Vuelve a procesarlo.');
      }
    });
  });
}

// Limpiar historial
document.getElementById('btnHistoryClear')?.addEventListener('click', () => {
  if (confirm('¿Limpiar todo el historial?')) {
    localStorage.removeItem('flh_history');
    renderHistory();
  }
});

// Ajustes — sincronizar con controles del procesador
document.getElementById('settingLevel')?.addEventListener('change', e => {
  const levelSel = document.getElementById('level');
  if (levelSel) levelSel.value = e.target.value;
});
document.getElementById('settingBpm')?.addEventListener('change', e => {
  const bpmInput = document.getElementById('bpm');
  if (bpmInput) bpmInput.value = e.target.value;
});

// ── Añadir a completadas (col 3) ────────────────────────────
function addDone({ name, size, url, orig, batchId }) {
  doneFiles.push({ name, size, url, orig, batchId });
  totalProcessed++;
  statToday.textContent = totalProcessed;
  doneBadge.textContent = doneFiles.length + ' completadas';
  // Guardar en historial
  saveToHistory({ name, size, url, orig, batchId });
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

// ── Nav tabs ────────────────────────────────────────────────
const VIEWS = {
  processor: document.getElementById('viewProcessor'),
  history:   document.getElementById('viewHistory'),
  settings:  document.getElementById('viewSettings'),
  presets:   document.getElementById('viewPresets'),
};

document.querySelectorAll('.nav-tab').forEach(t => {
  t.addEventListener('click', () => {
    const tab = t.dataset.tab;
    // Activar tab
    document.querySelectorAll('.nav-tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    // Mostrar vista
    Object.entries(VIEWS).forEach(([key, el]) => {
      if (el) el.style.display = key === tab ? '' : 'none';
    });
    // Si es historial, renderizarlo
    if (tab === 'history') renderHistory();
  });
});
