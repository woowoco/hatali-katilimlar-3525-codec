import { useMemo, useState } from "react";
import { Save } from "lucide-react";
import { firmDirectory, firmParts } from "../../lib/firms.js";
import { loadOverrides, saveOverrides } from "../../lib/store.js";
import type {
  Customer,
  KeywordOverride,
  OverrideMatchMode,
} from "../../types.js";
import { Modal } from "./Modal.js";

interface AddRuleInlinePopoverProps {
  /**
   * The transactionId this popover was opened from. Embedded in the
   * default `notes` so the operator can audit which tx triggered the
   * rule ("tx=1001, AI suggested Garanti").
   */
  transactionId: number;
  /**
   * The literal value the AI matched against. Pre-fills the keyword
   * input — operators usually open the popover because AI routed this
   * wrong, so the offending value is exactly what they want to bind.
   */
  matchedValue: string;
  /** Account name the AI originally suggested (or null). */
  suggestedAccountName: string | null;
  /** Account UUID the AI originally suggested (or null). */
  suggestedAccountEuId: string | null;
  /** Firm picker source. The popover exposes the full customer list. */
  customers: Customer[];
  /** Optional callback after the rule was successfully saved. */
  onSaved?: (rule: KeywordOverride) => void;
  /** Optional callback to close the popover from the parent. */
  onClose: () => void;
}

/**
 * Per-txId "save this as a permanent rule" popover. Opens from the
 * `/review` `tx-actions` cell. Pre-fills the keyword with whatever
 * value the AI matched, and the firm with the AI's original
 * suggestion — so the operator can mostly just confirm and save.
 *
 * Persistence: `saveOverrides` → `chrome.storage.local["overrides.v2"]`.
 * Every other surface (`OverrideEditor` in /memory, `FirmKeys`
 * in /review) subscribes to that key, so the new rule shows up
 * everywhere immediately.
 *
 * Safety contract: this component NEVER calls `chargeOnce`. It only
 * persists operator-typed rules. Charging is still gated to the
 * `Ücretlendir (N)` button onClick in `FirmSectionView`.
 */
export function AddRuleInlinePopover({
  transactionId,
  matchedValue,
  suggestedAccountName,
  suggestedAccountEuId,
  customers,
  onSaved,
  onClose,
}: AddRuleInlinePopoverProps) {
  const firms = useMemo(() => firmDirectory(customers), [customers]);
  // No suggestion means no preselection: a default firm would invite a wrong rule.
  const [firmId, setFirmId] = useState(() =>
    (firms.find(firm => firm.id === suggestedAccountEuId) ?? firms.find(firm => firm.name === suggestedAccountName))?.id ?? "");
  // A whole message never repeats, so only a short value is a useful keyword.
  const [keyword, setKeyword] = useState<string>(matchedValue.length <= 30 ? matchedValue : "");
  const [matchMode, setMatchMode] = useState<OverrideMatchMode>("contains");
  const [notes, setNotes] = useState<string>(
    `#${transactionId}, ilk öneri: ${suggestedAccountName ? firmParts(suggestedAccountName).head : "yok"}`,
  );
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    // Accept comma/semicolon/newline-separated keyword paste — operators
    // sometimes type "EVET, kredi, onay" rather than three separate rules.
    const kws = keyword
      .split(/[,;\n\r]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (kws.length === 0) return;
    const firm = firms.find(entry => entry.id === firmId);
    if (!firm) return;
    setSaving(true);
    try {
      const all = await loadOverrides();
      // Fold into an existing rule for the same firm + same matchMode so
      // "tek tek kayıt açmak yorucu" doesn't apply here either. If a
      // same-firm rule already exists we extend its keywords; otherwise
      // we create a new rule carrying every keyword.
      const existingIdx = all.findIndex(
        (r) =>
          (r.acntEuId ?? null) === firm.id &&
          (r.matchMode ?? "contains") === matchMode,
      );
      let rule: KeywordOverride;
      if (existingIdx >= 0) {
        const existing = all[existingIdx];
        const seen = new Set(existing.keywords.map((k) => k.toLowerCase()));
        const additions = kws.filter((k) => !seen.has(k.toLowerCase()));
        if (additions.length === 0) {
          // Nothing new to add — just close (idempotent).
          onSaved?.(existing);
          onClose();
          return;
        }
        rule = { ...existing, keywords: [...existing.keywords, ...additions] };
        all[existingIdx] = rule;
      } else {
        rule = {
          id: `ov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          accountName: firm.name,
          acntEuId: firm.id,
          keywords: kws,
          matchMode,
          notes: notes.trim() || undefined,
        };
        all.push(rule);
      }
      await saveOverrides(all);
      onSaved?.(rule);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void save();
    }
  };

  return (
    <Modal title="Kelime kuralı ekle" detail="Bu kelimeyi içeren bütün mesajlar seçtiğin firmaya önerilir." onClose={onClose}>
      <div>
        <label htmlFor="rule-keyword">Kelime</label>
        <input id="rule-keyword" data-autofocus type="text" value={keyword} onKeyDown={handleKey} spellCheck={false}
          placeholder="Birden fazlaysa virgülle ayır" onChange={(e) => setKeyword(e.target.value)} />
        <label htmlFor="rule-firm">Firma</label>
        <select id="rule-firm" value={firmId} onChange={(e) => setFirmId(e.target.value)}>
          <option value="">Firma seç</option>
          {firms.map((firm) => (
            <option key={firm.id} value={firm.id}>{firm.heads.slice(0, 3).join(", ")} ({firm.company})</option>
          ))}
        </select>
        <label htmlFor="rule-mode">Eşleşme</label>
        <select id="rule-mode" value={matchMode} onChange={(e) => setMatchMode(e.target.value as OverrideMatchMode)}>
          <option value="contains">Kelimeyi içeriyorsa</option>
          <option value="exact">Alan yalnız bu kelimeyse</option>
        </select>
        <label htmlFor="rule-notes">Not</label>
        <input id="rule-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <div className="actions">
        <button className="primary" onClick={() => void save()} disabled={saving || !keyword.trim() || !firmId}><Save size={14} /> Kaydet</button>
        <button className="ghost" onClick={onClose}>Vazgeç</button>
      </div>
    </Modal>
  );
}
