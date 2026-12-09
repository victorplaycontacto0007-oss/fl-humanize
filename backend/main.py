"""
FL Humanize — Backend API v2
FastAPI server con soporte de procesamiento por lotes.
- /process      : procesa un solo archivo
- /process-batch: recibe multiples .wav, los procesa uno a uno,
                  devuelve un ZIP con todos los resultados
- /batch/{id}   : SSE stream del progreso en tiempo real
"""
import os
import uuid
import shutil
import subprocess
import tempfile
import zipfile
import asyncio
import json
from pathlib import Path
from typing import Dict
from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

app = FastAPI(title='FL Humanize API', version='2.0')

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_methods=['*'],
    allow_headers=['*'],
)

# ---------------------------------------------------------------------------
# Rutas de binarios
# ---------------------------------------------------------------------------
_BASE = Path(__file__).parent
_BIN  = _BASE / 'bin'

def _resolve(tool):
    local = _BIN / (tool + ('.exe' if os.name == 'nt' else ''))
    if local.exists():
        return str(local)
    return shutil.which(tool) or tool

FFMPEG  = _resolve('ffmpeg')
FFPROBE = _resolve('ffprobe')

# ---------------------------------------------------------------------------
# Estado de trabajos en memoria (suficiente para plan free)
# ---------------------------------------------------------------------------
# { job_id: { 'total': N, 'done': N, 'current': str, 'status': str,
#             'results': [...], 'zip_path': str, 'tmp_dir': str } }
JOBS: Dict[str, dict] = {}

# ---------------------------------------------------------------------------
# Niveles
# ---------------------------------------------------------------------------
LEVELS = {
    'Suave': dict(
        pitch_st=1.0, speed=1.0, gate_thresh=-28,
        comp_thresh=-22, comp_ratio=2.0, comp_attack=10, comp_release=300,
        desser_freq=13932, desser_thresh=-28,
        eq3_low=1.5, eq3_mid=0.3, eq3_high=0.2,
        delay1_time=100, delay1_fb=0.20, delay1_hp=200, delay1_lp=4000, delay1_wet=0.08,
        geq_bands=dict(b100=1, b200=0, b400=0, b800=0, b1600=-1, b3200=0, b6400=0),
        reverb_mix=0.12, reverb_size=0.40,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.08, delay2_vol=1.2,
        target_lufs=-14.0,
    ),
    'Moderado': dict(
        pitch_st=2.0, speed=1.0, gate_thresh=-24,
        comp_thresh=-20, comp_ratio=2.5, comp_attack=8, comp_release=220,
        desser_freq=13932, desser_thresh=-26,
        eq3_low=2.0, eq3_mid=0.5, eq3_high=0.3,
        delay1_time=130, delay1_fb=0.25, delay1_hp=200, delay1_lp=4000, delay1_wet=0.10,
        geq_bands=dict(b100=1, b200=1, b400=0, b800=0, b1600=-1, b3200=0, b6400=0),
        reverb_mix=0.18, reverb_size=0.50,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.12, delay2_vol=1.5,
        target_lufs=-12.0,
    ),
    'Avanzado': dict(
        pitch_st=3.0, speed=1.0, gate_thresh=-20,
        comp_thresh=-18, comp_ratio=3.5, comp_attack=5, comp_release=180,
        desser_freq=13932, desser_thresh=-22,
        eq3_low=2.5, eq3_mid=0.8, eq3_high=0.5,
        delay1_time=160, delay1_fb=0.30, delay1_hp=200, delay1_lp=4000, delay1_wet=0.12,
        geq_bands=dict(b100=1, b200=1, b400=1, b800=0, b1600=-2, b3200=0, b6400=0),
        reverb_mix=0.22, reverb_size=0.55,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.15, delay2_vol=1.8,
        target_lufs=-10.0,
    ),
}

# ---------------------------------------------------------------------------
# Motor
# ---------------------------------------------------------------------------

def build_chain(lvl: dict, bpm: float) -> list:
    p = lvl
    pitch_sc   = 2 ** (p['pitch_st'] / 12)
    pitch_filt = 'rubberband=tempo=1.0:pitch={:.6f}'.format(pitch_sc)

    speed      = p['speed']
    speed_filt = 'atempo={:.4f}'.format(speed) if speed != 1.0 else None

    gate   = 'agate=threshold={:.1f}dB:attack=5:release=200:ratio=10'.format(p['gate_thresh'])
    comp   = ('acompressor=threshold={th}dB:ratio={r}:attack={a}'
              ':release={rel}:makeup=1:knee=4').format(
        th=p['comp_thresh'], r=p['comp_ratio'],
        a=p['comp_attack'],  rel=p['comp_release'])
    desser = 'equalizer=f={f}:width_type=q:width=3.0:g={g:.1f}'.format(
        f=p['desser_freq'], g=max(-6, p['desser_thresh'] / 5))
    eq3    = ','.join([
        'lowshelf=f=250:width_type=s:width=1:g={:.1f}'.format(p['eq3_low']),
        'equalizer=f=1000:width_type=o:width=2:g={:.1f}'.format(p['eq3_mid']),
        'highshelf=f=4000:width_type=s:width=1:g={:.1f}'.format(p['eq3_high']),
    ])

    d1t    = p['delay1_time']
    d1w    = p['delay1_wet']
    delay1 = ('aecho=in_gain=1.0:out_gain=1.0'
               ':delays={}|{}:decays={:.3f}|{:.3f}').format(
        d1t, int(d1t * 1.15), d1w, d1w * 0.7)
    df1    = 'highpass=f={},lowpass=f={}'.format(p['delay1_hp'], p['delay1_lp'])

    gb  = p['geq_bands']
    geq = ','.join([
        'equalizer=f=100:width_type=o:width=1:g={:.1f}'.format(gb['b100']),
        'equalizer=f=200:width_type=o:width=1:g={:.1f}'.format(gb['b200']),
        'equalizer=f=400:width_type=o:width=1:g={:.1f}'.format(gb['b400']),
        'equalizer=f=800:width_type=o:width=1:g={:.1f}'.format(gb['b800']),
        'equalizer=f=1600:width_type=o:width=1:g={:.1f}'.format(gb['b1600']),
        'equalizer=f=3200:width_type=o:width=1:g={:.1f}'.format(gb['b3200']),
        'equalizer=f=6400:width_type=o:width=1:g={:.1f}'.format(gb['b6400']),
    ])

    rev_mix = p['reverb_mix']
    rev_d1  = int(20 + p['reverb_size'] * 60)
    reverb  = ('aecho=in_gain={dry:.3f}:out_gain=1.0'
               ':delays={d1}|{d2}|{d3}:decays={w1:.3f}|{w2:.3f}|{w3:.3f}').format(
        dry=1.0 - rev_mix * 0.3,
        d1=rev_d1, d2=int(rev_d1*1.5), d3=int(rev_d1*2.3),
        w1=rev_mix, w2=rev_mix*0.5, w3=rev_mix*0.25)

    beat_ms = int(60000 / bpm / 2)
    d2w     = p['delay2_wet']
    delay2  = ('aecho=in_gain=1.0:out_gain={vol:.3f}'
               ':delays={dL}|{dR}:decays={w:.3f}|{w2:.3f}').format(
        vol=p['delay2_vol'] / 2,
        dL=beat_ms, dR=int(beat_ms * 1.07),
        w=d2w, w2=d2w * p['delay2_spread'])

    loudnorm = 'loudnorm=I={:.1f}:TP=-0.3:LRA=11:print_format=none'.format(p['target_lufs'])
    limiter  = 'alimiter=limit=0.98:attack=5:release=50:level=0'
    dither   = 'aresample=resampler=swr:precision=28:dither_method=triangular'

    chain = [pitch_filt]
    if speed_filt:
        chain.append(speed_filt)
    chain += [gate, comp, desser, eq3, delay1, df1, geq,
              reverb, delay2, loudnorm, limiter, 'aresample=44100', dither]
    return chain


def process_file(src: str, dst: str, level: str, bpm: float):
    lvl   = LEVELS.get(level, LEVELS['Moderado'])
    chain = build_chain(lvl, bpm)
    cmd   = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
             '-i', src, '-af', ','.join(chain), '-c:a', 'pcm_s24le', dst]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[-400:])

# ---------------------------------------------------------------------------
# Endpoints — archivo unico
# ---------------------------------------------------------------------------

@app.get('/health')
def health():
    return {'status': 'ok'}


@app.post('/process')
async def process(
    file:  UploadFile = File(...),
    level: str        = Form(default='Moderado'),
    bpm:   float      = Form(default=120.0),
):
    if not file.filename.lower().endswith('.wav'):
        raise HTTPException(400, 'Solo se aceptan archivos .wav')
    if level not in LEVELS:
        raise HTTPException(400, 'Nivel invalido')
    if not (40 <= bpm <= 300):
        raise HTTPException(400, 'BPM entre 40 y 300')

    tmp = tempfile.mkdtemp()
    try:
        src = os.path.join(tmp, 'in.wav')
        dst = os.path.join(tmp, 'out.wav')
        content = await file.read()
        if len(content) > 150 * 1024 * 1024:
            raise HTTPException(413, 'Maximo 150 MB por archivo')
        with open(src, 'wb') as f:
            f.write(content)
        process_file(src, dst, level, bpm)
        base = Path(file.filename).stem
        return FileResponse(dst, media_type='audio/wav',
                            filename=base + '_humanized.wav')
    except HTTPException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    except Exception as e:
        shutil.rmtree(tmp, ignore_errors=True)
        raise HTTPException(500, str(e))

# ---------------------------------------------------------------------------
# Endpoints — lote
# ---------------------------------------------------------------------------

@app.post('/process-batch')
async def process_batch(
    files: list[UploadFile] = File(...),
    level: str              = Form(default='Moderado'),
    bpm:   float            = Form(default=120.0),
):
    if not files:
        raise HTTPException(400, 'No se recibieron archivos')
    if level not in LEVELS:
        raise HTTPException(400, 'Nivel invalido')
    if not (40 <= bpm <= 300):
        raise HTTPException(400, 'BPM entre 40 y 300')

    # Validar que todos sean .wav y no superen limite
    total_size = 0
    for f in files:
        if not f.filename.lower().endswith('.wav'):
            raise HTTPException(400, '{} no es un .wav'.format(f.filename))
        total_size += f.size or 0
    if total_size > 500 * 1024 * 1024:
        raise HTTPException(413, 'El lote supera 500 MB en total')

    # Crear job
    job_id  = str(uuid.uuid4())
    tmp_dir = tempfile.mkdtemp()
    JOBS[job_id] = {
        'total':    len(files),
        'done':     0,
        'current':  '',
        'status':   'processing',
        'results':  [],
        'zip_path': None,
        'tmp_dir':  tmp_dir,
        'error':    None,
    }

    # Guardar todos los archivos en disco
    saved = []
    for f in files:
        content = await f.read()
        path = os.path.join(tmp_dir, 'in_' + f.filename)
        with open(path, 'wb') as fh:
            fh.write(content)
        saved.append((f.filename, path))

    # Procesar en background
    asyncio.create_task(_batch_worker(job_id, saved, level, bpm, tmp_dir))

    return {'job_id': job_id, 'total': len(files)}


async def _batch_worker(job_id: str, files: list, level: str, bpm: float, tmp_dir: str):
    job      = JOBS[job_id]
    out_dir  = os.path.join(tmp_dir, 'out')
    os.makedirs(out_dir, exist_ok=True)

    for name, src in files:
        base = Path(name).stem
        dst  = os.path.join(out_dir, base + '_humanized.wav')
        job['current'] = name
        try:
            await asyncio.to_thread(process_file, src, dst, level, bpm)
            job['results'].append({'name': name, 'ok': True})
        except Exception as e:
            job['results'].append({'name': name, 'ok': False, 'error': str(e)})
        job['done'] += 1

    # Crear ZIP
    zip_path = os.path.join(tmp_dir, 'humanized_batch.zip')
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
        for f in os.listdir(out_dir):
            zf.write(os.path.join(out_dir, f), f)

    job['zip_path'] = zip_path
    job['status']   = 'done'
    job['current']  = ''


@app.get('/batch/{job_id}/progress')
async def batch_progress(job_id: str):
    """SSE stream — envia eventos de progreso en tiempo real."""
    if job_id not in JOBS:
        raise HTTPException(404, 'Job no encontrado')

    async def event_stream():
        while True:
            job = JOBS.get(job_id)
            if not job:
                break
            data = {
                'total':   job['total'],
                'done':    job['done'],
                'current': job['current'],
                'status':  job['status'],
                'results': job['results'],
            }
            yield 'data: {}\n\n'.format(json.dumps(data))
            if job['status'] == 'done':
                break
            await asyncio.sleep(0.5)

    return StreamingResponse(event_stream(),
                             media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache',
                                      'X-Accel-Buffering': 'no'})


@app.get('/batch/{job_id}/download')
async def batch_download(job_id: str):
    """Descarga el ZIP con todos los archivos procesados."""
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, 'Job no encontrado')
    if job['status'] != 'done':
        raise HTTPException(425, 'El procesamiento no ha terminado aun')
    if not job['zip_path'] or not os.path.exists(job['zip_path']):
        raise HTTPException(500, 'ZIP no encontrado')
    return FileResponse(job['zip_path'], media_type='application/zip',
                        filename='fl_humanize_batch.zip')


# Servir frontend
_FRONTEND = _BASE.parent / 'frontend'
if _FRONTEND.exists():
    app.mount('/', StaticFiles(directory=str(_FRONTEND), html=True), name='static')


if __name__ == '__main__':
    import uvicorn
    uvicorn.run('main:app', host='0.0.0.0', port=8000, reload=False)
