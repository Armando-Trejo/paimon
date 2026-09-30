import { ArrowRight } from 'lucide-react';
import { getChainTargets } from '../toolCatalog';
import { useWorkspace } from '../workspace/context';

/**
 * «Continuar en …»: entrega el resultado de una herramienta a la siguiente sin
 * pasar por la galería.
 *
 * Aparece junto a la acción de guardar, nunca en su lugar: encadenar es lo
 * añadido, guardar sigue siendo lo que la mayoría viene a hacer.
 *
 * @param {string} from  id de la herramienta de origen
 * @param {() => Promise<{blob?:Blob, dataUrl?:string, name?:string, type?:string}>} getResult
 *        Se resuelve SOLO al pulsar: componer el resultado a resolución
 *        completa es caro y no debe correr en cada render por si acaso.
 * @param {string} [stepLabel]  qué se hizo, para el rastro de pasos
 */
export default function ChainNext({ from, getResult, stepLabel }) {
  const { sendTo, chain } = useWorkspace();
  const targets = getChainTargets(from);
  if (!targets.length) return null;

  const handle = async (toolId) => {
    const result = await getResult();
    if (!result) return;
    await sendTo(toolId, result, from, stepLabel);
  };

  return (
    <section className="chain-next">
      <div className="section-label">
        <span>Continuar en</span>
      </div>
      <div className="chain-next-row">
        {targets.map(({ id, label, Icon, accent }) => (
          <button
            key={id}
            type="button"
            className="chain-next-btn"
            style={{ '--chain-accent': accent }}
            onClick={() => handle(id)}
          >
            <span className="chain-next-icon"><Icon size={16} /></span>
            {label}
            <ArrowRight size={14} className="chain-next-arrow" />
          </button>
        ))}
      </div>
      {chain.length > 0 && (
        <p className="chain-trail">
          {chain.map((s) => s.label).join(' → ')}
        </p>
      )}
    </section>
  );
}
