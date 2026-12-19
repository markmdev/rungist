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
const root = document.createElement('div');
root.id = 'root';
document.body.prepend(root);
createRoot(root).render(<StrictMode><App router={router} /></StrictMode>);
