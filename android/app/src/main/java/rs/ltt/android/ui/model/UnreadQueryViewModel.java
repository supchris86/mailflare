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

/** Post's Unread view (like Sterna's): every unread conversation, whatever folder or label, except Trash and Spam. */
public class UnreadQueryViewModel extends AbstractQueryViewModel {

    private final LiveData<EmailQuery> emailQueryLiveData;

    private UnreadQueryViewModel(final Application application, final long accountId) {
        super(application, accountId);
        this.emailQueryLiveData =
                Transformations.map(
                        queryRepository.getTrashAndJunk(),
                        trashAndJunk -> {
                            final EmailFilterCondition.EmailFilterConditionBuilder filter =
                                    EmailFilterCondition.builder().notKeyword("$seen");
                            if (trashAndJunk != null && trashAndJunk.length > 0) {
                                filter.inMailboxOtherThan(trashAndJunk);
                            }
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
