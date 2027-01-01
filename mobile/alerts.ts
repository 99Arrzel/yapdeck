import Constants from 'expo-constants';
import { isDevice } from 'expo-device';
import type { NotificationResponse } from 'expo-notifications';
import { Platform } from 'react-native';
import type { Pairing } from '../shared';
import { post } from './api';

const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
const supported = Platform.OS === 'ios' && Constants.executionEnvironment !== 'storeClient' && isDevice && projectId;

// The remote push native module isn't available on web or in Expo Go.

export async function changeAlerts(device: Pairing, enable: boolean) {
  if (!enable) return post(device, '/alerts', { push: null });
  if (!supported) throw new Error('Push needs a signed iPhone build with an EAS project. Expo Go and web can show replies while open.');
  const notifications = await import('expo-notifications');
  const permissions = await notifications.requestPermissionsAsync();
  if (!permissions.granted) throw new Error('Allow notifications in iPhone Settings to enable alerts.');
  const { data } = await notifications.getExpoPushTokenAsync({ projectId });
  return post(device, '/alerts', { push: data });
}

export async function listenForAlerts(open: (id: string) => void) {
  if (!supported) return;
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
