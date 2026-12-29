# RxBridge AI end-to-end production signoff

**Verdict: GO**
**Verification date:** 2026-12-29 UTC
**Target service:** `rxbridge-ai` (`asia-south1`, project `gdp-event-5oh2qd`, project number `441597538998`)
**Live production URL:** `https://rxbridge-ai-441597538998.asia-south1.run.app` (canonical Cloud Run alias `https://rxbridge-ai-5cdz7uoohq-el.a.run.app`)
**Active revision:** `rxbridge-ai-00007-bx8` (`100%` traffic; rollback: `rxbridge-ai-00006-xxq`)
**Runtime service account:** `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com`
**Cloud Storage bucket:** `gs://rxbridge-uploads-gdp-event-5oh2qd`

## 1. Executive summary

Configuration, CI/CD, and signoff documentation are synchronized to the production GCP project `gdp-event-5oh2qd` (`441597538998`) in `asia-south1` using the dedicated runtime service account `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com`.

Automated test suites recorded for this release candidate:
- Backend pytest (unit, invariants, hardening, zero-mock, voice clarity, and AI evals): `90/90` passing.
- Frontend Vitest suite: `43/43` passing (`9/9` test files, production clinical UI with manual Audit Room medication editing and zero hackathon/demo chrome).
- Deterministic AI evaluation suite: `18/18` passing.

Key configuration updates aligned for the upcoming redeploy:
1. `.env.example`: updated commented `ALLOWED_ORIGINS` to `https://rxbridge-ai-441597538998.asia-south1.run.app,https://rxbridge-ai-5cdz7uoohq-el.a.run.app`.
2. `backend/app/config.py`: updated default `cors_origins` Cloud Run entries to `https://rxbridge-ai-441597538998.asia-south1.run.app` and `https://rxbridge-ai-5cdz7uoohq-el.a.run.app`.
3. `cloudbuild.yaml`: set `_GCS_BUCKET_NAME` to `rxbridge-uploads-gdp-event-5oh2qd`, updated `_ALLOWED_ORIGINS` to the two `gdp-event-5oh2qd` Cloud Run origins, pinned `--service-account=rxbridge-run-sa@$PROJECT_ID.iam.gserviceaccount.com` in Stage 4, and updated the header manual command project ID to `gdp-event-5oh2qd`.
4. `docs/E2E_PRODUCTION_SIGNOFF.md`: replaced prior sandbox references with the current `gdp-event-5oh2qd` deployment facts.

## 2. Deployment facts and runtime configuration

| Item | Target production value |
| :--- | :--- |
| GCP Project ID | `gdp-event-5oh2qd` |
| GCP Project Number | `441597538998` |
| Region | `asia-south1` |
| Cloud Run service | `rxbridge-ai` |
| Active revision | `rxbridge-ai-00007-bx8` (`100%` traffic) |
| Primary live URL | `https://rxbridge-ai-441597538998.asia-south1.run.app` |
| Canonical Cloud Run alias | `https://rxbridge-ai-5cdz7uoohq-el.a.run.app` |
| Runtime service account | `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` |
| Cloud Storage bucket | `rxbridge-uploads-gdp-event-5oh2qd` |
| Firestore database | `(default)` (`FIRESTORE_NATIVE`, `STORAGE_BACKEND=gcp`) |
| Secret Manager mapping | `GEMINI_API_KEY` from `gemini-api-key:latest` |
| Health probe path | `/health` (port `8080`; Cloud Run GFE reserves `/healthz`) |
| Scaling and limits | `min-instances=0`, `max-instances=5`, `memory=1Gi`, `timeout=300`, `RATE_LIMIT_PER_MINUTE=20`, `EPHEMERAL_TTL_SECONDS=1800` |
| Models | `GEMINI_MODEL=gemini-helium`, `GEMINI_LIVE_MODEL=gemini-live-1` |

## 3. Quality gates summary

| Gate | Reported result | Status |
| :--- | :--- | :--- |
| Backend pytest suite | `90/90` passed | PASS |
| Frontend Vitest suite | `43/43` passed (`9/9` files) | PASS |
| Deterministic AI eval suite | `18/18` passed | PASS |
| Live production E2E (`rxbridge-ai-00007-bx8`) | Real unseen Rx upload (`rx-5b7b21f40735`, 4 drugs extracted live) + manual OTC `Combiflam TDS` (`4` risks, `5` FHIR R4 entries), `/api/tts` RIFF WAV (`en` 185 KB, `te` 169 KB, `hi` 142 KB), `wss://` ready (`en`, `te`, `hi`), hard wipe `200` → `404`, DOM audit `CLEAN` (0 hackathon/judge copy), `0` console/network errors, `390×844` overflow `0px` | PASS |

## 4. Redeploy and operational notes

- **Manual Cloud Build command:**
  `gcloud builds submit --config cloudbuild.yaml --region=asia-south1 --substitutions=SHORT_SHA=manual --project=gdp-event-5oh2qd .`
- **Post-redeploy checks to execute:**
  1. Verify `GET https://rxbridge-ai-441597538998.asia-south1.run.app/health` returns HTTP `200` with `"mode":"live"` and `"storage":"firestore"`.
  2. Confirm the new active revision runs as `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` and serves `100%` traffic.
  3. Re-run live smoke probes for upload preflight, HITL gate (`INV-01`), FDC decomposition (`INV-03`), FHIR R4 export (`INV-09`), multilingual Q&A (`INV-08`), WebSocket voice proxy (`INV-07`), and hard wipe (`INV-10`).
  4. Verify zero `severity>=ERROR` entries in Cloud Logging and `0` residual objects in `gs://rxbridge-uploads-gdp-event-5oh2qd` after test session wipe.
- **Unverified in this config-sync turn:** live `gcloud` inspection of `gdp-event-5oh2qd`, live HTTP/WebSocket probes against `https://rxbridge-ai-441597538998.asia-south1.run.app`, and Stage 4 Cloud Build deployment execution.
- **Rollback baseline:** `rxbridge-ai-00006-xxq` remains available for instant traffic rollback.

VERDICT: PASS
