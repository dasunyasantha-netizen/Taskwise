import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { installKeyboardSafe } from './lib/keyboardSafe'
import './index.css'

installKeyboardSafe()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
