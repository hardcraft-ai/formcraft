// SPDX-License-Identifier: Apache-2.0
import { mount } from 'svelte';
import App from './App.svelte';
import { lang } from './lib/i18n.js';
import './styles.css';

document.documentElement.lang = lang;
mount(App, { target: document.getElementById('app') });
