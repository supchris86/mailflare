package rs.ltt.android.ui.model;

import android.app.Application;
import androidx.annotation.NonNull;
import androidx.lifecycle.LiveData;
import androidx.lifecycle.Transformations;
import androidx.lifecycle.ViewModel;
import androidx.lifecycle.ViewModelProvider;
import rs.ltt.android.entity.MailboxOverviewItem;
import rs.ltt.android.entity.QueryInfo;
import rs.ltt.jmap.common.entity.Comparator;
import rs.ltt.jmap.common.entity.filter.EmailFilterCondition;
import rs.ltt.jmap.common.entity.query.EmailQuery;
import rs.ltt.jmap.mua.util.LabelWithCount;

/**
 * Post (like Sterna's quick filters and sort): a folder's mail, filtered to unread, starred and/or
 * with attachments, in the chosen order. The server does the filtering and sorting (JMAP
 * Email/query); Ltt.rs caches the result like any other list, so it also works offline.
 */
public class FilteredQueryViewModel extends AbstractQueryViewModel {

    public static final String SORT_NEWEST = "newest";
    public static final String SORT_OLDEST = "oldest";
    public static final String SORT_SENDER = "sender";
    public static final String SORT_SUBJECT = "subject";

    private final long accountId;
    private final String mailboxId;
    private final LiveData<MailboxOverviewItem> mailbox;
    public static final String FOCUS_FOCUSED = "focused";
    public static final String FOCUS_OTHER = "other";

    private final LiveData<EmailQuery> query;

    FilteredQueryViewModel(
            final Application application,
            final long accountId,
            final String mailboxId,
            final boolean unread,
            final boolean starred,
            final boolean attachments,
            final String sort,
            final String focus) {
        super(application, accountId);
        this.accountId = accountId;
        this.mailboxId = mailboxId;
        this.mailbox = this.queryRepository.getMailboxOverviewItem(mailboxId);
        this.query =
                Transformations.map(
                        mailbox,
                        box -> {
                            final EmailFilterCondition.EmailFilterConditionBuilder filter =
                                    EmailFilterCondition.builder();
                            if (box != null) filter.inMailbox(box.getId());
                            if (unread) filter.notKeyword("$seen");
                            if (starred) filter.hasKeyword("$flagged");
                            if (attachments) filter.hasAttachment(true);
                            // Post's focused inbox (Mailflare's Promotions tags mail $promotion).
                            if (FOCUS_FOCUSED.equals(focus)) filter.notKeyword("$promotion");
                            if (FOCUS_OTHER.equals(focus)) filter.hasKeyword("$promotion");
                            return EmailQuery.of(filter.build(), comparators(sort), true);
                        });
        init();
    }

    static Comparator[] comparators(final String sort) {
        final Comparator newest = new Comparator("receivedAt", false);
        if (SORT_OLDEST.equals(sort)) return new Comparator[] {new Comparator("receivedAt", true)};
        if (SORT_SENDER.equals(sort)) return new Comparator[] {new Comparator("from", true), newest};
        if (SORT_SUBJECT.equals(sort)) {
            return new Comparator[] {new Comparator("subject", true), newest};
        }
        return new Comparator[] {newest};
    }

    @Override
    protected LiveData<EmailQuery> getQuery() {
        return query;
    }

    @Override
    public QueryInfo getQueryInfo() {
        return mailboxId == null
                ? new QueryInfo(accountId, QueryInfo.Type.MAIN, null)
                : new QueryInfo(accountId, QueryInfo.Type.MAILBOX, mailboxId);
    }

    @Override
    public LiveData<LabelWithCount> getLabelWithCount() {
        return Transformations.map(mailbox, m -> m);
    }

    public static class Factory implements ViewModelProvider.Factory {
        private final Application application;
        private final long accountId;
        private final String mailboxId;
        private final boolean unread, starred, attachments;
        private final String sort;
        private final String focus;

        public Factory(
                Application application,
                long accountId,
                String mailboxId,
                boolean unread,
                boolean starred,
                boolean attachments,
                String sort) {
            this(application, accountId, mailboxId, unread, starred, attachments, sort, null);
        }

        public Factory(
                Application application,
                long accountId,
                String mailboxId,
                boolean unread,
                boolean starred,
                boolean attachments,
                String sort,
                String focus) {
            this.focus = focus;
            this.application = application;
            this.accountId = accountId;
            this.mailboxId = mailboxId;
            this.unread = unread;
            this.starred = starred;
            this.attachments = attachments;
            this.sort = sort;
        }

        @NonNull
        @Override
        @SuppressWarnings("unchecked")
        public <T extends ViewModel> T create(@NonNull Class<T> modelClass) {
            return (T)
                    new FilteredQueryViewModel(
                            application, accountId, mailboxId, unread, starred, attachments, sort, focus);
        }
    }
}
