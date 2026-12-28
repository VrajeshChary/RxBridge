import { useCallback, useEffect, useState } from "react";
import { Header } from "./components/Header";
import { UploadPanel } from "./components/UploadPanel";
import { AuditRoom } from "./components/AuditRoom";
import { CarePlan } from "./components/CarePlan";
import { VoiceGuide } from "./components/VoiceGuide";
import {
  HitlGateApiError,
  QualityRejectApiError,
  confirmPrescription,
  exportFhirBundle,
  extractPrescription,
  getHealth,
  listDemoScenarios,
  startDemoScenario,
  uploadBlisterStrips,
  wipeSession,
  wipeSessionKeepalive,
} from "./lib/api";
import {
  SAFETY_BANNER,
  type AppMode,
  type DemoScenarioSummary,
  type ExtractedDrug,
  type FhirBundle,
  type HitlGateError,
  type QualityRejectError,
  type ScenarioId,
  type SessionState,
  type WorkflowStep,
} from "./types/rx";

export function App() {
  const [mode, setMode] = useState<AppMode | null>(null);
  const [scenarios, setScenarios] = useState<DemoScenarioSummary[]>([]);
  const [session, setSession] = useState<SessionState | null>(null);
  const [activeStep, setActiveStep] = useState<WorkflowStep>("upload");

  const [largeText, setLargeText] = useState<boolean>(false);
  const [ephemeral, setEphemeral] = useState<boolean>(true);

  const [isExtracting, setIsExtracting] = useState(false);
  const [isLoadingScenario, setIsLoadingScenario] = useState<ScenarioId | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isUploadingStrips, setIsUploadingStrips] = useState(false);
  const [isExportingFhir, setIsExportingFhir] = useState(false);
  const [isWiping, setIsWiping] = useState(false);

  const [qualityError, setQualityError] = useState<QualityRejectError | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [hitlError, setHitlError] = useState<HitlGateError | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [fhirError, setFhirError] = useState<string | null>(null);
  const [wipeNotice, setWipeNotice] = useState<string | null>(null);

  // Sync Senior Accessible Large-Text Mode class onto <html>
  useEffect(() => {
    const root = document.documentElement;
    if (largeText) {
      root.classList.add("large-text");
    } else {
      root.classList.remove("large-text");
    }
  }, [largeText]);

  // Initial health probe and demo scenario catalog load
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const health = await getHealth();
        if (active) setMode(health.mode);
      } catch {
        if (active) setMode("demo");
      }
      try {
        const list = await listDemoScenarios();
        if (active) setScenarios(list.scenarios);
      } catch {
        // UploadPanel carries deterministic fallback scenario labels.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // INV-10: Auto-wipe ephemeral sessions on tab unload
  useEffect(() => {
    if (!session || !ephemeral) return;
    const sessionId = session.session_id;
    const handleUnload = () => {
      wipeSessionKeepalive(sessionId);
    };
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
    };
  }, [session, ephemeral]);

  const clearErrors = useCallback(() => {
    setQualityError(null);
    setGeneralError(null);
    setHitlError(null);
    setAuditError(null);
    setFhirError(null);
    setWipeNotice(null);
  }, []);

  async function handleLaunchDemo(scenarioId: ScenarioId) {
    clearErrors();
    setIsLoadingScenario(scenarioId);
    try {
      const nextSession = await startDemoScenario(scenarioId, ephemeral);
      setSession(nextSession);
      setMode(nextSession.mode);
      setActiveStep("audit");
    } catch (err) {
      setGeneralError(
        err instanceof Error ? err.message : "Unable to start demo scenario.",
      );
      setActiveStep("upload");
    } finally {
      setIsLoadingScenario(null);
    }
  }

  async function handleExtract(rxFiles: File[], stripFiles: File[]) {
    clearErrors();
    setIsExtracting(true);
    try {
      const nextSession = await extractPrescription({
        files: rxFiles,
        stripFiles,
        ephemeral,
      });
      setSession(nextSession);
      setMode(nextSession.mode);
      setActiveStep("audit");
    } catch (err) {
      if (err instanceof QualityRejectApiError) {
        setQualityError(err.payload);
      } else {
        setGeneralError(
          err instanceof Error ? err.message : "Extraction failed.",
        );
      }
    } finally {
      setIsExtracting(false);
    }
  }

  async function handleUploadStrips(files: File[]) {
    if (!session) return;
    clearErrors();
    setIsUploadingStrips(true);
    try {
      const updated = await uploadBlisterStrips(session.session_id, files);
      setSession(updated);
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : "Blister strip upload failed.",
      );
    } finally {
      setIsUploadingStrips(false);
    }
  }

  async function handleConfirmSession(drugs: ExtractedDrug[]) {
    if (!session) return;
    setHitlError(null);
    setAuditError(null);
    setIsConfirming(true);
    try {
      const verified = await confirmPrescription(session.session_id, {
        drugs,
        strip_items: session.strip_items,
      });
      setSession(verified);
      setActiveStep("plan");
    } catch (err) {
      if (err instanceof HitlGateApiError) {
        setHitlError(err.payload);
      } else {
        setAuditError(
          err instanceof Error ? err.message : "Verification failed.",
        );
      }
    } finally {
      setIsConfirming(false);
    }
  }

  async function handleExportFhir(): Promise<FhirBundle | null> {
    if (!session) return null;
    setFhirError(null);
    setIsExportingFhir(true);
    try {
      return await exportFhirBundle(session.session_id);
    } catch (err) {
      setFhirError(
        err instanceof Error ? err.message : "Unable to export FHIR R4 bundle.",
      );
      return null;
    } finally {
      setIsExportingFhir(false);
    }
  }

  async function handleWipeData() {
    if (!session) return;
    const targetId = session.session_id;
    setIsWiping(true);
    try {
      await wipeSession(targetId);
      setSession(null);
      setActiveStep("upload");
      clearErrors();
      setWipeNotice(
        `Deleted session ${targetId.slice(0, 8)}, uploaded photos, and extracted records.`,
      );
    } catch (err) {
      setAuditError(
        err instanceof Error ? err.message : "Unable to wipe session data.",
      );
    } finally {
      setIsWiping(false);
    }
  }

  function handleSelectStep(step: WorkflowStep) {
    if (step === "upload") {
      setActiveStep("upload");
      return;
    }
    if (step === "audit" && session) {
      setActiveStep("audit");
      return;
    }
    if ((step === "plan" || step === "voice") && session?.status === "VERIFIED") {
      setActiveStep(step);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <Header
        mode={mode}
        activeStep={activeStep}
        session={session}
        largeText={largeText}
        ephemeral={ephemeral}
        isLoadingScenario={isLoadingScenario}
        isWiping={isWiping}
        onSelectStep={handleSelectStep}
        onLaunchDemo={(id) => void handleLaunchDemo(id)}
        onToggleLargeText={() => setLargeText((prev) => !prev)}
        onToggleEphemeral={() => setEphemeral((prev) => !prev)}
        onWipeData={() => void handleWipeData()}
        onGoHome={() => setActiveStep("upload")}
      />

      <main className="flex-1">
        {activeStep === "upload" && (
          <UploadPanel
            scenarios={scenarios}
            ephemeral={ephemeral}
            isExtracting={isExtracting}
            isLoadingScenario={isLoadingScenario}
            qualityError={qualityError}
            generalError={generalError}
            wipeNotice={wipeNotice}
            onExtract={(rx, strips) => void handleExtract(rx, strips)}
            onLaunchDemo={(id) => void handleLaunchDemo(id)}
            onDismissErrors={clearErrors}
          />
        )}

        {activeStep === "audit" && session !== null && (
          <AuditRoom
            session={session}
            isConfirming={isConfirming}
            isUploadingStrips={isUploadingStrips}
            hitlError={hitlError}
            actionError={auditError}
            onConfirmSession={(drugs) => void handleConfirmSession(drugs)}
            onUploadStrips={(files) => void handleUploadStrips(files)}
            onClearErrors={() => {
              setHitlError(null);
              setAuditError(null);
            }}
          />
        )}

        {activeStep === "plan" && session !== null && session.status === "VERIFIED" && (
          <CarePlan
            session={session}
            isExportingFhir={isExportingFhir}
            fhirError={fhirError}
            onExportFhir={handleExportFhir}
            onOpenVoiceGuide={() => setActiveStep("voice")}
          />
        )}

        {activeStep === "voice" && session !== null && session.status === "VERIFIED" && (
          <VoiceGuide session={session} />
        )}
      </main>

      <footer className="no-print border-t border-border bg-surface py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-[0.76rem] text-ink-subtle sm:px-6 lg:px-8">
          <span>RxBridge AI · Non-diagnostic clinical safety assistant</span>
          <span className="font-semibold text-ink-muted">{SAFETY_BANNER}</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
