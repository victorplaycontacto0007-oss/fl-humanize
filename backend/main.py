"""
FL Humanize — Backend API v4
Soporta MP3/WAV/FLAC/M4A, conversion automatica a WAV,
procesamiento con preset BandLab, almacenamiento en Supabase
y progreso en tiempo real via SSE con 5 etapas.
"""
import os
import re
import uuid
import shutil
import subprocess
import tempfile
import zipfile
import asyncio
import json
from pathlib import Path
from typing import Optional
from fastapi import FastAPI, File, UploadFile, Form, HTTPException, Depends, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

app = FastAPI(title='FL Humanize API', version='4.0')

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_methods=['*'],
    allow_headers=['*'],
)

# ---------------------------------------------------------------------------
# Supabase (opcional — si no hay credenciales, se salta el guardado)
# ---------------------------------------------------------------------------
SUPABASE_URL    = os.environ.get('SUPABASE_URL', '')
SUPABASE_KEY    = os.environ.get('SUPABASE_KEY', '')
SUPABASE_BUCKET = os.environ.get('SUPABASE_BUCKET', 'fl-humanize')
_supa = None

def get_supabase():
    global _supa
    if _supa is None and SUPABASE_URL and SUPABASE_KEY:
        try:
            from supabase import create_client
            _supa = create_client(SUPABASE_URL, SUPABASE_KEY)
        except Exception:
            _supa = None
    return _supa


def upload_to_supabase(local_path: str, remote_name: str) -> Optional[str]:
    """Sube un archivo a Supabase Storage. Devuelve la URL publica o None."""
    sb = get_supabase()
    if not sb:
        return None
    try:
        with open(local_path, 'rb') as f:
            data = f.read()
        sb.storage.from_(SUPABASE_BUCKET).upload(
            path=remote_name,
            file=data,
            file_options={'content-type': 'audio/wav', 'upsert': 'true'},
        )
        res = sb.storage.from_(SUPABASE_BUCKET).get_public_url(remote_name)
        return res
    except Exception:
        return None

# ---------------------------------------------------------------------------
# Binarios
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
# Estado de trabajos
# ---------------------------------------------------------------------------
# job = {
#   total, done, status, error,
#   files: [ { name, stage, pct, ok, error, url } ],
#   zip_path, tmp_dir
# }
JOBS = {}

STAGES = ['upload', 'convert', 'process', 'save', 'done']
STAGE_LABELS = {
    'upload':  'Subiendo canción',
    'convert': 'Convirtiendo MP3 a WAV',
    'process': 'Procesando y humanizando',
    'save':    'Guardando en Supabase',
    'done':    'Completado',
}

# ---------------------------------------------------------------------------
# Niveles
# ---------------------------------------------------------------------------
LEVELS = {
    'Suave': dict(
        pitch_st=2.0, speed=1.0, time_stretch=0.97, sr_mid=48000, sat_drive=1.8,
        gate_thresh=-28, comp_thresh=-22, comp_ratio=2.0, comp_attack=10, comp_release=300,
        desser_freq=13932, desser_thresh=-28,
        eq3_low=1.5, eq3_mid=0.3, eq3_high=0.2,
        delay1_time=100, delay1_fb=0.20, delay1_hp=200, delay1_lp=4000, delay1_wet=0.08,
        geq_bands=dict(b100=1,b200=0,b400=0,b800=0,b1600=-1,b3200=0,b6400=0),
        reverb_mix=0.12, reverb_size=0.40,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.08, delay2_vol=1.2,
    ),
    'Moderado': dict(
        pitch_st=3.0, speed=1.0, time_stretch=0.97, sr_mid=48000, sat_drive=3.0,
        gate_thresh=-24, comp_thresh=-20, comp_ratio=2.5, comp_attack=8, comp_release=220,
        desser_freq=13932, desser_thresh=-26,
        eq3_low=2.0, eq3_mid=0.5, eq3_high=0.3,
        delay1_time=130, delay1_fb=0.25, delay1_hp=200, delay1_lp=4000, delay1_wet=0.10,
        geq_bands=dict(b100=1,b200=1,b400=0,b800=0,b1600=-1,b3200=0,b6400=0),
        reverb_mix=0.18, reverb_size=0.50,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.12, delay2_vol=1.5,
    ),
    'Avanzado': dict(
        pitch_st=4.0, speed=1.0, time_stretch=0.95, sr_mid=48000, sat_drive=5.0,
        gate_thresh=-20, comp_thresh=-18, comp_ratio=3.5, comp_attack=5, comp_release=180,
        desser_freq=13932, desser_thresh=-22,
        eq3_low=2.5, eq3_mid=0.8, eq3_high=0.5,
        delay1_time=160, delay1_fb=0.30, delay1_hp=200, delay1_lp=4000, delay1_wet=0.12,
        geq_bands=dict(b100=1,b200=1,b400=1,b800=0,b1600=-2,b3200=0,b6400=0),
        reverb_mix=0.22, reverb_size=0.55,
        delay2_beat=0.5, delay2_spread=0.85, delay2_wet=0.15, delay2_vol=1.8,
    ),
}

# ---------------------------------------------------------------------------
# Motor de audio
# ---------------------------------------------------------------------------

def convert_to_wav(src: str, dst: str):
    """Convierte cualquier formato a WAV PCM 16-bit 44100 Hz."""
    cmd = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
           '-i', src, '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '2', dst]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError('Conversion fallida: ' + r.stderr.strip()[-300:])


# ---------------------------------------------------------------------------
# Masterizacion en dos pasadas
# ---------------------------------------------------------------------------
TARGET_LUFS = -9.6
TARGET_TP   = -2.0
TARGET_LRA  = 11.0


def _loudnorm_pass1(src: str) -> dict:
    cmd = [FFMPEG, '-hide_banner', '-i', src,
           '-af', 'loudnorm=I={I}:TP={TP}:LRA={LRA}:print_format=json'.format(
               I=TARGET_LUFS, TP=TARGET_TP, LRA=TARGET_LRA),
           '-f', 'null', '-']
    r = subprocess.run(cmd, capture_output=True, text=True)
    m = re.search(r'\{[^{}]+\}', r.stderr, re.DOTALL)
    if not m:
        raise RuntimeError('loudnorm pass1 sin JSON')
    return json.loads(m.group())


def _loudnorm_pass2_filter(stats: dict) -> str:
    return (
        'loudnorm=I={I}:TP={TP}:LRA={LRA}'
        ':measured_I={mi}:measured_TP={mtp}'
        ':measured_LRA={mlra}:measured_thresh={mt}'
        ':offset={off}:linear=true:print_format=none'
    ).format(
        I=TARGET_LUFS, TP=TARGET_TP, LRA=TARGET_LRA,
        mi=stats['input_i'], mtp=stats['input_tp'],
        mlra=stats['input_lra'], mt=stats['input_thresh'],
        off=stats.get('target_offset', '0.0'),
    )


def _adaptive_eq(src: str) -> str:
    bands = [
        ('sub',      'lowpass=f=80'),
        ('bass',     'highpass=f=80,lowpass=f=250'),
        ('low_mid',  'highpass=f=250,lowpass=f=1000'),
        ('mid',      'highpass=f=1000,lowpass=f=4000'),
        ('presence', 'highpass=f=4000,lowpass=f=8000'),
        ('air',      'highpass=f=8000'),
    ]
    targets = {'sub':-28,'bass':-22,'low_mid':-24,'mid':-26,'presence':-32,'air':-38}
    rms = {}
    for name, filt in bands:
        r = subprocess.run(
            [FFMPEG, '-hide_banner', '-i', src,
             '-af', filt + ',astats', '-f', 'null', '-'],
            capture_output=True, text=True)
        for line in r.stderr.splitlines():
            if 'RMS level dB' in line:
                try: rms[name] = float(line.split(':', 1)[1].strip())
                except ValueError: rms[name] = targets[name]
                break
        if name not in rms:
            rms[name] = targets[name]
    eq_parts = []
    band_map = [
        ('sub',100,'o',1),('bass',200,'o',1),('low_mid',500,'o',2),
        ('mid',2000,'o',2),('presence',6000,'o',2),('air',12000,'s',1),
    ]
    for name, freq, wtype, width in band_map:
        diff = targets[name] - rms.get(name, targets[name])
        gain = max(-3.0, min(3.0, diff * 0.5))
        if abs(gain) > 0.3:
            if wtype == 's':
                eq_parts.append('highshelf=f={f}:width_type=s:width=1:g={g:.2f}'.format(
                    f=freq, g=gain))
            else:
                eq_parts.append('equalizer=f={f}:width_type=o:width={w}:g={g:.2f}'.format(
                    f=freq, w=width, g=gain))
    return ','.join(eq_parts) if eq_parts else 'anull'


def _dynamic_compressor(src: str) -> str:
    r = subprocess.run(
        [FFMPEG, '-hide_banner', '-i', src, '-af', 'astats', '-f', 'null', '-'],
        capture_output=True, text=True)
    peak = rms_v = None
    for line in r.stderr.splitlines():
        if 'Peak level dB' in line and peak is None:
            try: peak = float(line.split(':', 1)[1])
            except ValueError: pass
        elif 'RMS level dB' in line and rms_v is None:
            try: rms_v = float(line.split(':', 1)[1])
            except ValueError: pass
    crest     = max(4.0, min(20.0, (peak - rms_v) if (peak and rms_v) else 10.0))
    ratio     = 1.5 + (crest - 4) / 16 * 2.0
    threshold = -18 - (crest - 4) / 16 * 8
    attack    = 20  - (crest - 4) / 16 * 10
    release   = 200 + (crest - 4) / 16 * 150
    makeup    = max(1.0, (abs(threshold) - 18) * (ratio - 1) / ratio * 0.5)
    return ('acompressor=threshold={th:.1f}dB:ratio={r:.2f}'
            ':attack={a:.1f}:release={rel:.1f}:makeup={m:.2f}:knee=6').format(
        th=threshold, r=ratio, a=attack, rel=release, m=makeup)


def process_file(src: str, dst: str, level: str, bpm: float):
    """Procesa un archivo con la cadena completa + masterizacion en dos pasadas."""
    lvl = LEVELS.get(level, LEVELS['Moderado'])
    p   = lvl

    # Parametros de cadena
    pitch_sc   = 2 ** (p['pitch_st'] / 12)
    ts         = p.get('time_stretch', 1.0)
    sr_mid     = p.get('sr_mid', 48000)
    sat_drive  = p.get('sat_drive', 2.0)

    pitch_filt = 'rubberband=tempo=1.0:pitch={:.6f}'.format(pitch_sc)
    ts_filt    = 'rubberband=tempo={:.5f}:pitch=1.0'.format(ts) if ts != 1.0 else None
    sr_up      = 'aresample={}'.format(sr_mid)
    sr_dn      = 'aresample=44100'
    sat_filt   = 'acrusher=level_in={d:.1f}:level_out={o:.3f}:bits=20:mode=log:aa=1'.format(
        d=sat_drive, o=0.5 / max(sat_drive, 1.0))
    speed      = p.get('speed', 1.0)
    speed_filt = 'atempo={:.4f}'.format(speed) if speed != 1.0 else None

    gate  = 'agate=threshold={:.1f}dB:attack=5:release=200:ratio=10'.format(p['gate_thresh'])
    comp  = ('acompressor=threshold={th}dB:ratio={r}:attack={a}'
             ':release={rel}:makeup=1:knee=4').format(
        th=p['comp_thresh'], r=p['comp_ratio'],
        a=p['comp_attack'],  rel=p['comp_release'])
    desser = 'equalizer=f={f}:width_type=q:width=3.0:g={g:.1f}'.format(
        f=p['desser_freq'], g=max(-6, p['desser_thresh'] / 5))
    eq3 = ','.join([
        'lowshelf=f=250:width_type=s:width=1:g={:.1f}'.format(p['eq3_low']),
        'equalizer=f=1000:width_type=o:width=2:g={:.1f}'.format(p['eq3_mid']),
        'highshelf=f=4000:width_type=s:width=1:g={:.1f}'.format(p['eq3_high']),
    ])
    d1t, d1w = p['delay1_time'], p['delay1_wet']
    delay1 = 'aecho=in_gain=1.0:out_gain=1.0:delays={}|{}:decays={:.3f}|{:.3f}'.format(
        d1t, int(d1t*1.15), d1w, d1w*0.7)
    df1 = 'highpass=f={},lowpass=f={}'.format(p['delay1_hp'], p['delay1_lp'])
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
    rm, rd1 = p['reverb_mix'], int(20 + p['reverb_size']*60)
    reverb = ('aecho=in_gain={dry:.3f}:out_gain=1.0'
              ':delays={d1}|{d2}|{d3}:decays={w1:.3f}|{w2:.3f}|{w3:.3f}').format(
        dry=1.0-rm*0.3, d1=rd1, d2=int(rd1*1.5), d3=int(rd1*2.3),
        w1=rm, w2=rm*0.5, w3=rm*0.25)
    bm, d2w = int(60000/bpm/2), p['delay2_wet']
    delay2 = 'aecho=in_gain=1.0:out_gain={vol:.3f}:delays={dL}|{dR}:decays={w:.3f}|{w2:.3f}'.format(
        vol=p['delay2_vol']/2, dL=bm, dR=int(bm*1.07),
        w=d2w, w2=d2w*p['delay2_spread'])

    limiter = 'alimiter=limit=0.98:attack=3:release=30:level=0'
    dither  = 'aresample=resampler=swr:precision=28:dither_method=triangular'

    # EQ adaptativa y compresion dinamica basadas en el audio original
    adaptive_eq = _adaptive_eq(src)
    dyn_comp    = _dynamic_compressor(src)

    # Cadena pre-master (sin loudnorm)
    chain = [sr_up, pitch_filt]
    if ts_filt:    chain.append(ts_filt)
    if speed_filt: chain.append(speed_filt)
    chain += [sat_filt, sr_dn, gate, comp, desser, eq3,
              delay1, df1, geq, reverb, delay2,
              adaptive_eq, dyn_comp, limiter]

    # Pasada 1: procesar a tmp para medir loudness
    tmp = dst + '.premix.wav'
    r1  = subprocess.run(
        [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
         '-i', src, '-af', ','.join(chain), '-c:a', 'pcm_s16le', '-ar', '44100', tmp],
        capture_output=True, text=True)
    if r1.returncode != 0 or not os.path.exists(tmp):
        raise RuntimeError('pre-master: ' + r1.stderr.strip()[-300:])

    # Medir loudness
    ln_stats  = _loudnorm_pass1(tmp)
    ln_filter = _loudnorm_pass2_filter(ln_stats)
    try: os.remove(tmp)
    except OSError: pass

    # Pasada 2: cadena completa con loudnorm preciso
    chain_final = chain + [ln_filter, limiter, 'aresample=44100', dither]
    r2 = subprocess.run(
        [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
         '-i', src, '-af', ','.join(chain_final), '-c:a', 'pcm_s24le', '-ar', '44100', dst],
        capture_output=True, text=True)
    if r2.returncode != 0:
        raise RuntimeError(r2.stderr.strip()[-400:])

# ---------------------------------------------------------------------------
# Helpers de jobs
# ---------------------------------------------------------------------------

_bearer = HTTPBearer(auto_error=False)

async def require_auth(
    request: Request,
    creds: HTTPAuthorizationCredentials = Depends(_bearer)
):
    """Verifica JWT de Supabase. Si Supabase no está configurado, permite todo."""
    if not SUPABASE_URL or not SUPABASE_KEY:
        return  # Supabase no configurado — sin restricción
    if not creds:
        raise HTTPException(401, 'No autenticado. Inicia sesión.')
    sb = get_supabase()
    if not sb:
        return
    try:
        user = sb.auth.get_user(creds.credentials)
        if not user or not user.user:
            raise HTTPException(401, 'Sesión inválida. Inicia sesión de nuevo.')
    except Exception:
        raise HTTPException(401, 'Token inválido. Inicia sesión de nuevo.')



    return {
        'name':  name,
        'stage': 'upload',   # upload | convert | process | save | done | error
        'pct':   0,
        'ok':    False,
        'error': None,
        'url':   None,       # URL de Supabase si se guardo
        'size':  None,
    }


def emit(job: dict) -> str:
    return 'data: {}\n\n'.format(json.dumps({
        'total':   job['total'],
        'done':    job['done'],
        'status':  job['status'],
        'files':   job['files'],
        'zip_path': bool(job.get('zip_path')),
    }))

# ---------------------------------------------------------------------------
# Worker de un archivo con etapas
# ---------------------------------------------------------------------------

async def process_one_staged(job: dict, file_state: dict,
                              raw_path: str, out_dir: str,
                              level: str, bpm: float):
    name  = file_state['name']
    base  = Path(name).stem
    ext   = Path(name).suffix.lower()
    is_mp3 = ext in ('.mp3', '.flac', '.m4a', '.aac', '.ogg')

    wav_path = raw_path
    out_path = os.path.join(out_dir, base + '_humanized.wav')

    try:
        # ── Etapa 1: subida ya hecha (marcamos completada) ──────────────
        file_state['stage'] = 'upload'
        file_state['pct']   = 100

        # ── Etapa 2: convertir si no es WAV ────────────────────────────
        if is_mp3:
            file_state['stage'] = 'convert'
            file_state['pct']   = 0
            wav_path = raw_path.rsplit('.', 1)[0] + '_conv.wav'
            await asyncio.to_thread(convert_to_wav, raw_path, wav_path)
            file_state['pct'] = 100
        else:
            file_state['stage'] = 'convert'
            file_state['pct']   = 100   # skip — ya es WAV

        # ── Etapa 3: procesar ───────────────────────────────────────────
        file_state['stage'] = 'process'
        file_state['pct']   = 0
        await asyncio.to_thread(process_file, wav_path, out_path, level, bpm)
        file_state['pct']   = 100

        # ── Etapa 4: guardar en Supabase ────────────────────────────────
        file_state['stage'] = 'save'
        file_state['pct']   = 0
        remote_name = '{}/{}'.format(str(uuid.uuid4())[:8], base + '_humanized.wav')
        pub_url = await asyncio.to_thread(upload_to_supabase, out_path, remote_name)
        file_state['url']  = pub_url
        file_state['pct']  = 100

        # ── Etapa 5: done ───────────────────────────────────────────────
        file_state['stage'] = 'done'
        file_state['pct']   = 100
        file_state['ok']    = True
        file_state['size']  = os.path.getsize(out_path)

    except Exception as e:
        file_state['stage'] = 'error'
        file_state['error'] = str(e)[:200]

    job['done'] += 1

# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@app.get('/health')
def health():
    sb = 'conectado' if get_supabase() else 'no configurado'
    return {'status': 'ok', 'supabase': sb}


@app.get('/config')
def config():
    """Expone credenciales publicas de Supabase al frontend."""
    return JSONResponse({
        'supabase_url': SUPABASE_URL,
        'supabase_key': SUPABASE_KEY,
    })


@app.post('/process')
async def process_single(
    file:  UploadFile = File(...),
    level: str        = Form(default='Moderado'),
    bpm:   float      = Form(default=120.0),
):
    """Archivo unico — devuelve WAV directo."""
    ext = Path(file.filename).suffix.lower()
    if ext not in ('.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg'):
        raise HTTPException(400, 'Formato no soportado')
    if level not in LEVELS:
        raise HTTPException(400, 'Nivel invalido')
    if not 40 <= bpm <= 300:
        raise HTTPException(400, 'BPM entre 40 y 300')

    tmp = tempfile.mkdtemp()
    try:
        raw  = os.path.join(tmp, 'in' + ext)
        wav  = os.path.join(tmp, 'in.wav')
        out  = os.path.join(tmp, 'out.wav')
        content = await file.read()
        if len(content) > 150*1024*1024:
            raise HTTPException(413, 'Maximo 150 MB')
        with open(raw, 'wb') as f: f.write(content)
        if ext != '.wav':
            await asyncio.to_thread(convert_to_wav, raw, wav)
        else:
            wav = raw
        await asyncio.to_thread(process_file, wav, out, level, bpm)
        base = Path(file.filename).stem
        return FileResponse(out, media_type='audio/wav',
                            filename=base+'_humanized.wav')
    except HTTPException:
        shutil.rmtree(tmp, ignore_errors=True); raise
    except Exception as e:
        shutil.rmtree(tmp, ignore_errors=True)
        raise HTTPException(500, str(e))


@app.post('/process-batch')
async def process_batch(
    files: list[UploadFile] = File(...),
    level: str              = Form(default='Moderado'),
    bpm:   float            = Form(default=120.0),
):
    try:
        if not files:
            raise HTTPException(400, 'Sin archivos')
        if level not in LEVELS:
            raise HTTPException(400, 'Nivel invalido')
        if not 40 <= bpm <= 300:
            raise HTTPException(400, 'BPM entre 40 y 300')

        total_size = sum(f.size or 0 for f in files)
        if total_size > 500*1024*1024:
            raise HTTPException(413, 'Lote supera 500 MB')

        job_id  = str(uuid.uuid4())
        tmp_dir = tempfile.mkdtemp()
        out_dir = os.path.join(tmp_dir, 'out')
        os.makedirs(out_dir)

        file_states = []
        saved_files = []
        for f in files:
            ext = Path(f.filename).suffix.lower()
            if ext not in ('.wav', '.mp3', '.flac', '.m4a', '.aac', '.ogg'):
                continue
            content = await f.read()
            if not content:
                continue
            raw = os.path.join(tmp_dir, 'in_' + f.filename)
            with open(raw, 'wb') as fh:
                fh.write(content)
            fs = new_file_state(f.filename)
            file_states.append(fs)
            saved_files.append((fs, raw))

        if not file_states:
            raise HTTPException(400, 'Ningun archivo valido en el lote')

        JOBS[job_id] = {
            'total':    len(file_states),
            'done':     0,
            'status':   'processing',
            'files':    file_states,
            'zip_path': None,
            'tmp_dir':  tmp_dir,
        }

        asyncio.create_task(
            _batch_worker(job_id, saved_files, out_dir, level, bpm, tmp_dir))

        return {'job_id': job_id, 'total': len(file_states)}

    except HTTPException:
        raise
    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        raise HTTPException(500, f'Error interno: {str(e)} | {tb[-300:]}')


async def _batch_worker(job_id, saved_files, out_dir, level, bpm, tmp_dir):
    job = JOBS[job_id]
    for fs, raw in saved_files:
        await process_one_staged(job, fs, raw, out_dir, level, bpm)

    # ZIP
    zip_path = os.path.join(tmp_dir, 'humanized_batch.zip')
    ok_files = [f for f in os.listdir(out_dir) if f.endswith('.wav')]
    if ok_files:
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
            for fn in ok_files:
                zf.write(os.path.join(out_dir, fn), fn)
        job['zip_path'] = zip_path

    job['status'] = 'done'


@app.get('/batch/{job_id}/progress')
async def batch_progress(job_id: str):
    if job_id not in JOBS:
        raise HTTPException(404, 'Job no encontrado')
    job = JOBS[job_id]

    async def stream():
        while True:
            yield emit(job)
            if job['status'] == 'done':
                break
            await asyncio.sleep(0.4)

    return StreamingResponse(stream(), media_type='text/event-stream',
                             headers={'Cache-Control':'no-cache',
                                      'X-Accel-Buffering':'no'})


@app.get('/batch/{job_id}/download')
async def batch_download(job_id: str):
    job = JOBS.get(job_id)
    if not job: raise HTTPException(404, 'Job no encontrado')
    if job['status'] != 'done': raise HTTPException(425, 'No terminado')
    if not job.get('zip_path'): raise HTTPException(500, 'ZIP no disponible')
    return FileResponse(job['zip_path'], media_type='application/zip',
                        filename='fl_humanize_batch.zip')


@app.get('/batch/{job_id}/file/{filename}')
async def download_single_file(job_id: str, filename: str):
    """Descarga un archivo individual del lote."""
    job = JOBS.get(job_id)
    if not job: raise HTTPException(404, 'Job no encontrado')
    p = os.path.join(job['tmp_dir'], 'out', filename)
    if not os.path.exists(p): raise HTTPException(404, 'Archivo no encontrado')
    return FileResponse(p, media_type='audio/wav', filename=filename)


# Servir frontend
_FRONTEND = _BASE.parent / 'frontend'
if _FRONTEND.exists():
    app.mount('/', StaticFiles(directory=str(_FRONTEND), html=True), name='static')

if __name__ == '__main__':
    import uvicorn
    uvicorn.run('main:app', host='0.0.0.0', port=8000, reload=False)
