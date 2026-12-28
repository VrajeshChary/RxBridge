# Cloud Monitoring templates for RxBridge AI

This folder contains JSON templates for monitoring the Cloud Run service `rxbridge-ai` in project `gemini-sprints26hyd-1338` (`asia-south1`).

> **Why `/health` instead of `/healthz`.** Google Front End reserves `/healthz` on `*.run.app` domains and returns HTTP `404` before traffic reaches FastAPI. External uptime checks must target `/health` (`ADR-006`).

## Import uptime check

1. Open Google Cloud Console and select project `gemini-sprints26hyd-1338`.
2. Go to **Monitoring** > **Uptime checks** > **Create uptime check**.
3. Set **Protocol** to `HTTPS`, **Hostname** to `rxbridge-ai-897211380135.asia-south1.run.app`, **Path** to `/health`, and **Check frequency** to `5 minutes`.
4. Confirm response status validation matches `200`, matching [uptime-check.json](uptime-check.json), then click **Create**.

## Import 5xx alert policy

1. Go to **Monitoring** > **Alerting** > **Create policy**.
2. Click **Edit policy JSON** (or configure via the metric selector) and paste [5xx-alert-policy.json](5xx-alert-policy.json).
3. Attach your preferred email notification channel in the **Notifications** step.
4. Click **Create policy**.

Alternatively, create the alert policy via the CLI:

```bash
gcloud monitoring policies create \
  --policy-from-file=infra/monitoring/5xx-alert-policy.json \
  --project=gemini-sprints26hyd-1338 \
  --quiet
```

Attach notification channels after creation if you want email or webhook alerts.
