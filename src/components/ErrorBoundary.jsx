import { Component } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

/**
 * Captura errores de render y de los hijos.
 *
 * Sin esto, un fallo al cargar un modelo, un worker que revienta o un
 * `OutOfMemory` en canvas tumbaban React entero y dejaban la pantalla en blanco,
 * sin ninguna pista para el usuario ni forma de recuperarse salvo cerrar la app.
 *
 * `resetKey` permite reiniciar el boundary desde fuera: al cambiar de
 * herramienta se limpia el error anterior en vez de quedar atrapado en él.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="error-boundary" role="alert">
        <div className="error-boundary-icon">
          <AlertTriangle size={30} />
        </div>
        <h3>{this.props.title || 'Algo ha fallado'}</h3>
        <p>
          La herramienta se ha detenido de forma inesperada. Tus archivos no se
          han perdido: nada sale de tu dispositivo.
        </p>
        <p className="error-boundary-detail">{error?.message || String(error)}</p>
        <button className="btn-primary" onClick={() => this.setState({ error: null })}>
          <RotateCcw size={16} /> Reintentar
        </button>
      </div>
    );
  }
}
