import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import './styles/share-recipe.css';
import './styles/craft.css';
import './styles/chat.css';
import './styles/landing.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { Router } from './lib/router.js';

// WHY: a temporary switch so the two candidate palettes can be compared on one deploy; the stylesheet's token block is the palette itself.
const palette = new URLSearchParams(location.search).get('palette');
if (palette === 'sky' || palette === 'cream') document.documentElement.dataset.palette = palette;
const router = new Router();
router.start();
// WHY: the served page holds static words for readers without JavaScript; the viewer takes over the whole body.
const root = document.createElement('div');
root.id = 'root';
document.body.replaceChildren(root);
createRoot(root).render(<StrictMode><App router={router} /></StrictMode>);
