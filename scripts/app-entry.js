import { Capacitor, registerPlugin } from '@capacitor/core';

// Android exposes streamed file saving. Browsers continue using native downloads.
window.LobNative = Capacitor;
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('native-app');
window.LobStorage = registerPlugin('LobStorage');

// Load the browser client after the Capacitor bridge is ready.
void import('../public/app.js');
