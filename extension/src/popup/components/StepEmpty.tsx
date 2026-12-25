import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Lock } from "lucide-react";

interface Props {
  /** Where to send the operator when they hit the CTA. */
  ctaPath: string;
  /** Display label for the prerequisite (e.g. "Ayarlar"). */
  ctaLabel: string;
  /** Headline shown beneath the icon. */
  title: string;
  /** Longer explanation; one or two short sentences. */
  hint: string;
  /** Optional icon override. Defaults to <Lock />. */
  icon?: ReactNode;
}

/**
 * Shown in place of a step's real content when its prerequisites
 * haven't been met yet (no session, no items, no matches). Replaces
 * the previous bare `<div className="empty">` with a structured
 * explanation and a clear CTA back to the prerequisite.
 */
export function StepEmpty({ ctaPath, ctaLabel, title, hint, icon }: Props) {
  const navigate = useNavigate();
  return (
    <div className="empty empty--locked">
      <div className="empty__icon">
        {icon ?? <Lock size={32} />}
      </div>
      <div className="title">{title}</div>
      <div className="hint">{hint}</div>
      <button className="primary" onClick={() => navigate(ctaPath)}>
        {ctaLabel} <ArrowRight size={12} />
      </button>
    </div>
  );
}