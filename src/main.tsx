import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './ui/styles.css'

// Phones opening /?controller=CODE get the controller only. The 3D game is a separate chunk they never download.
const controllerCode = new URLSearchParams(window.location.search).get('controller')
const root = createRoot(document.getElementById('root')!)

if (controllerCode) {
  void import('./ui/PhoneController').then(({ PhoneController }) =>
    root.render(
      <StrictMode>
        <PhoneController roomCode={controllerCode} />
      </StrictMode>,
    ),
  )
} else {
  void import('./ui/App').then(({ App }) =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
}
