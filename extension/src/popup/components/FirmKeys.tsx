import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Plus, X } from "lucide-react";
import { addMemory, listMemory, removeMemory, restoreMemory, type MemoryEntry } from "../../lib/memory.js";
import { loadOverrides, saveOverrides, subscribeStorageKey, OVERRIDES_KEY_V2 } from "../../lib/store.js";
import type { KeywordOverride } from "../../types.js";
import { useToast } from "./Toast.js";

interface Props {
  proxyUrl: string;
  accountEuId: string;
  accountName: string;
  readOnly: boolean;
}

/** What makes records go to this firm: learned texts and keyword rules, each removable on its own. */
export function FirmKeys({ proxyUrl, accountEuId, accountName, readOnly }: Props) {
  const toast = useToast();
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [rules, setRules] = useState<KeywordOverride[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const reload = useCallback(async () => {
    try {
      setEntries((await listMemory(proxyUrl)).filter(entry => entry.accountEuId === accountEuId));
      setError(null);
    } catch (err) { setError((err as Error).message); }
  }, [proxyUrl, accountEuId]);

  useEffect(() => {
    let live = true;
    const loadRules = () => void loadOverrides().then(all => {
      if (live) setRules(all.filter(rule => rule.acntEuId === accountEuId));
    });
    void reload();
    loadRules();
    const off = subscribeStorageKey<unknown>(OVERRIDES_KEY_V2, loadRules);
    return () => { live = false; off(); };
  }, [accountEuId, reload]);

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await reload();
    } catch (err) { setError((err as Error).message); }
  };
  const add = () => act(async () => {
    if (!draft.trim()) return;
    await addMemory(proxyUrl, draft, accountEuId, accountName);
    setDraft("");
  });
  const remove = (entry: MemoryEntry) => act(async () => {
    await removeMemory(proxyUrl, [entry.id]);
    toast.push(`"${entry.text}" bu firmadan silindi.`, "info",
      { label: "Geri al", run: () => act(() => restoreMemory(proxyUrl, [entry])) });
  });
  const removeRuleKeyword = async (rule: KeywordOverride, keyword: string) => {
    const all = await loadOverrides();
    await saveOverrides(all.flatMap(other => {
      if (other.id !== rule.id) return [other];
      const keywords = other.keywords.filter(k => k !== keyword);
      return keywords.length ? [{ ...other, keywords }] : [];
    }));
  };

  return (
    <div className="firm-keys">
      {error && <p className="firm-keys__error" role="alert">{error}</p>}
      <ul className="key-list">
        {entries?.map(entry => (
          <li key={entry.id} className="key">{entry.text}
            {!readOnly && <button aria-label={`${entry.text} anahtarını sil`} title="Bu firmadan sil" onClick={() => void remove(entry)}><X size={12} /></button>}
          </li>
        ))}
        {rules.flatMap(rule => rule.keywords.map(keyword => (
          <li key={rule.id + keyword} className="key key--rule" title="Kelime kuralı">{keyword}
            <button aria-label={`${keyword} kuralını sil`} title="Kuraldan çıkar" onClick={() => void removeRuleKeyword(rule, keyword)}><X size={12} /></button>
          </li>
        )))}
        {entries?.length === 0 && rules.length === 0 && <li className="muted">Bu firmaya kayıtlı anahtar yok.</li>}
      </ul>
      <div className="firm-keys__add">
        {!readOnly && <>
          <input type="text" aria-label="Yeni anahtar" placeholder="Yeni anahtar, örneğin ycizo" value={draft} spellCheck={false}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") void add(); }} />
          <button disabled={!draft.trim()} onClick={() => void add()}><Plus size={14} /> Ekle</button>
        </>}
        <Link to="/memory">Tüm hafızayı yönet</Link>
      </div>
    </div>
  );
}
