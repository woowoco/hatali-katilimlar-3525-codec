import { useCallback, useEffect, useMemo, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { BookMarked, Plus, Search, Trash2 } from "lucide-react";
import { CODEC_FIRM, firmParts, normalizeSearch, type FirmEntry } from "../../lib/firms.js";
import {
  addMemory, listMemory, removeMemory, restoreMemory, updateMemory, type MemoryEntry, type MemorySource,
} from "../../lib/memory.js";
import { CODEC_ACCOUNT_EU_ID } from "../../types.js";
import type { RouteCtx } from "../App.js";
import { FirmDialog } from "./FirmDialog.js";
import { OverrideEditor } from "./OverrideEditor.js";
import { useToast } from "./Toast.js";

const FIRMS_SHOWN = 40;
const KEYS_SHOWN = 30;
const SOURCE_LABEL: Record<MemorySource, string> = {
  corrected: "Senin düzeltmen", approved: "Ücretlendirme onayın", manual: "Elle eklendi",
};

/** Firm memory page: every learned text, grouped by firm, and the keyword rules. */
export function StepMemory() {
  const { settings, session } = useOutletContext<RouteCtx>();
  const { proxyUrl, demoMode } = settings;
  const toast = useToast();
  const [tab, setTab] = useState<"keys" | "rules">("keys");
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<MemorySource | "all">("all");
  const [shown, setShown] = useState(FIRMS_SHOWN);
  const [draft, setDraft] = useState("");
  const [draftFirm, setDraftFirm] = useState<FirmEntry | null>(null);
  const [editing, setEditing] = useState<{ entry: MemoryEntry; text: string } | null>(null);
  const [picking, setPicking] = useState<"add" | "move" | null>(null);

  const reload = useCallback(async () => {
    try {
      setEntries(await listMemory(proxyUrl));
      setError(null);
    } catch (err) { setError((err as Error).message); }
  }, [proxyUrl]);
  useEffect(() => { void reload(); }, [reload]);

  /** Run one change, refresh the list and offer to undo it. */
  const act = async (work: () => Promise<{ message: string; undo: () => Promise<unknown> } | void>) => {
    try {
      const done = await work();
      await reload();
      if (done) toast.push(done.message, "success", { label: "Geri al", run: async () => {
        try { await done.undo(); } catch (err) { toast.push((err as Error).message, "error"); }
        await reload();
      } });
    } catch (err) {
      await reload();
      toast.push((err as Error).message, "error");
    }
  };

  const add = () => act(async () => {
    const texts = draft.split(/[,;\n]+/).map(text => text.trim()).filter(Boolean);
    if (!draftFirm || !texts.length) return undefined;
    const added: number[] = [];
    const failed: string[] = [];
    const reasons: string[] = [];
    for (const text of texts) {
      try { added.push((await addMemory(proxyUrl, text, draftFirm.id, draftFirm.name)).id); }
      catch (err) { failed.push(text); reasons.push((err as Error).message); }
    }
    setDraft(failed.join(", "));
    if (reasons.length) toast.push(reasons.join(" "), "error");
    return added.length ? {
      message: `${added.length} anahtar ${draftFirm.heads[0]} firmasına eklendi.`, undo: () => removeMemory(proxyUrl, added),
    } : undefined;
  });

  const remove = (gone: MemoryEntry[]) => act(async () => {
    await removeMemory(proxyUrl, gone.map(entry => entry.id));
    setEditing(null);
    return {
      message: gone.length === 1 ? `"${gone[0].text}" silindi.` : `${gone.length} anahtar silindi.`,
      undo: () => restoreMemory(proxyUrl, gone),
    };
  });

  const change = (entry: MemoryEntry, next: Partial<Pick<MemoryEntry, "text" | "accountEuId" | "accountName">>, message: string) =>
    act(async () => {
      await updateMemory(proxyUrl, entry.id, next);
      setEditing(null);
      const { text, accountEuId, accountName, source } = entry;
      return { message, undo: () => updateMemory(proxyUrl, entry.id, { text, accountEuId, accountName, source }) };
    });

  const catalog = useMemo(() => new Set(session.customers.map(customer => customer.acntEuId)), [session.customers]);
  const firms = useMemo(() => {
    const q = normalizeSearch(query.trim());
    const groups = new Map<string, { id: string; head: string; company: string; entries: MemoryEntry[] }>();
    for (const entry of entries ?? []) {
      if (source !== "all" && entry.source !== source) continue;
      const parts = entry.accountEuId === CODEC_ACCOUNT_EU_ID
        ? { head: CODEC_FIRM.heads[0], company: CODEC_FIRM.company } : firmParts(entry.accountName);
      if (q && ![entry.text, entry.key, parts.head, parts.company].some(text => normalizeSearch(text).includes(q))) continue;
      const group = groups.get(entry.accountEuId) ?? { id: entry.accountEuId, ...parts, entries: [] };
      group.entries.push(entry);
      groups.set(entry.accountEuId, group);
    }
    return [...groups.values()].sort((a, b) => a.head.localeCompare(b.head, "tr"));
  }, [entries, query, source]);

  return (
    <div className="section">
      <h2>Firma Hafızası</h2>
      <p className="page-intro">
        Düzelttiğin ve ücretlendirdiğin metinler burada firmasıyla saklanır. Aynı metin yeniden geldiğinde doğrudan o firma önerilir.
      </p>

      <div className="segmented" role="tablist" aria-label="Hafıza bölümü">
        <button role="tab" aria-selected={tab === "keys"} onClick={() => setTab("keys")}>Öğrenilen anahtarlar</button>
        <button role="tab" aria-selected={tab === "rules"} onClick={() => setTab("rules")}>Kelime kuralları</button>
      </div>

      {tab === "rules" ? (
        <div className="card">
          <p className="page-intro">Kelime kuralı, içinde o kelime geçen bütün mesajlara uygulanır. Öğrenilen anahtar ise yalnız aynı metne uygulanır ve kuraldan önce gelir.</p>
          <OverrideEditor customers={session.customers} items={session.items} />
        </div>
      ) : <>
        {error && <div className="notice notice--danger" role="alert"><span>{error}</span><button onClick={() => void reload()}>Yeniden dene</button></div>}
        {demoMode && <div className="notice">Demo modunda hafıza yalnız görüntülenir.</div>}

        {!demoMode && (
          <form className="card memory-add" onSubmit={event => { event.preventDefault(); void add(); }}>
            <input type="text" aria-label="Yeni anahtar" placeholder="Yeni anahtar, örneğin ycizo. Birden fazlaysa virgülle ayır."
              value={draft} spellCheck={false} onChange={event => setDraft(event.target.value)} />
            <button type="button" className="memory-add__firm" disabled={!session.customers.length} onClick={() => setPicking("add")}
              title={session.customers.length ? undefined : "Firma listesi için önce Verileri Çek adımını tamamla"}>
              {draftFirm ? draftFirm.heads[0] : "Firma seç"}
            </button>
            <button className="primary" disabled={!draft.trim() || !draftFirm || !entries}><Plus size={14} /> Ekle</button>
          </form>
        )}

        <div className="filter-bar">
          <div className="search-field">
            <Search size={14} />
            <input type="text" aria-label="Hafızada ara" placeholder="Anahtar veya firma ara" value={query} spellCheck={false}
              onChange={event => { setQuery(event.target.value); setShown(FIRMS_SHOWN); }} />
          </div>
          <select aria-label="Kaynak" value={source} onChange={event => setSource(event.target.value as MemorySource | "all")}>
            <option value="all">Tüm kaynaklar</option>
            {Object.entries(SOURCE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          {entries && <span className="muted">{firms.length} firma, {firms.reduce((sum, firm) => sum + firm.entries.length, 0)} anahtar</span>}
        </div>

        {entries && !firms.length && (
          <div className="empty">
            <BookMarked size={28} className="icon" />
            <div className="title">{entries.length ? "Aramaya uyan anahtar yok" : "Hafıza henüz boş"}</div>
            {!entries.length && <div className="hint">İnceleme ekranında bir kaydın firmasını değiştirdiğinde veya ücretlendirdiğinde metni buraya eklenir.</div>}
          </div>
        )}

        <div className="memory-firms">
          {firms.slice(0, shown).map(firm => (
            <MemoryFirm key={firm.id} firm={firm} readOnly={demoMode} editing={editing}
              missing={catalog.size > 0 && firm.id !== CODEC_ACCOUNT_EU_ID && !catalog.has(firm.id)}
              canMove={session.customers.length > 0}
              onEdit={setEditing} onMove={() => setPicking("move")} onRemove={remove}
              onRename={(entry, text) => change(entry, { text }, "Anahtar değiştirildi.")} />
          ))}
        </div>
        {firms.length > shown && <button onClick={() => setShown(count => count + FIRMS_SHOWN)}>Daha fazla firma göster</button>}
      </>}

      {picking && (
        <FirmDialog customers={session.customers} title={picking === "add" ? "Anahtarın firması" : "Anahtarı taşı"}
          detail={picking === "move" ? editing?.entry.text : draft} currentId={picking === "move" ? editing?.entry.accountEuId : draftFirm?.id}
          onClose={() => setPicking(null)}
          onPick={firm => {
            setPicking(null);
            if (picking === "add") setDraftFirm(firm);
            else if (editing) void change(editing.entry, { accountEuId: firm.id, accountName: firm.name },
              `"${editing.entry.text}" ${firm.heads[0]} firmasına taşındı.`);
          }} />
      )}
    </div>
  );
}

interface MemoryFirmProps {
  firm: { id: string; head: string; company: string; entries: MemoryEntry[] };
  readOnly: boolean;
  /** The firm is no longer in the fetched catalog, so its keys are ignored. */
  missing: boolean;
  canMove: boolean;
  editing: { entry: MemoryEntry; text: string } | null;
  onEdit: (next: { entry: MemoryEntry; text: string } | null) => void;
  onMove: () => void;
  onRename: (entry: MemoryEntry, text: string) => void;
  onRemove: (entries: MemoryEntry[]) => void;
}

function MemoryFirm({ firm, readOnly, missing, canMove, editing, onEdit, onMove, onRename, onRemove }: MemoryFirmProps) {
  const [all, setAll] = useState(false);
  const open = editing && firm.entries.some(entry => entry.id === editing.entry.id) ? editing : null;
  return (
    <section className="card memory-firm" data-firm-key={firm.id}>
      <header>
        <div className="firm-name"><strong>{firm.head}</strong><span>{firm.company}</span></div>
        {missing && <span className="pill warning">Güncel listede yok, kullanılmıyor</span>}
        <span className="muted">{firm.entries.length} anahtar</span>
        {!readOnly && firm.entries.length > 1 && <button className="icon" aria-label={`${firm.head} anahtarlarının hepsini sil`} title="Listelenen anahtarların hepsini sil"
          onClick={() => { if (window.confirm(`${firm.head} firmasında listelenen ${firm.entries.length} anahtar silinsin mi?`)) onRemove(firm.entries); }}><Trash2 size={14} /></button>}
      </header>
      <ul className="key-list">
        {firm.entries.slice(0, all ? undefined : KEYS_SHOWN).map(entry => (
          <li key={entry.id}>
            <button className="key" aria-expanded={open?.entry.id === entry.id} disabled={readOnly}
              onClick={() => onEdit(open?.entry.id === entry.id ? null : { entry, text: entry.text })}>{entry.text}</button>
          </li>
        ))}
        {!all && firm.entries.length > KEYS_SHOWN && <li><button className="link" onClick={() => setAll(true)}>{firm.entries.length - KEYS_SHOWN} anahtar daha</button></li>}
      </ul>
      {open && (
        <form className="memory-edit" onSubmit={event => { event.preventDefault(); onRename(open.entry, open.text); }}>
          <input autoFocus type="text" aria-label="Anahtar metni" value={open.text} spellCheck={false}
            onChange={event => onEdit({ ...open, text: event.target.value })}
            onKeyDown={event => { if (event.key === "Escape") onEdit(null); }} />
          <button className="primary" disabled={!open.text.trim() || open.text.trim() === open.entry.text}>Kaydet</button>
          <button type="button" disabled={!canMove} title={canMove ? undefined : "Firma listesi için önce Verileri Çek adımını tamamla"} onClick={onMove}>Başka firmaya taşı</button>
          <button type="button" className="danger" onClick={() => onRemove([open.entry])}><Trash2 size={14} /> Sil</button>
          <span className="muted">{SOURCE_LABEL[open.entry.source]}, {open.entry.uses} kayıt, {new Date(open.entry.updatedAt).toLocaleDateString("tr-TR")}</span>
        </form>
      )}
    </section>
  );
}
