import { Capacitor, registerPlugin } from '@capacitor/core';

// Android exposes verified file saving and native same-Wi-Fi discovery. Browsers use the standard download flow.
window.LobNative = Capacitor;
if (Capacitor.isNativePlatform()) document.documentElement.classList.add('native-app');
window.LobStorage = registerPlugin('LobStorage');
window.LobDiscovery = registerPlugin('LobDiscovery');

// Load the browser client after the Capacitor bridge is ready.
void import('../public/app.js');
