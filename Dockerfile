# Stage 1: Build the React + Vite frontend bundle
FROM node:22-slim AS frontend-builder

WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build

# Stage 2: Python runtime serving FastAPI, WebSocket proxy, and built SPA
FROM python:3.13-slim AS runtime

LABEL org.opencontainers.image.title="RxBridge AI"
LABEL org.opencontainers.image.description="Grounded prescription extraction, HITL safety verification, FHIR R4 export, and multilingual voice guidance"
LABEL org.opencontainers.image.version="1.0.0"

ENV PORT=8080 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STATIC_DIR=/app/frontend/dist \
    DATA_DIR=/app/tmp_data

# Install DejaVu fonts so Pillow renders crisp sample Rx/strip PNGs on Linux.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

RUN groupadd --gid 10001 appgroup \
    && useradd --uid 10000 --gid appgroup --create-home --shell /bin/sh appuser \
    && mkdir -p /app/tmp_data /app/backend/app/assets/samples \
    && chown -R appuser:appgroup /app/tmp_data /app/backend/app/assets

COPY --chown=appuser:appgroup backend/ /app/backend/
COPY --from=frontend-builder --chown=appuser:appgroup /app/frontend/dist /app/frontend/dist

USER appuser

# Pre-generate sample PNGs with DejaVu fonts and pre-compile bytecode for faster cold starts.
RUN python -c "from pathlib import Path; from app.services.sample_assets import ensure_sample_assets; ensure_sample_assets(Path('/app/backend/app/assets/samples'))" \
    && python -m compileall -q /app/backend/app

EXPOSE 8080

# Use /health (not /healthz) because Cloud Run GFE reserves /healthz on *.run.app.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import os, urllib.request; port = os.environ.get('PORT', '8080'); urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=3)" || exit 1

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
