package rs.ltt.jmap.mua.util;

/** Post: a KeywordLabel for keywords Ltt.rs doesn't know (KeywordLabel.of only accepts its own), e.g. $pinned. */
public final class PostKeywordLabels {
    private PostKeywordLabels() {}

    public static KeywordLabel custom(final String keyword) {
        return new KeywordLabel(keyword, null);
    }
}
