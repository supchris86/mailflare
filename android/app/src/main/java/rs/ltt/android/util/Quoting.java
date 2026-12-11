package rs.ltt.android.util;

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.Collection;
import java.util.Locale;
import rs.ltt.android.entity.EmailWithReferences;
import rs.ltt.jmap.common.entity.EmailAddress;

/** Gmail-style quoting for replies and forwards (Mailflare addition). */
public final class Quoting {

    private Quoting() {}

    public static String quote(final EmailWithReferences email) {
        final String text = email.getText();
        if (text == null || text.trim().isEmpty()) return "";
        final StringBuilder out = new StringBuilder("\n\n");
        out.append("On ").append(date(email)).append(", ").append(sender(email)).append(" wrote:\n");
        for (final String line : text.split("\n", -1)) {
            out.append(line.startsWith(">") ? ">" : "> ").append(line).append('\n');
        }
        return out.toString();
    }

    public static String forward(final EmailWithReferences email) {
        final StringBuilder out = new StringBuilder("\n\n---------- Forwarded message ---------\n");
        out.append("From: ").append(sender(email)).append('\n');
        out.append("Date: ").append(date(email)).append('\n');
        out.append("Subject: ").append(email.subject == null ? "" : email.subject).append('\n');
        final String to = addresses(email.getTo());
        if (!to.isEmpty()) out.append("To: ").append(to).append('\n');
        out.append('\n').append(email.getText() == null ? "" : email.getText());
        return out.toString();
    }

    public static String forwardSubject(final String subject) {
        final String s = subject == null ? "" : subject.trim();
        return s.toLowerCase(Locale.ROOT).startsWith("fwd:") ? s : "Fwd: " + s;
    }

    private static String date(final EmailWithReferences email) {
        final var instant = email.getEffectiveDate();
        if (instant == null) return "";
        return DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
                .withLocale(Locale.getDefault())
                .format(instant.atZone(ZoneId.systemDefault()));
    }

    private static String sender(final EmailWithReferences email) {
        final String from = addresses(email.getFrom());
        return from.isEmpty() ? "Unknown sender" : from;
    }

    private static String addresses(final Collection<EmailAddress> addresses) {
        if (addresses == null) return "";
        final StringBuilder out = new StringBuilder();
        for (final EmailAddress a : addresses) {
            if (out.length() > 0) out.append(", ");
            if (a.getName() != null && !a.getName().isEmpty()) {
                out.append(a.getName()).append(" <").append(a.getEmail()).append('>');
            } else {
                out.append(a.getEmail());
            }
        }
        return out.toString();
    }
}
