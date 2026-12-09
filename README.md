# FL Humanize — Web

Versión web de FL Humanize. Procesa canciones .wav con el preset BandLab.

## Stack
- **Backend:** FastAPI + Python 3.12 + ffmpeg
- **Frontend:** HTML/CSS/JS puro (sin frameworks)

## Deploy en Render

1. Sube este repositorio a GitHub
2. En Render: New → Web Service → conecta el repo
3. Build command: `apt-get install -y ffmpeg && pip install -r backend/requirements.txt`
4. Start command: `cd backend && uvicorn main:app --host 0.0.0.0 --port $PORT`
5. Plan: Free

## Desarrollo local

```bash
pip install -r backend/requirements.txt
cd backend
uvicorn main:app --reload
# Abrir http://localhost:8000
```
