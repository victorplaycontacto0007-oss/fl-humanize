"""
FL Humanize — Backend API
FastAPI server que recibe un .wav, aplica la cadena de efectos
del preset BandLab y devuelve el archivo procesado.
"""
import os
import uuid
import shutil
import subprocess
import tempfile
from pathlib import Path
from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

app = FastAPI(title='FL Humanize API', version='6.0')

app.add_middleware(
    CORSMiddleware,
    allow_origins=['*'],
    allow_methods=['*'],
    allow_headers=['*'],
)

# ---------------------------------------------------------------------------
# Rutas de binarios (en Render se instala ffmpeg via apt)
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
# Niveles (mismos que la app de escritorio)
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
# Motor de procesamiento (misma logica que la app de escritorio)
# ---------------------------------------------------------------------------

def build_chain(lvl: dict, bpm: float) -> list:
    p = lvl
    pitch_sc = 2 ** (p['pitch_st'] / 12)
    pitch_filt = 'rubberband=tempo=1.0:pitch={:.6f}'.format(pitch_sc)

    speed = p['speed']
    speed_filt = None
    if speed != 1.0:
        speed_filt = 'atempo={:.4f}'.format(speed)

    gate = 'agate=threshold={:.1f}dB:attack=5:release=200:ratio=10'.format(p['gate_thresh'])
    comp = ('acompressor=threshold={th}dB:ratio={r}:attack={a}'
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

    d1t = p['delay1_time']
    d1w = p['delay1_wet']
    delay1 = ('aecho=in_gain=1.0:out_gain=1.0'
               ':delays={}|{}:decays={:.3f}|{:.3f}').format(
        d1t, int(d1t * 1.15), d1w, d1w * 0.7)
    delay1_filt = 'highpass=f={},lowpass=f={}'.format(p['delay1_hp'], p['delay1_lp'])

    gb = p['geq_bands']
    geq = ','.join([
        'equalizer=f=100:width_type=o:width=1:g={:.1f}'.format(gb['b100']),
        'equalizer=f=200:width_type=o:width=1:g={:.1f}'.format(gb['b200']),
        'equalizer=f=400:width_type=o:width=1:g={:.1f}'.format(gb['b400']),
        'equalizer=f=800:width_type=o:width=1:g={:.1f}'.format(gb['b800']),
        'equalizer=f=1600:width_type=o:width=1:g={:.1f}'.format(gb['b1600']),
        'equalizer=f=3200:width_type=o:width=1:g={:.1f}'.format(gb['b3200']),
        'equalizer=f=6400:width_type=o:width=1:g={:.1f}'.format(gb['b6400']),
    ])

    rev_mix  = p['reverb_mix']
    rev_size = p['reverb_size']
    rev_d1   = int(20 + rev_size * 60)
    reverb = ('aecho=in_gain={dry:.3f}:out_gain=1.0'
              ':delays={d1}|{d2}|{d3}:decays={w1:.3f}|{w2:.3f}|{w3:.3f}').format(
        dry=1.0 - rev_mix * 0.3,
        d1=rev_d1, d2=int(rev_d1 * 1.5), d3=int(rev_d1 * 2.3),
        w1=rev_mix, w2=rev_mix * 0.5, w3=rev_mix * 0.25)

    beat_ms  = int(60000 / bpm / 2)
    d2_wet   = p['delay2_wet']
    d2_vol   = p['delay2_vol']
    delay2 = ('aecho=in_gain=1.0:out_gain={vol:.3f}'
               ':delays={dL}|{dR}:decays={w:.3f}|{w2:.3f}').format(
        vol=d2_vol / 2,
        dL=beat_ms, dR=int(beat_ms * 1.07),
        w=d2_wet, w2=d2_wet * p['delay2_spread'])

    loudnorm = 'loudnorm=I={:.1f}:TP=-0.3:LRA=11:print_format=none'.format(p['target_lufs'])
    limiter  = 'alimiter=limit=0.98:attack=5:release=50:level=0'
    dither   = 'aresample=resampler=swr:precision=28:dither_method=triangular'

    chain = [pitch_filt]
    if speed_filt:
        chain.append(speed_filt)
    chain += [gate, comp, desser, eq3, delay1, delay1_filt, geq,
              reverb, delay2, loudnorm, limiter, 'aresample=44100', dither]
    return chain


def process_audio(src: str, dst: str, level: str, bpm: float):
    lvl   = LEVELS.get(level, LEVELS['Moderado'])
    chain = build_chain(lvl, bpm)
    cmd   = [FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
             '-i', src, '-af', ','.join(chain), '-c:a', 'pcm_s24le', dst]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[-500:])

# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@app.get('/health')
def health():
    return {'status': 'ok', 'ffmpeg': shutil.which(FFMPEG) or FFMPEG}


@app.post('/process')
async def process(
    file:  UploadFile = File(...),
    level: str        = Form(default='Moderado'),
    bpm:   float      = Form(default=120.0),
):
    if not file.filename.lower().endswith('.wav'):
        raise HTTPException(400, 'Solo se aceptan archivos .wav')
    if level not in LEVELS:
        raise HTTPException(400, 'Nivel invalido. Usa: Suave, Moderado o Avanzado')
    if not (40 <= bpm <= 300):
        raise HTTPException(400, 'BPM debe estar entre 40 y 300')

    tmp_dir = tempfile.mkdtemp()
    try:
        src = os.path.join(tmp_dir, 'input.wav')
        dst = os.path.join(tmp_dir, 'output.wav')

        # Guardar archivo subido
        with open(src, 'wb') as f:
            content = await file.read()
            # Limite 150 MB
            if len(content) > 150 * 1024 * 1024:
                raise HTTPException(413, 'Archivo demasiado grande. Maximo 150 MB.')
            f.write(content)

        # Procesar
        process_audio(src, dst, level, bpm)

        # Nombre de salida
        base = Path(file.filename).stem
        out_name = '{}_humanized.wav'.format(base)

        return FileResponse(
            dst,
            media_type='audio/wav',
            filename=out_name,
            background=None,
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as e:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(500, str(e))


# Servir frontend estatico
_FRONTEND = _BASE.parent / 'frontend'
if _FRONTEND.exists():
    app.mount('/', StaticFiles(directory=str(_FRONTEND), html=True), name='static')


if __name__ == '__main__':
    import uvicorn
    uvicorn.run('main:app', host='0.0.0.0', port=8000, reload=False)
