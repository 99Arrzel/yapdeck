import Constants from 'expo-constants';
import { isDevice } from 'expo-device';
import type { NotificationResponse } from 'expo-notifications';
import { Linking, Platform } from 'react-native';
import type { Pairing } from '../shared';
import { post } from './api';

const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
const supported = Platform.OS === 'ios' && Constants.executionEnvironment !== 'storeClient' && isDevice && projectId;

export async function changeAlerts(device: Pairing, enable: boolean) {
  if (!enable) {
    await post(device, '/alerts', { push: null });
    return 'iPhone disconnected. Your PC settings are unchanged.';
  }
  if (!supported) {
    const { path } = await post<{ path: string }>(device, '/alerts/setup');
    await Linking.openURL(device.origin + path);
    return 'Add YapDeck Alerts to your Home Screen, open it and tap Enable alerts.';
  }
  const notifications = await import('expo-notifications');
  const permissions = await notifications.requestPermissionsAsync();
  if (!permissions.granted) throw new Error('Allow notifications in iPhone Settings to enable alerts.');
  const { data } = await notifications.getExpoPushTokenAsync({ projectId });
  await post(device, '/alerts', { push: data });
  return 'iPhone linked. Look for a test notification.';
}

export async function listenForAlerts(open: (id: string) => void) {
  if (!supported) {
    if (Platform.OS !== 'ios') return;
    const follow = (url: string | null | undefined) => {
      const id = url?.match(/^exps?:\/\/[^/]+\/--\/session\/([a-f0-9-]{36})$/i)?.[1];
      if (id) open(id);
    };
    follow(await Linking.getInitialURL());
    return Linking.addEventListener('url', event => follow(event.url));
  }
  const notifications = await import('expo-notifications');
  function handle(response: NotificationResponse | null) {
    const id = response?.notification.request.content.data?.id;
    if (typeof id === 'string') {
      open(id);
      notifications.clearLastNotificationResponse();
    }
  }
  handle(notifications.getLastNotificationResponse());
  return notifications.addNotificationResponseReceivedListener(handle);
}
