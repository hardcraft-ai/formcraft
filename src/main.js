// SPDX-License-Identifier: Apache-2.0
import { mount } from 'svelte';
import App from './App.svelte';
import { lang } from './lib/i18n.js';
import './fonts/fonts.css';
import './table.css';
import './styles.css';

document.documentElement.lang = lang;
mount(App, { target: document.getElementById('app') });
