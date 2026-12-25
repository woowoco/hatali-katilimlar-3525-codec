import { useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { ArrowRight, Download, Loader2, RotateCcw } from "lucide-react";
import {
  getCustomersToBeCharged,
  getUnmatchedList,
} from "../../lib/api.js";
import { EMPTY_SESSION, publishFetch, saveSession, type SessionState } from "../../lib/store.js";
import type { RouteCtx } from "../App.js";
import { useToast } from "./Toast.js";

export function StepFetch() {
  const ctx = useOutletContext<RouteCtx>();
  const { settings, session, setSession } = ctx;
  const navigate = useNavigate();
  const toast = useToast();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchedAt = session.fetchedAt ? new Date(session.fetchedAt) : null;

  const fetchAll = async () => {
    if (!settings.sessionId) {
      setError("Önce Ayarlar'dan panel oturumunu bağla.");
      return;
    }
    setError(null);
    setBusy(true);

    try {
      const [customers, items] = await Promise.all([
        getCustomersToBeCharged(settings.sessionId, settings.demoMode),
        getUnmatchedList(settings.sessionId, undefined, settings.demoMode),
      ]);

      const next: SessionState = {
        ...EMPTY_SESSION,
        loadId: crypto.randomUUID(),
        source: settings.demoMode ? "demo" : "live",
        customers,
        items,
        fetchedAt: new Date().toISOString(),
      };
      setSession(await publishFetch(next));
      toast.push(
        `${items.length} kayıt · ${customers.length} firma çekildi`,
        "success",
      );
      navigate("/analyze");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.push(`Çekme başarısız: ${msg}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!window.confirm("Çekilen kayıtlar, analiz sonuçları ve firma düzeltmeleri bu ekrandan silinsin mi? Firma hafızası ve gönderim geçmişi korunur.")) return;
    await saveSession(EMPTY_SESSION);
    setSession(EMPTY_SESSION);
    setError(null);
    toast.push("Çekilen liste temizlendi", "info");
  };

  return (
    <div className="section">
      <h2>Verileri Çek</h2>
      <p className="page-intro">Firma listesini ve eşleşmemiş 3525 kayıtlarını admin panelden alır. Panelde hiçbir şey değişmez.</p>

      {error && <div className="notice notice--danger" role="alert">{error}</div>}

      <div className="card">
        {fetchedAt ? (
          <dl className="stats">
            <div><dt>Eşleşmemiş kayıt</dt><dd>{session.items.length.toLocaleString("tr-TR")}</dd></div>
            <div><dt>Firma satırı</dt><dd>{session.customers.length.toLocaleString("tr-TR")}</dd></div>
            <div><dt>Son çekim</dt><dd>{fetchedAt.toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })}</dd></div>
          </dl>
        ) : <p className="card__text">Henüz veri çekilmedi.</p>}
        <div className="actions">
          {session.items.length > 0 && <Link className="button primary" to="/analyze">Analize geç <ArrowRight size={14} /></Link>}
          <button className={fetchedAt ? "" : "primary"} onClick={fetchAll} disabled={busy}>
            {busy ? <Loader2 size={14} className="spin" /> : <Download size={14} />} {busy ? "Çekiliyor" : fetchedAt ? "Yeniden çek" : "Listeyi çek"}
          </button>
          {fetchedAt && <button className="ghost" onClick={reset} disabled={busy}><RotateCcw size={14} /> Listeyi temizle</button>}
        </div>
      </div>
    </div>
  );
}
