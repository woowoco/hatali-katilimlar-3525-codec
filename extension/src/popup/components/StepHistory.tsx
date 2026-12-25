import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import {
  Trash2,
  FileText,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  FileJson,
} from "lucide-react";
import { clearAudit, loadAudit } from "../../lib/store.js";
import {
  dateStamp,
  downloadBlob,
  recordsToCsv,
  recordsToJson,
} from "../../lib/exportAudit.js";
import type { ChargeRecord } from "../../types.js";
import { firmParts } from "../../lib/firms.js";
import type { RouteCtx } from "../App.js";
import { useToast } from "./Toast.js";

type Filter = "all" | "success" | "error";

export function StepHistory() {
  const ctx = useOutletContext<RouteCtx>();
  const { settings: _settings } = ctx;
  const toast = useToast();

  const [records, setRecords] = useState<ChargeRecord[]>([]);
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    loadAudit().then(setRecords);
  }, []);

  const filtered = records.filter((r) =>
    filter === "all" ? true : r.status === filter,
  );

  const handleClear = async () => {
    if (!confirm(`${records.length} gönderim kaydı kalıcı olarak silinsin mi?`)) return;
    await clearAudit();
    setRecords([]);
    toast.push("Gönderim geçmişi temizlendi", "info");
  };

  const refresh = async () => {
    const r = await loadAudit();
    setRecords(r);
    toast.push(`${r.length} kayıt yüklendi`, "info");
  };

  const handleExportJson = () => {
    if (records.length === 0) return;
    const filename = `audit-${dateStamp()}-${records.length}.json`;
    downloadBlob(filename, recordsToJson(records), "application/json");
    toast.push(`${records.length} kayıt JSON olarak indirildi`, "success");
  };

  const handleExportCsv = () => {
    if (records.length === 0) return;
    const filename = `audit-${dateStamp()}-${records.length}.csv`;
    downloadBlob(filename, recordsToCsv(records), "text/csv;charset=utf-8");
    toast.push(`${records.length} kayıt CSV olarak indirildi`, "success");
  };

  const successCount = records.filter((r) => r.status === "success").length;
  const errorCount = records.filter((r) => r.status === "error").length;

  const formatIds = (r: ChargeRecord) =>
    r.transactionIds.length > 1
      ? `${r.transactionIds.length} kayıt`
      : `#${r.transactionIds[0]}`;

  return (
    <div className="section">
      <h2>Gönderim Geçmişi</h2>
      <p className="page-intro">
        {records.length.toLocaleString("tr-TR")} gönderim: {successCount.toLocaleString("tr-TR")} başarılı, {errorCount.toLocaleString("tr-TR")} hatalı. Kayıtlar bu tarayıcıda saklanır.
      </p>

      <div className="filter-bar">
        <div className="segmented" role="group" aria-label="Sonuç filtresi">
          {(["all", "success", "error"] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? "Tümü" : f === "success" ? "Başarılı" : "Hatalı"}
            </button>
          ))}
        </div>
        <button onClick={refresh} disabled={records.length === 0}>
          <RefreshCw size={14} /> Yenile
        </button>
        <div className="actions">
          <button
            onClick={handleExportJson}
            disabled={records.length === 0}
            title="Tüm kayıtları JSON olarak indir"
          >
            <FileJson size={11} /> JSON
          </button>
          <button
            onClick={handleExportCsv}
            disabled={records.length === 0}
            title="Tüm kayıtları CSV olarak indir"
          >
            <FileText size={11} /> CSV
          </button>
        </div>
        <button
          onClick={handleClear}
          disabled={records.length === 0}
          className="danger"
        >
          <Trash2 size={14} /> Geçmişi sil
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <FileText size={32} className="icon" />
          <div className="title">Henüz kayıt yok</div>
          <div className="hint">
            İnceleme ekranından gönderdiğin ücretlendirmeler burada görünür.
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="audit-table">
            <thead>
              <tr>
                <th style={{ width: 30 }}></th>
                <th>Kayıt</th>
                <th>Firma</th>
                <th>İşlem no</th>
                <th>Sonuç</th>
                <th style={{ width: 150 }}>Tarih</th>
              </tr>
            </thead>
            <tbody>
              {filtered
                .slice()
                .reverse()
                .slice(0, 200)
                .map((r, i) => (
                  <tr key={`${r.sentAt}-${i}`}>
                    <td>
                      {r.status === "success" ? (
                        <ShieldCheck size={14} color="var(--success)" />
                      ) : (
                        <AlertTriangle size={14} color="var(--danger)" />
                      )}
                    </td>
                    <td>{formatIds(r)}</td>
                    <td>{firmParts(r.accountName).head}</td>
                    <td className="mono">
                      {r.transactionIds.slice(0, 6).join(", ")}
                      {r.transactionIds.length > 6 &&
                        ` …+${r.transactionIds.length - 6}`}
                    </td>
                    <td className="mono">{r.resultDetails ?? "—"}</td>
                    <td className="mono">
                      {new Date(r.sentAt).toLocaleString("tr-TR")}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}