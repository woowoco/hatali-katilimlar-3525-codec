import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { CODEC_FIRM, firmDirectory, searchFirms, type FirmEntry } from "../../lib/firms.js";
import type { Customer } from "../../types.js";
import { Modal } from "./Modal.js";

const MAX_OPTIONS = 60;

interface Props {
  title: string;
  /** The text being assigned, so the operator sees what the choice is about. */
  detail?: string;
  customers: readonly Customer[];
  currentId?: string;
  /** Offer the "remember this text" checkbox. */
  canRemember?: boolean;
  onPick: (firm: FirmEntry, remember: boolean) => void;
  onClose: () => void;
}

/** Searchable firm list. Every firm choice in the app uses this one dialog. */
export function FirmDialog({ title, detail, customers, currentId, canRemember = false, onPick, onClose }: Props) {
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  // Nothing is active until the operator types or moves, so a stray Enter assigns nothing.
  const [active, setActive] = useState(-1);
  const [remember, setRemember] = useState(true);
  const firms = useMemo(() => [CODEC_FIRM, ...firmDirectory(customers)], [customers]);
  const found = useMemo(() => searchFirms(firms, query), [firms, query]);
  const options = found.slice(0, MAX_OPTIONS);

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter" && options[active]) {
      event.preventDefault();
      onPick(options[active], remember);
    }
  };

  return (
    <Modal title={title} detail={detail} onClose={onClose}>
      <div className="search-field">
        <Search size={14} />
        <input data-autofocus type="text" role="combobox" aria-expanded aria-controls="firm-options" aria-label="Firma ara"
          aria-activedescendant={options[active] ? `firm-option-${active}` : undefined}
          placeholder="Firma veya anahtar kelime ara" value={query} spellCheck={false} onKeyDown={onKeyDown}
          onChange={event => { setQuery(event.target.value); setActive(event.target.value.trim() ? 0 : -1); }} />
      </div>
      <ul id="firm-options" role="listbox" aria-label="Firmalar" ref={list} className="firm-dialog__list">
        {options.map((firm, index) => (
          <li key={firm.id} id={`firm-option-${index}`} role="option" aria-selected={index === active} data-firm={firm.id}
            onMouseMove={() => setActive(index)} onClick={() => onPick(firm, remember)}>
            <span><strong>{firm.heads.slice(0, 4).join(", ")}</strong>{firm.heads.length > 4 && ` +${firm.heads.length - 4}`}</span>
            <span className="firm-dialog__company">{firm.company}{firm.id === currentId && " · şu anki"}</span>
          </li>
        ))}
      </ul>
      {options.length === 0 && <p className="firm-dialog__note">Bu aramaya uyan firma yok.</p>}
      {found.length > MAX_OPTIONS && <p className="firm-dialog__note">{found.length} firmadan ilk {MAX_OPTIONS} tanesi. Aramayla daralt.</p>}
      {canRemember && (
        <label className="check firm-dialog__remember">
          <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
          Bu metni firma hafızasına kaydet
        </label>
      )}
    </Modal>
  );
}
