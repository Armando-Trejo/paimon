import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { WorkspaceProvider } from './workspace/WorkspaceProvider.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {/* Navegación y trabajo en curso por encima de App: así una herramienta
        puede entregar su resultado a otra sin que App haga de intermediario. */}
    <WorkspaceProvider>
      <App />
    </WorkspaceProvider>
  </StrictMode>,
)
