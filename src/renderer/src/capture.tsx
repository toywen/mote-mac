import './assets/main.css'
import './capture.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import CapturePanel from './CapturePanel'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CapturePanel />
  </StrictMode>
)
