/**
 * Selector en píldoras, con scroll horizontal.
 *
 * Para elegir entre pocas opciones cortas (modelo, preset, formato) ocupa una
 * fila en vez de una lista vertical de tarjetas, que era lo que empujaba la
 * acción principal fuera de la pantalla en móvil.
 *
 * @param {Array<{id:string, label:string, meta?:string}>} options
 */
export default function ChipGroup({ options, value, onChange, label, ariaLabel }) {
  return (
    <div className="control-group">
      {label && <span className="control-label">{label}</span>}
      <div className="chip-group" role="radiogroup" aria-label={ariaLabel || label}>
        {options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={value === opt.id}
            className={`chip${value === opt.id ? ' active' : ''}`}
            onClick={() => onChange(opt.id)}
          >
            {opt.label}
            {opt.meta && <span className="chip-meta">{opt.meta}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
