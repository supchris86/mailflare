package rs.ltt.android.util;

import java.net.InetAddress;
import okhttp3.HttpUrl;
import okhttp3.Request;
import rs.ltt.jmap.client.http.HttpAuthentication;

/**
 * Wraps Basic or Bearer sign-in so requests stay on the server the person signed in to.
 *
 * <p>Some servers behind a reverse proxy build their JMAP session from the address they listen on
 * inside the box (Mailflare without APP_URL answers with https://0.0.0.0:3000/jmap/api, for
 * instance). Those URLs can't be reached from a phone. When a request points at such an address
 * (unspecified, loopback, link-local or a private network address while the session lives on a
 * public host), it is sent to the session's own server instead, so the credentials never go
 * anywhere else.
 */
public final class SameServerAuthentication implements HttpAuthentication {

    private final HttpAuthentication inner;
    private final HttpUrl sessionResource;

    public SameServerAuthentication(final HttpAuthentication inner, final HttpUrl sessionResource) {
        this.inner = inner;
        this.sessionResource = sessionResource;
    }

    @Override
    public void authenticate(final Request.Builder builder) {
        if (sessionResource != null) {
            try {
                final HttpUrl url = builder.build().url();
                final HttpUrl fixed = fix(url, sessionResource);
                if (fixed != url) builder.url(fixed);
            } catch (final IllegalStateException e) {
                // no URL set yet: nothing to fix
            }
        }
        inner.authenticate(builder);
    }

    @Override
    public String getUsername() {
        return inner.getUsername();
    }

    /** Returns url moved to the session's server when it points at an address phones can't reach. */
    public static HttpUrl fix(final HttpUrl url, final HttpUrl session) {
        if (url.host().equals(session.host()) && url.port() == session.port()) return url;
        if (!isInternal(url.host()) || isInternal(session.host())) return url;
        return url.newBuilder()
                .scheme(session.scheme())
                .host(session.host())
                .port(session.port())
                .build();
    }

    static boolean isInternal(final String host) {
        final String h = host.toLowerCase();
        if (h.equals("localhost") || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
            return true;
        }
        if (!isIpLiteral(h)) return false;
        try {
            final InetAddress a = InetAddress.getByName(h); // a literal: no DNS lookup
            return a.isAnyLocalAddress()
                    || a.isLoopbackAddress()
                    || a.isLinkLocalAddress()
                    || a.isSiteLocalAddress();
        } catch (final Exception e) {
            return false;
        }
    }

    private static boolean isIpLiteral(final String h) {
        return h.matches("[0-9.]+") || h.contains(":");
    }
}
