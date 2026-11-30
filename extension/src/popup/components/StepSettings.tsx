import { useEffect, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import {
  FlaskConical,
  FileSearch,
  KeyRound,
  Layers,
  ListChecks,
  RefreshCw,
  Save,
  Trash2,
  Download,
  Upload,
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
  loadOverrides,
  saveOverrides,
  saveSession,
  saveSettings,
  type SessionState,
} from "../../lib/store.js";
import {
  exportOverridesToJson,
  importOverridesFromJson,
  formatImportSummary,
  triggerDownload,
} from "../../lib/overrideExport.js";
import type { ModelInfo } from "../../types.js";
import type { RouteCtx } from "../App.js";
import { useToast } from "./Toast.js";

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
  const overridesFileInputRef = useRef<HTMLInputElement>(null);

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
      toast.push("Session otomatik bulundu", "success");
    } else {
      setDiscoverStatus({
        state: "fail",
        message: result.error ?? "session bulunamadı",
      });
      toast.push("Session bulunamadı", "error");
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
      toast.push("Session HAR'dan alındı", "success");
    } catch (err) {
      setDiscoverStatus({
        state: "fail",
        message: `HAR okunamadı: ${err instanceof Error ? err.message : String(err)}`,
      });
      toast.push("HAR okunamadı", "error");
    }
  };

  const handleClearAudit = async () => {
    if (!confirm(`${auditCount} audit kaydı silinecek. Emin misin?`)) return;
    await clearAudit();
    setAuditCount(0);
    toast.push("Audit log temizlendi", "info");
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
      "Demo verisi yüklendi — İncele sekmesine geçebilirsin.",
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
      "Demo verisi (müşteri listesi, kayıtlar, AI eşleşmeleri, ücretlendirme ve override'lar) silinecek.\n\n" +
        "Demo modu da kapatılacak — bir sonraki 'Müşterileri ve listeyi çek' gerçek backend'e gidecek.\n\n" +
        "Audit log ve kalıcı keyword kuralların korunacak.\n\n" +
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
        "Demo verisi silindi ve demo modu kapatıldı — gerçek backend'e geçebilirsin.",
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

  /**
   * Export the operator's keyword → firm override rules to a JSON file.
   * Same envelope / file shape as the OverrideEditor's button, so an
   * export from either surface is importable from the other without
   * translation. Useful as a backup mechanism or to seed another
   * machine.
   */
  const handleExportOverrides = async () => {
    const list = await loadOverrides();
    if (list.length === 0) {
      toast.push("Dışa aktarılacak kural yok", "info");
      return;
    }
    const envelope = exportOverridesToJson(list);
    triggerDownload(envelope);
    toast.push(`${list.length} kural dışa aktarıldı`, "success");
  };

  const handleImportOverridesClick = () => overridesFileInputRef.current?.click();

  const handleImportOverridesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const current = await loadOverrides();
      const summary = importOverridesFromJson(text, current);
      if (summary.rejected) {
        toast.push(summary.rejected, "error");
        return;
      }
      await saveOverrides(summary.next);
      toast.push(formatImportSummary(summary), "success");
    } catch (err) {
      toast.push(
        `İçe aktarma hatası: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const selectedModelInfo = models.find((model) => model.id === settings.model);

  return (
    <div className="section">
      <h2>Bağlantı Ayarları</h2>
      <p className="muted" style={{ marginTop: 0, fontSize: 11 }}>
        Admin-panel'de oturumun açıkken <b>Oturumu otomatik bul</b> butonu
        çerezi okuyup backend'e doğrular. Alternatif olarak manuel
        yapıştırabilirsin:{" "}
        <code className="kbd">sessionid</code> değerini tarayıcının DevTools
        → Network sekmesinden bir <code className="kbd">/api/Menu3525/*</code>{" "}
        isteğinin <code className="kbd">sessionid</code> başlığından kopyala.
      </p>

      <label>AI Proxy URL</label>
      <div className="row">
        <input
          type="text"
          value={settings.proxyUrl}
          onChange={(e) =>
            setSettings({ ...settings, proxyUrl: e.target.value })
          }
          spellCheck={false}
        />
        <button onClick={refreshModels} disabled={busy} title="Modelleri çek">
          <RefreshCw size={12} className={busy ? "spin" : ""} />
        </button>
        {proxyOk === true && <span className="pill success">erişilebilir</span>}
        {proxyOk === false && <span className="pill danger">erişilemedi</span>}
      </div>

      <label style={{ marginTop: 10 }}>Model</label>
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
        {models.length === 0 && <option value={settings.model}>(yüklenmedi)</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>

      {selectedModelInfo?.reasoningEfforts && selectedModelInfo.reasoningEfforts.length > 0 && (
        <>
          <label style={{ marginTop: 10 }}>Düşünme seviyesi</label>
          <select
            value={settings.modelReasoningEffort ?? selectedModelInfo.defaultReasoningEffort ?? selectedModelInfo.reasoningEfforts[0]}
            onChange={(e) =>
              setSettings({ ...settings, modelReasoningEffort: e.target.value })
            }
          >
            {selectedModelInfo.reasoningEfforts.map((effort) => (
              <option key={effort} value={effort}>{effort}</option>
            ))}
          </select>
          <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
            Seçilen modelin desteklediği seviyeler gösterilir. Daha yüksek seviye daha uzun sürebilir.
          </p>
        </>
      )}

      <label style={{ marginTop: 10 }}>Session ID</label>
      <div className="row">
        <textarea
          value={settings.sessionId}
          onChange={(e) =>
            setSettings({ ...settings, sessionId: e.target.value.trim() })
          }
          placeholder="UUID (örn. 7bf829b4-d757-4e4b-9912-7dfcbc5c7c58)"
          rows={2}
          style={{ flex: 1 }}
        />
        <button
          onClick={handleAutoDiscover}
          disabled={discoverStatus.state === "running"}
          title="admin-panel.codec.com.tr çerezinden otomatik bul"
        >
          <KeyRound size={12} /> Oturumu otomatik bul
        </button>
        <button
          onClick={handleHarPick}
          disabled={discoverStatus.state === "running"}
          title="DevTools'tan dışa aktarılan HAR dosyasından session'ı oku"
        >
          <FileSearch size={12} /> HAR'dan al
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
        <p
          className={
            discoverStatus.state === "ok"
              ? "muted"
              : discoverStatus.state === "fail"
                ? "danger"
                : "muted"
          }
          style={{ fontSize: 11, marginTop: 4, marginBottom: 0 }}
        >
          {discoverStatus.state === "running"
            ? "Aranıyor…"
            : discoverStatus.message}
        </p>
      )}

      <label style={{ marginTop: 10 }}>İstekler arası bekleme (ms)</label>
      <input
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

      <div className="row" style={{ marginTop: 14 }}>
        <button className="primary" onClick={save} disabled={busy}>
          <Save size={12} /> Kaydet ve devam et
        </button>
      </div>

      <div
        className="row"
        style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--border)" }}
      >
        <span className="muted" style={{ fontSize: 11 }}>
          Audit log: <strong>{auditCount}</strong> kayıt
        </span>
        <button
          onClick={handleClearAudit}
          disabled={auditCount === 0}
          title="Audit logu temizle"
        >
          <Trash2 size={12} /> Temizle
        </button>
      </div>

      <div
        style={{
          marginTop: 16,
          paddingTop: 12,
          borderTop: "1px solid var(--border)",
        }}
      >
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontWeight: 500,
            margin: 0,
          }}
        >
          <ListChecks size={12} /> Özel Yönlendirme Kuralları
        </label>
        <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
          Kurallar artık <b>Verileri Çek</b> sekmesinde — müşteri listesi
          çekildikten sonra firma adları doğrudan eşleşir ve AI
          tarafından otomatik tespit edilemeyen keyword'ler için hızlı
          kural ekleme paneli görünür.
        </p>
        <div className="row" style={{ marginTop: 8 }}>
          <button
            disabled={session.items.length === 0 && session.customers.length === 0}
            onClick={() => navigate("/fetch")}
            title={
              session.items.length === 0 && session.customers.length === 0
                ? "Önce Verileri Çek sekmesinden veri çek"
                : "Verileri Çek sekmesine git"
            }
          >
            <ListChecks size={12} /> Kuralları yönet →
          </button>
          <button
            className="ghost sm"
            onClick={handleExportOverrides}
            title="Tüm override kurallarını JSON dosyası olarak indir"
          >
            <Download size={11} /> JSON indir
          </button>
          <button
            className="ghost sm"
            onClick={handleImportOverridesClick}
            title="JSON dosyasından kuralları içe aktar"
          >
            <Upload size={11} /> JSON yükle
          </button>
          <input
            ref={overridesFileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: "none" }}
            onChange={handleImportOverridesFile}
          />
        </div>
      </div>

      <div
        style={{
          marginTop: 16,
          paddingTop: 12,
          borderTop: "1px solid var(--border)",
        }}
      >
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            cursor: "pointer",
            fontWeight: 500,
          }}
        >
          <input
            type="checkbox"
            checked={settings.clusteringEnabled ?? false}
            onChange={async (e) => {
              const next = { ...settings, clusteringEnabled: e.target.checked };
              setSettings(next);
              // Persist immediately — the toggle drives the /analyze run
              // shape, so it has to survive a popup reload.
              try { await saveSettings(next); }
              catch (err) {
                toast.push(
                  `Clustering ayarı kaydedilemedi: ${err instanceof Error ? err.message : String(err)}`,
                  "error",
                );
              }
            }}
          />
          <Layers size={12} /> Clustering modu (fingerprint ön-analizi)
        </label>
        <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
          LLM'e göndermeden önce normalize edilmiş{" "}
          <code className="kbd">(kw1, kw2, msgContent)</code> üçlüsü aynı
          olan kayıtları tek temsilci olarak gönderir; cevap tüm kümeye
          uygulanır. <b>Daha az LLM çağrısı, daha düşük maliyet.</b> Şarj
          akışı değişmez — hâlâ her satırı sen manuel tetiklersin.
        </p>
      </div>

      <div
        style={{
          marginTop: 16,
          paddingTop: 12,
          borderTop: "1px solid var(--border)",
        }}
      >
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            cursor: "pointer",
            fontWeight: 500,
          }}
        >
          <input
            type="checkbox"
            checked={settings.demoMode}
            onChange={async (e) => {
              const next = { ...settings, demoMode: e.target.checked };
              setSettings(next);
              // Persist immediately — the operator expects the toggle to
              // survive a popup reload (otherwise they forget they turned
              // it on and StepFetch / StepAnalyze will hit the live API).
              try { await saveSettings(next); }
              catch (err) {
                toast.push(
                  `Demo modu kaydedilemedi: ${err instanceof Error ? err.message : String(err)}`,
                  "error",
                );
              }
            }}
          />
          <FlaskConical size={12} /> Demo modu (mock veri)
        </label>
        <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>
          Admin-panel-api ve AI proxy çağrıları extension'ın içindeki fixture
          ile cevaplanır — gerçek backend'e <b>hiçbir istek gitmez</b>. Sadece
          arayüz doğrulaması içindir; production'da kapalı kalmalı.
        </p>
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={handleLoadDemoData}>
            <FlaskConical size={12} /> Demo verisini yükle
          </button>
          {demoDataLoaded && (
            <button
              className="danger"
              onClick={handleClearDemoData}
              title="Demo verisini sil — tüm UI sıfırlanır, settings + audit log + override kuralları korunur"
            >
              <Trash2 size={12} /> Demo verisini sil
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
