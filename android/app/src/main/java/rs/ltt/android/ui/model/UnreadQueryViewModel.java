package rs.ltt.android.ui.model;

import android.app.Application;
import androidx.annotation.NonNull;
import androidx.lifecycle.LiveData;
import androidx.lifecycle.MutableLiveData;
import androidx.lifecycle.Transformations;
import androidx.lifecycle.ViewModel;
import androidx.lifecycle.ViewModelProvider;
import rs.ltt.android.entity.QueryInfo;
import rs.ltt.jmap.common.entity.filter.EmailFilterCondition;
import rs.ltt.jmap.common.entity.query.EmailQuery;
import rs.ltt.jmap.mua.util.LabelWithCount;
import rs.ltt.jmap.mua.util.StandardQueries;

/** Post's Unread view: the unread conversations in the Inbox (Focused and Other). */
public class UnreadQueryViewModel extends AbstractQueryViewModel {

    private final LiveData<EmailQuery> emailQueryLiveData;

    private UnreadQueryViewModel(final Application application, final long accountId) {
        super(application, accountId);
        // Post 1.0.59: unread mail in the Inbox (Focused and Other), matching the count beside it. It used to take every
        // folder and label but Trash and Spam, so old unread mail in Archive and elsewhere made the count far too high.
        this.emailQueryLiveData =
                Transformations.map(
                        queryRepository.getMailboxOverviewItem(null),
                        inbox -> {
                            final EmailFilterCondition.EmailFilterConditionBuilder filter =
                                    EmailFilterCondition.builder().notKeyword("$seen");
                            if (inbox != null) filter.inMailbox(inbox.id);
                            return EmailQuery.of(filter.build(), StandardQueries.SORT_DEFAULT, true);
                        });
        init();
    }

    @Override
    protected LiveData<EmailQuery> getQuery() {
        return emailQueryLiveData;
    }

    @Override
    public QueryInfo getQueryInfo() {
        return new QueryInfo(queryRepository.getAccountId(), QueryInfo.Type.MAIN, null);
    }

    @Override
    public LiveData<LabelWithCount> getLabelWithCount() {
        return new MutableLiveData<>(null);
    }

    public static class Factory implements ViewModelProvider.Factory {
        private final Application application;
        private final long accountId;

        public Factory(@NonNull final Application application, final long accountId) {
            this.application = application;
            this.accountId = accountId;
        }

        @NonNull
        @Override
        public <T extends ViewModel> T create(@NonNull final Class<T> modelClass) {
            return modelClass.cast(new UnreadQueryViewModel(application, accountId));
        }
    }
}
