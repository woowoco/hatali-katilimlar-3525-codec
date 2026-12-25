import { useEffect, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import {
  FlaskConical,
  FileSearch,
  KeyRound,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { fetchModels } from "../../lib/ai.js";
import { DEMO_FIXTURE } from "../../lib/api-mock.js";
import { inspectHarSession } from "../../lib/har.js";
import { discoverSession } from "../../lib/session.js";
import {
  clearAudit,
  clearSession,
  EMPTY_SESSION,
  loadAudit,
  saveSession,
  saveSettings,
  type SessionState,
} from "../../lib/store.js";
import type { ModelInfo } from "../../types.js";
import type { RouteCtx } from "../App.js";
import { useToast } from "./Toast.js";

const EFFORT_LABEL: Record<string, string> = {
  minimal: "En düşük", low: "Düşük", medium: "Orta", high: "Yüksek", xhigh: "Çok yüksek", max: "En yüksek",
};

export function StepSettings() {
  const ctx = useOutletContext<RouteCtx>();
  const { settings, setSettings, session, setSession } = ctx;
  const navigate = useNavigate();
  const toast = useToast();

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [proxyOk, setProxyOk] = useState<boolean | null>(null);
  const [auditCount, setAuditCount] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [discoverStatus, setDiscoverStatus] = useState<{
    state: "idle" | "running" | "ok" | "fail";
    message?: string;
  }>({ state: "idle" });
  const harInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadAudit().then((a) => setAuditCount(a.length));
  }, []);

  const refreshModels = async () => {
    setBusy(true);
    try {
      const r = await fetchModels(settings.proxyUrl, settings.demoMode);
      setModels(r.models);
      setProxyOk(true);
      const selected = r.models.find((model) => model.id === settings.model);
      const nextModel = selected ? settings.model : r.default;
      const nextModelInfo = r.models.find((model) => model.id === nextModel);
      const effortOptions = nextModelInfo?.reasoningEfforts ?? [];
      const nextEffort = effortOptions.includes(settings.modelReasoningEffort ?? "")
        ? settings.modelReasoningEffort
        : nextModelInfo?.defaultReasoningEffort ?? effortOptions[0];
      setSettings({
        ...settings,
        model: nextModel,
        modelReasoningEffort: nextEffort,
      });
    } catch (err) {
      console.error(err);
      setProxyOk(false);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    // Auto-probe on mount with the loaded proxyUrl.
    void refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      await saveSettings(settings);
      toast.push("Ayarlar kaydedildi", "success");
      // After saving session + proxy, jump straight to the next step
      // if we have enough to proceed; otherwise stay put.
      if (settings.sessionId) {
        navigate("/fetch");
      }
    } catch (err) {
      toast.push(
        `Kaydetme başarısız: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDiscover = async () => {
    setDiscoverStatus({ state: "running" });
    const result = await discoverSession();
    if (result.ok && result.sessionId) {
      setSettings({ ...settings, sessionId: result.sessionId });
      const msg =
        result.source === "cookie-validated"
          ? `bulundu ve doğrulandı (${result.cookieName})`
          : `bulundu (${result.cookieName}) — backend doğrulaması başarısız, elle kontrol et`;
      setDiscoverStatus({ state: "ok", message: msg });
      toast.push("Panel oturumu bulundu", "success");
    } else {
      setDiscoverStatus({
        state: "fail",
        message: result.error ?? "session bulunamadı",
      });
      toast.push("Panel oturumu bulunamadı", "error");
    }
  };

  const handleHarPick = () => {
    harInputRef.current?.click();
  };

  const handleHarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Always clear the input so picking the same file twice still fires
    // onChange.
    e.target.value = "";
    if (!file) return;
    setDiscoverStatus({ state: "running", message: "HAR dosyası okunuyor…" });
    try {
      const text = await file.text();
      const imported = inspectHarSession(text);
      if (imported.status !== "found") {
        const messages = {
          "invalid-har": "Dosya geçerli bir HAR kaydı olarak okunamadı.",
          "empty-har": "HAR dosyasında hiç ağ isteği yok. Network açıkken panelde listeyi yeniden yükleyip HAR'ı tekrar dışa aktar.",
          "missing-header": "HAR isteklerinde sessionid başlığı yok. Paneldeki bir veri isteğinin Request Headers alanını kontrol et.",
          "invalid-header": "HAR'da sessionid başlığı var, ancak değeri bir UUID olarak okunamadı.",
        };
        setDiscoverStatus({ state: "fail", message: messages[imported.status] });
        toast.push("HAR'dan oturum alınamadı", "error");
        return;
      }
      setSettings({ ...settings, sessionId: imported.sessionId });
      setDiscoverStatus({ state: "ok", message: "Oturum HAR'dan alındı." });
      toast.push("Oturum HAR'dan alındı", "success");
    } catch (err) {
      setDiscoverStatus({
        state: "fail",
        message: `HAR okunamadı: ${err instanceof Error ? err.message : String(err)}`,
      });
      toast.push("HAR okunamadı", "error");
    }
  };

  const handleClearAudit = async () => {
    if (!confirm(`${auditCount} gönderim kaydı kalıcı olarak silinsin mi?`)) return;
    await clearAudit();
    setAuditCount(0);
    toast.push("Gönderim geçmişi temizlendi", "info");
  };

  /**
   * Pre-populate `chrome.storage.local` with the 24-item multi-firm demo
   * fixture so the operator lands directly on /review with the firm-flat
   * layout visible (12 + 6 + 6 = 24 txIds across 3 firm sections). No
   * backend or proxy required when Settings.demoMode is also on.
   */
  const handleLoadDemoData = async () => {
    const next: SessionState = {
      loadId: crypto.randomUUID(),
      source: "demo",
      customers: DEMO_FIXTURE.customers,
      items: DEMO_FIXTURE.items,
      matches: DEMO_FIXTURE.matches,
      model: "demo-mock",
      fetchedAt: new Date().toISOString(),
      chargedIds: [],
      ignoredIds: [],
      firmOverrides: {},
      txFirmOverrides: {},
    };
    await saveSession(next);
    setSession(next);
    if (!settings.demoMode) {
      const next = { ...settings, demoMode: true };
      setSettings(next);
      try { await saveSettings(next); }
      catch { /* non-fatal: in-memory toggle still works for this session */ }
    }
    toast.push(
      "Demo verisi yüklendi.",
      "success",
    );
    navigate("/review");
  };

  /**
   * Wipe the in-memory and persisted session so the UI reverts to the
   * empty pre-fetch state. Use case: operator finished experimenting
   * with the demo fixture and wants a clean slate before connecting to
   * a real backend, OR wants to re-load the demo with a fresh
   * generated timestamp without restarting the popup.
   *
   * What's removed:
   *   - customers / items / matches (the actual fetched/synthesized data)
   *   - chargedIds / ignoredIds / firmOverrides / txFirmOverrides (per-row UI state)
   *   - lastBatches / lastItemsCount / subset / model / fetchedAt (analyze metadata)
   *   - chrome.storage.local `session.v1` (handled by clearSession)
   *
   * What survives:
   *   - proxyUrl, model, throttleMs (Settings fields unrelated to demo)
   *   - audit log (history of Charged POSTs actually sent)
   *   - keyword override rules (`overrides.v1`, not session-scoped)
   *
   * `demoMode` is intentionally turned OFF too. Without this, the next
   * `getCustomersToBeCharged` / `getUnmatchedList` in StepFetch would
   * still route through `mockHandleRequest` and re-populate `session.items`
   * with the SAME 79-item fixture — making the operator believe the demo
   * data wasn't actually cleared. The operator must opt back into demo
   * mode explicitly via the toggle if they want to re-load it.
   */
  const handleClearDemoData = async () => {
    const hasData =
      session.items.length > 0 ||
      session.matches !== null ||
      session.customers.length > 0;
    if (!hasData) return;
    const ok = confirm(
      "Yüklü liste, analiz sonuçları ve düzeltmeler silinecek, demo modu kapanacak.\n\n" +
        "Sonraki veri çekme işlemi gerçek panele gider. Gönderim geçmişi, firma hafızası ve kelime kuralları korunur.\n\n" +
        "Devam edilsin mi?",
    );
    if (!ok) return;
    try {
      await clearSession();
      setSession(EMPTY_SESSION);
      // Turn off demo mode AND persist, so the next StepFetch click routes
      // through the real backend instead of re-populating the fixture.
      if (settings.demoMode) {
        const nextSettings = { ...settings, demoMode: false };
        setSettings(nextSettings);
        await saveSettings(nextSettings);
      }
      toast.push(
        "Yüklü veri silindi, demo modu kapandı.",
        "info",
      );
      // Force-navigate to /settings so any stale /review state (cached
      // memo'd firmSections, selection Set<number>, etc.) is unmounted.
      // The reachable Set computed in App.tsx already reflects the empty
      // session, but navigating is belt-and-suspenders.
      navigate("/settings");
    } catch (err) {
      toast.push(
        `Silme başarısız: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  // True when any demo data is currently resident in the session —
  // used to decide whether the "Demo verisini sil" button is meaningful.
  const demoDataLoaded =
    session.items.length > 0 ||
    session.matches !== null ||
    session.customers.length > 0;

  const selectedModelInfo = models.find((model) => model.id === settings.model);

  return (
    <div className="section">
      <h2>Ayarlar</h2>

      <div className="card">
        <h3>Admin panel oturumu</h3>
        <p className="card__text">Panel başka sekmede açıkken otomatik bulunur. Bulunamazsa HAR dosyasından alabilir veya kimliği yapıştırabilirsin.</p>
      <div className="row">
        <input
          type="text"
          aria-label="Panel oturum kimliği"
          value={settings.sessionId}
          onChange={(e) =>
            setSettings({ ...settings, sessionId: e.target.value.trim() })
          }
          placeholder="Oturum kimliği (sessionid)"
          spellCheck={false}
        />
        <button
          onClick={handleAutoDiscover}
          disabled={discoverStatus.state === "running"}
          title="admin-panel.codec.com.tr çerezinden otomatik bul"
        >
          <KeyRound size={14} /> Otomatik bul
        </button>
        <button
          onClick={handleHarPick}
          disabled={discoverStatus.state === "running"}
          title="DevTools'tan dışa aktarılan HAR dosyasından session'ı oku"
        >
          <FileSearch size={14} /> HAR'dan al
        </button>
        <input
          ref={harInputRef}
          type="file"
          accept=".har,application/json,text/plain"
          onChange={handleHarFile}
          style={{ display: "none" }}
        />
      </div>
      {discoverStatus.state !== "idle" && discoverStatus.message && (
        <p className={discoverStatus.state === "fail" ? "hint danger" : "hint"} role="status">
          {discoverStatus.state === "running"
            ? "Aranıyor…"
            : discoverStatus.message}
        </p>
      )}
      </div>

      <div className="card">
        <h3>Yapay zekâ</h3>
      <label>AI proxy adresi</label>
      <div className="row">
        <input
          type="text"
          value={settings.proxyUrl}
          onChange={(e) =>
            setSettings({ ...settings, proxyUrl: e.target.value })
          }
          spellCheck={false}
        />
        <button onClick={refreshModels} disabled={busy} title="Bağlantıyı yeniden dene" aria-label="Bağlantıyı yeniden dene">
          <RefreshCw size={12} className={busy ? "spin" : ""} />
        </button>
        {proxyOk === true && <span className="pill success">erişilebilir</span>}
        {proxyOk === false && <span className="pill danger">erişilemedi</span>}
      </div>

      <label>Model</label>
      <select
        value={settings.model}
        onChange={(e) => {
          const model = models.find((candidate) => candidate.id === e.target.value);
          setSettings({
            ...settings,
            model: e.target.value,
            modelReasoningEffort:
              model?.defaultReasoningEffort ?? model?.reasoningEfforts?.[0],
          });
        }}
      >
        {models.length === 0 && <option value={settings.model}>{settings.model}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>

      {selectedModelInfo?.reasoningEfforts && selectedModelInfo.reasoningEfforts.length > 0 && (
        <>
          <label>Düşünme seviyesi</label>
          <select
            value={settings.modelReasoningEffort ?? selectedModelInfo.defaultReasoningEffort ?? selectedModelInfo.reasoningEfforts[0]}
            onChange={(e) =>
              setSettings({ ...settings, modelReasoningEffort: e.target.value })
            }
          >
            {selectedModelInfo.reasoningEfforts.map((effort) => (
              <option key={effort} value={effort}>{EFFORT_LABEL[effort] ?? effort}</option>
            ))}
          </select>
          <p className="hint">Yüksek seviye daha uzun sürer.</p>
        </>
      )}
        <label className="check">
          <input
            type="checkbox"
            checked={settings.clusteringEnabled ?? true}
            onChange={async (e) => {
              const next = { ...settings, clusteringEnabled: e.target.checked };
              setSettings(next);
              // Persist immediately — the toggle drives the /analyze run
              // shape, so it has to survive a popup reload.
              try { await saveSettings(next); }
              catch (err) {
                toast.push(
                  `Ayar kaydedilemedi: ${err instanceof Error ? err.message : String(err)}`,
                  "error",
                );
              }
            }}
          />
          Aynı metinleri modele bir kez sor
        </label>
        <p className="hint">Cevap aynı metnin bütün kayıtlarına uygulanır, analiz çok daha hızlı biter.</p>
      </div>

      <div className="actions">
        <button className="primary" onClick={save} disabled={busy}><Save size={14} /> Kaydet ve devam et</button>
      </div>

      <details className="card options">
        <summary>Gelişmiş</summary>
        <label htmlFor="throttle">İstekler arası bekleme (ms)</label>
      <input
        id="throttle"
        className="narrow"
        type="number"
        min={0}
        max={5000}
        step={50}
        value={settings.throttleMs}
        onChange={(e) =>
          setSettings({
            ...settings,
            throttleMs: Math.max(0, Number(e.target.value) || 0),
          })
        }
      />
        <p className="hint">Değişiklik Kaydet ile geçerli olur.</p>
        <h3>Demo modu</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.demoMode}
            onChange={async (e) => {
              const next = { ...settings, demoMode: e.target.checked };
              setSettings(next);
              // Persist immediately, otherwise a reload would silently return to the live API.
              try { await saveSettings(next); }
              catch (err) {
                toast.push(
                  `Demo modu kaydedilemedi: ${err instanceof Error ? err.message : String(err)}`,
                  "error",
                );
              }
            }}
          />
          Örnek veriyle çalış
        </label>
        <p className="hint">Panele ve AI proxy'ye hiçbir istek gitmez.</p>
        <div className="actions">
          <button onClick={handleLoadDemoData}><FlaskConical size={14} /> Demo verisini yükle</button>
          {demoDataLoaded && <button className="danger" onClick={handleClearDemoData}><Trash2 size={14} /> Yüklü veriyi sil</button>}
        </div>
        <h3>Gönderim geçmişi</h3>
        <div className="actions">
          <button className="danger" onClick={handleClearAudit} disabled={auditCount === 0}><Trash2 size={14} /> {auditCount.toLocaleString("tr-TR")} kaydı sil</button>
        </div>
      </details>
    </div>
  );
}
