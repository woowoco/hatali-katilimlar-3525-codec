import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

interface Props {
  title: string;
  detail?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Native modal dialog: the browser keeps focus inside, closes on Escape and
 * returns focus afterwards. Mark the first field with `data-autofocus`.
 */
export function Modal({ title, detail, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // jsdom has no showModal, and the open attribute is enough for tests.
    const element = dialog.current;
    if (typeof element?.showModal === "function") {
      if (!element.open) element.showModal();
    } else element?.setAttribute("open", "");
    element?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, []);
  return (
    <dialog ref={dialog} className="modal" aria-label={title}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === dialog.current) onClose(); }}>
      <div className="modal__body">
        <header className="modal__head">
          <div>
            <h3>{title}</h3>
            {detail && <p>{detail}</p>}
          </div>
          <button className="icon" aria-label="Kapat" onClick={onClose}><X size={16} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
