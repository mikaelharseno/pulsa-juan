import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

/** Regex matching a link that hands off to another app (WhatsApp, Telegram); such a link opens that app directly. */
const APP_LINK = /^(whatsapp:|tg:|https?:\/\/(wa\.me|api\.whatsapp\.com|t\.me)\/)/i;

/**
 * Open a link from the app. A web page (http/https) opens in the in-app browser (Chrome Custom Tabs on Android,
 * Safari View Controller on iOS) with a close button back to the app. A WhatsApp or Telegram link and any other
 * scheme open their own app. On web every link opens in a new tab.
 */
export function openLink(url: string) {
  if (Platform.OS === 'web') {
    window.open(url, '_blank');
    return;
  }
  if (/^https?:\/\//i.test(url) && !APP_LINK.test(url)) {
    WebBrowser.openBrowserAsync(url, { showTitle: true, enableBarCollapsing: true }).catch(() => Linking.openURL(url).catch(() => {}));
    return;
  }
  Linking.openURL(url).catch(() => {});
}
