import { createContext, useContext } from 'react';

/**
 * Contexto y hook, separados del componente proveedor a propósito: exportar
 * constantes y hooks desde el mismo archivo que un componente rompe el fast
 * refresh de Vite (todo el módulo se recarga en cada edición).
 */

export const WorkspaceContext = createContext(null);

/* Objeto inerte para montar una herramienta suelta (tests, aislamiento) sin
   proveedor: nada falla, simplemente no hay encadenado. */
const EMPTY = {
  view: 'home',
  activeTool: null,
  pending: null,
  chain: [],
  openTool: () => {},
  navigate: () => {},
  goBack: () => {},
  sendTo: async () => {},
  takePending: () => null,
  clearChain: () => {},
};

export function useWorkspace() {
  return useContext(WorkspaceContext) || EMPTY;
}
