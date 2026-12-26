package rs.ltt.android.util;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import rs.ltt.jmap.common.entity.filter.EmailFilterCondition;
import rs.ltt.jmap.common.entity.query.EmailQuery;
import rs.ltt.jmap.mua.util.StandardQueries;

/**
 * Post's search operators, like Sterna's filter chips: from:, to:, subject:, has:attachment,
 * after:YYYY-MM-DD, before:YYYY-MM-DD. Quoted values ("from:\"Jane Doe\"") are allowed. Without
 * operators, the search is the usual one.
 */
public final class SearchOperators {

    private static final Pattern TOKEN =
            Pattern.compile("(?i)\\b(from|to|subject|has|after|before):(\"[^\"]*\"|\\S+)");

    private SearchOperators() {}

    public static boolean hasOperators(final String raw) {
        return raw != null && TOKEN.matcher(raw).find();
    }

    public static EmailQuery search(final String raw, final String[] trashAndJunk) {
        if (!hasOperators(raw)) return StandardQueries.search(raw, trashAndJunk);
        final EmailFilterCondition.EmailFilterConditionBuilder f = EmailFilterCondition.builder();
        final Matcher m = TOKEN.matcher(raw);
        final StringBuilder rest = new StringBuilder();
        int last = 0;
        while (m.find()) {
            rest.append(raw, last, m.start()).append(' ');
            last = m.end();
            final String key = m.group(1).toLowerCase();
            String value = m.group(2);
            if (value.length() >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
                value = value.substring(1, value.length() - 1);
            }
            if (value.isEmpty()) continue;
            switch (key) {
                case "from" -> f.from(value);
                case "to" -> f.to(value);
                case "subject" -> f.subject(value);
                case "has" -> {
                    if (value.toLowerCase().startsWith("attach")) f.hasAttachment(true);
                }
                case "after" -> {
                    final Instant at = day(value);
                    if (at != null) f.after(at);
                }
                case "before" -> {
                    final Instant at = day(value);
                    if (at != null) f.before(at);
                }
                default -> {}
            }
        }
        rest.append(raw.substring(last));
        final String text = rest.toString().trim().replaceAll("\\s+", " ");
        if (!text.isEmpty()) f.text(text);
        if (trashAndJunk != null && trashAndJunk.length > 0) f.inMailboxOtherThan(trashAndJunk);
        return EmailQuery.of(f.build(), StandardQueries.SORT_DEFAULT, true);
    }

    private static Instant day(final String value) {
        try {
            return LocalDate.parse(value).atStartOfDay(ZoneId.systemDefault()).toInstant();
        } catch (final Exception e) {
            return null;
        }
    }

    /** Splits a search into its operator chips (for display). */
    public static List<String> chips(final String raw) {
        final List<String> out = new ArrayList<>();
        if (raw == null) return out;
        final Matcher m = TOKEN.matcher(raw);
        while (m.find()) out.add(m.group());
        return out;
    }
}
