import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import './styles/share-recipe.css';
import './styles/craft.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { Router } from './lib/router.js';

const router = new Router();
router.start();
// WHY: the served page holds static words for readers without JavaScript; the viewer takes over the whole body.
const root = document.createElement('div');
root.id = 'root';
document.body.replaceChildren(root);
createRoot(root).render(<StrictMode><App router={router} /></StrictMode>);
