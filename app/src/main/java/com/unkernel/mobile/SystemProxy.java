package com.unkernel.mobile;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.ProxyInfo;
import android.util.Log;

// Android keeps the Wi-Fi proxy in the network's LinkProperties. Sockets that
// an app opens bypass it, so the guest has to be told about it explicitly.
final class SystemProxy {

    private SystemProxy() {
    }

    static String detect(Context context) {
        try {
            ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
            if (manager == null) return "";
            Network network = manager.getActiveNetwork();
            if (network == null) return "";
            LinkProperties properties = manager.getLinkProperties(network);
            if (properties == null) return "";
            ProxyInfo info = properties.getHttpProxy();
            if (info == null || info.getHost() == null || info.getHost().isEmpty()) return "";
            String host = info.getHost();
            if ("127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host)) {
                // a proxy on the phone itself is not reachable from the guest
                return "";
            }
            return "http://" + host + ":" + info.getPort();
        } catch (Throwable t) {
            Log.w("Unkernel", "cannot read the system proxy", t);
            return "";
        }
    }
}
