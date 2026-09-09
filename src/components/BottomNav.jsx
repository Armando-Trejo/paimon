import { Home, Clock, Plus, Settings } from 'lucide-react';

/**
 * Navegación principal en píldora flotante.
 *
 * Sustituye al patrón anterior de "header + botón atrás", que dejaba toda la
 * navegación en la esquina superior izquierda — el punto más lejano del pulgar
 * en un móvil sujeto con una mano. El FAB central abre el selector de
 * herramienta desde cualquier vista.
 */
const ITEMS = [
  { id: 'home',     label: 'Inicio',    Icon: Home },
  { id: 'recent',   label: 'Recientes', Icon: Clock },
  { id: 'settings', label: 'Ajustes',   Icon: Settings },
];

/* Definido fuera del componente: crearlo en cada render remonta el subárbol
   entero y React lo marca como error. */
function NavItem({ id, label, Icon, view, onNavigate }) {
  return (
    <button
      className={`bottom-nav-item${view === id ? ' active' : ''}`}
      onClick={() => onNavigate(id)}
      aria-current={view === id ? 'page' : undefined}
    >
      <Icon size={19} />
      <span>{label}</span>
    </button>
  );
}

export default function BottomNav({ view, onNavigate, onOpenTools }) {
  const [home, recent, settings] = ITEMS;

  return (
    <nav className="bottom-nav" aria-label="Navegación principal">
      <NavItem {...home} view={view} onNavigate={onNavigate} />
      <NavItem {...recent} view={view} onNavigate={onNavigate} />
      <button className="bottom-nav-fab" onClick={onOpenTools} aria-label="Abrir herramientas">
        <Plus size={24} />
      </button>
      <NavItem {...settings} view={view} onNavigate={onNavigate} />
      {/* Hueco simétrico para que el FAB quede centrado */}
      <span className="bottom-nav-item" aria-hidden="true" style={{ visibility: 'hidden' }} />
    </nav>
  );
}
