import { NavLink } from "react-router-dom";
import { BookMarked, CheckSquare, Download, History, Settings as SettingsIcon, ShieldCheck, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { ProxyStatus } from "./ProxyStatus.js";
import type { SessionState } from "../../lib/store.js";
import type { Settings } from "../../types.js";
import type { Step } from "../App.js";

interface Props {
  reachable: Set<Step>;
  session: SessionState;
  settings: Settings;
  version: string;
}

interface NavItem {
  step: Step;
  label: string;
  icon: ReactNode;
}

const GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "İş akışı", items: [
    { step: "fetch", label: "Verileri Çek", icon: <Download size={16} /> },
    { step: "analyze", label: "Analiz Et", icon: <Sparkles size={16} /> },
    { step: "review", label: "İncele ve Ücretlendir", icon: <CheckSquare size={16} /> },
  ] },
  { title: "Yönetim", items: [
    { step: "memory", label: "Firma Hafızası", icon: <BookMarked size={16} /> },
    { step: "history", label: "Gönderim Geçmişi", icon: <History size={16} /> },
    { step: "settings", label: "Ayarlar", icon: <SettingsIcon size={16} /> },
  ] },
];

/** Brand, navigation and the status lines that must stay in view. */
export function Sidebar({ reachable, session, settings, version }: Props) {
  const done = new Set([...session.chargedIds, ...session.ignoredIds]);
  const waiting = session.matches?.filter(match => match && !done.has(match.transactionId)).length ?? 0;
  const counts: Partial<Record<Step, number>> = { fetch: session.items.length, review: waiting };
  return (
    <aside className="app-sidebar">
      <h1 className="app-brand">Hatalı Katılımlar <span>3525</span></h1>
      <nav aria-label="Ana menü">
        {GROUPS.map(group => (
          <div key={group.title} className="nav-group">
            <h2>{group.title}</h2>
            {group.items.map(({ step, label, icon }) => {
              const open = reachable.has(step);
              return (
                <NavLink key={step} to={`/${step}`} aria-disabled={!open}
                  className={({ isActive }) => `nav__item${isActive ? " nav__item--active" : ""}${open ? "" : " nav__item--disabled"}`}
                  onClick={event => { if (!open) event.preventDefault(); }}
                  title={open ? undefined : "Önce bir önceki adımı tamamla"}>
                  {icon}
                  <span>{label}</span>
                  {!!counts[step] && <span className="nav__count">{counts[step]!.toLocaleString("tr-TR")}</span>}
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="app-sidebar__footer">
        {settings.demoMode && <span className="pill warning">Demo modu açık</span>}
        <ProxyStatus proxyUrl={settings.proxyUrl} demoMode={settings.demoMode} />
        <span>Model: {settings.model}</span>
        <span className="app-sidebar__safety"><ShieldCheck size={14} /> Yapay zekâ yalnız önerir, ücretlendirmeyi sen başlatırsın.</span>
        <span>Sürüm {version}</span>
      </div>
    </aside>
  );
}
