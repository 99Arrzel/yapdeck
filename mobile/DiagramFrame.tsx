import { useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { DiagramFrameProps } from './Diagrams';

export default function DiagramFrame({ uri, onLoad, onMessage, onError }: DiagramFrameProps) {
  const webView = useRef<WebView<unknown>>(null);
  const source = useMemo(() => ({ uri }), [uri]);
  return <View style={styles.offscreen} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <WebView<unknown> ref={webView} source={source} mixedContentMode="never" domStorageEnabled={false}
      allowFileAccess={false} javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false}
      fraudulentWebsiteWarningEnabled={false} thirdPartyCookiesEnabled={false} sharedCookiesEnabled={false}
      // The library opens non-whitelisted URLs externally; filter every navigation ourselves instead.
      originWhitelist={['*']} onShouldStartLoadWithRequest={event => event.url === uri}
      onLoad={event => {
        if (event.nativeEvent.url === uri) onLoad(data => webView.current?.postMessage(data));
        else onError();
      }}
      onMessage={event => { if (event.nativeEvent.url === uri) onMessage(event.nativeEvent.data); }}
      onError={onError} onHttpError={onError} onContentProcessDidTerminate={onError} onRenderProcessGone={onError} />
  </View>;
}

const styles = StyleSheet.create({ offscreen: { position: 'absolute', top: 0, left: 0, width: 1, height: 1, opacity: 0 } });
