#!/usr/bin/env bash
set -euo pipefail

BUILD=0
DEV=0
PORT="${PORT:-8080}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build|-b)
      BUILD=1
      shift
      ;;
    --dev|-d)
      DEV=1
      shift
      ;;
    --port|-p)
      PORT="$2"
      shift 2
      ;;
    --help|-h)
      echo "Usage: $0 [--build] [--dev] [--port PORT]"
      echo "  --build  Rebuild frontend/dist and reinstall backend requirements."
      echo "  --dev    Run FastAPI with --reload; start Vite separately with npm run dev."
      echo "  --port   TCP port for FastAPI (default: 8080)."
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"
FRONTEND_DIR="${REPO_ROOT}/frontend"
VENV_DIR="${BACKEND_DIR}/.venv"
DIST_DIR="${FRONTEND_DIR}/dist"

if [[ -x "${VENV_DIR}/bin/python" ]]; then
  VENV_PYTHON="${VENV_DIR}/bin/python"
  VENV_PIP="${VENV_DIR}/bin/pip"
elif [[ -x "${VENV_DIR}/Scripts/python.exe" ]]; then
  VENV_PYTHON="${VENV_DIR}/Scripts/python.exe"
  VENV_PIP="${VENV_DIR}/Scripts/pip.exe"
else
  echo "Creating Python virtual environment at ${VENV_DIR}"
  python3 -m venv "${VENV_DIR}"
  VENV_PYTHON="${VENV_DIR}/bin/python"
  VENV_PIP="${VENV_DIR}/bin/pip"
fi

NEED_PIP="${BUILD}"
if [[ "${NEED_PIP}" -eq 0 ]]; then
  if ! "${VENV_PYTHON}" -c "import fastapi, uvicorn" >/dev/null 2>&1; then
    NEED_PIP=1
  fi
fi

if [[ "${NEED_PIP}" -eq 1 && -f "${BACKEND_DIR}/requirements.txt" ]]; then
  echo "Installing backend dependencies from ${BACKEND_DIR}/requirements.txt"
  "${VENV_PIP}" install --no-cache-dir -r "${BACKEND_DIR}/requirements.txt"
fi

if [[ "${DEV}" -eq 0 ]]; then
  if [[ "${BUILD}" -eq 1 || ! -f "${DIST_DIR}/index.html" ]]; then
    if [[ ! -f "${FRONTEND_DIR}/package.json" ]]; then
      echo "Missing ${FRONTEND_DIR}/package.json" >&2
      exit 1
    fi
    pushd "${FRONTEND_DIR}" >/dev/null
    if [[ ! -d "${FRONTEND_DIR}/node_modules" ]]; then
      echo "Installing frontend dependencies with npm ci"
      npm ci
    fi
    echo "Building frontend production bundle into ${DIST_DIR}"
    npm run build
    popd >/dev/null
  fi
fi

export DATA_DIR="${DATA_DIR:-${REPO_ROOT}/tmp_data}"
mkdir -p "${DATA_DIR}"
export PORT
export STATIC_DIR="${DIST_DIR}"

if [[ -z "${GOOGLE_API_KEY:-}" && -z "${GEMINI_API_KEY:-}" ]]; then
  echo "Mode: Offline Judge Demo Mode (GEMINI_API_KEY and GOOGLE_API_KEY are unset)"
else
  echo "Mode: Live Gemini Mode (API key configured)"
fi

if [[ -z "${GOOGLE_CLOUD_PROJECT:-}" ]]; then
  echo "Storage: Local SQLite and disk (${DATA_DIR})"
else
  echo "Storage: Cloud Firestore and GCS (project ${GOOGLE_CLOUD_PROJECT})"
fi

cd "${BACKEND_DIR}"
if [[ "${DEV}" -eq 1 ]]; then
  echo "Starting FastAPI backend with reload on http://127.0.0.1:${PORT}"
  echo "In a second terminal, run: cd frontend && npm run dev"
  exec "${VENV_PYTHON}" -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}" --reload
else
  echo "Starting RxBridge AI on http://127.0.0.1:${PORT}"
  exec "${VENV_PYTHON}" -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}"
fi
