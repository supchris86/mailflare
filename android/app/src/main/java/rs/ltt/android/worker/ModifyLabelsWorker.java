package rs.ltt.android.worker;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Data;
import androidx.work.WorkerParameters;
import com.google.common.base.Strings;
import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import rs.ltt.android.entity.EmailWithMailboxes;
import rs.ltt.android.entity.MailboxWithRoleAndName;
import rs.ltt.android.util.CharSequences;
import rs.ltt.jmap.common.entity.IdentifiableMailboxWithRoleAndName;
import rs.ltt.jmap.common.entity.Role;

public class ModifyLabelsWorker extends AbstractMailboxModificationWorker {

    private static final Logger LOGGER = LoggerFactory.getLogger(ModifyLabelsWorker.class);

    private static final String ADD_KEY = "add";
    private static final String REMOVE_KEY = "remove";
    // Servers that allow one mailbox per email (Mailflare): a label replaces the email's place, so only emails that
    // sit in the mailboxes being changed are touched. A sent reply in the conversation stays in Sent.
    private static final String EXCLUSIVE_KEY = "exclusive";

    private final List<IdentifiableMailboxWithRoleAndName> add;
    private final List<IdentifiableMailboxWithRoleAndName> remove;
    private final boolean exclusive;

    public ModifyLabelsWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
        final Data data = workerParams.getInputData();
        this.add = catchException(() -> of(data.getByteArray(ADD_KEY)));
        this.remove = catchException(() -> of(data.getByteArray(REMOVE_KEY)));
        this.exclusive = data.getBoolean(EXCLUSIVE_KEY, false);
    }

    private static List<IdentifiableMailboxWithRoleAndName> of(final byte[] bytes)
            throws IOException {
        final DataInputStream dataInputStream =
                new DataInputStream(new ByteArrayInputStream(bytes));
        final int count = dataInputStream.readInt();
        if (count == 0) {
            return Collections.emptyList();
        }
        final ImmutableList.Builder<IdentifiableMailboxWithRoleAndName> mailboxesBuilder =
                new ImmutableList.Builder<>();
        for (int i = 0; i < count; ++i) {
            mailboxesBuilder.add(read(dataInputStream));
        }
        return mailboxesBuilder.build();
    }

    private static <T> T catchException(final Callable<T> callable) {
        try {
            return callable.call();
        } catch (final Exception e) {
            throw new RuntimeException(e);
        }
    }

    private static MailboxWithRoleAndName read(final DataInputStream dataInputStream)
            throws IOException {
        final MailboxWithRoleAndName mailbox = new MailboxWithRoleAndName();
        mailbox.id = Strings.emptyToNull(dataInputStream.readUTF());
        final String role = Strings.emptyToNull(dataInputStream.readUTF());
        mailbox.role = role == null ? null : Role.valueOf(role);
        mailbox.name = Strings.emptyToNull(dataInputStream.readUTF());
        return mailbox;
    }

    private static byte[] of(List<IdentifiableMailboxWithRoleAndName> mailboxes)
            throws IOException {
        final ByteArrayOutputStream byteArrayOutputStream = new ByteArrayOutputStream();
        final DataOutputStream dataOutputStream = new DataOutputStream(byteArrayOutputStream);
        dataOutputStream.writeInt(mailboxes.size());
        for (final IdentifiableMailboxWithRoleAndName mailbox : mailboxes) {
            write(dataOutputStream, mailbox);
        }
        return byteArrayOutputStream.toByteArray();
    }

    private static void write(
            final DataOutputStream dataOutputStream,
            final IdentifiableMailboxWithRoleAndName mailbox)
            throws IOException {
        dataOutputStream.writeUTF(Strings.nullToEmpty(mailbox.getId()));
        dataOutputStream.writeUTF(
                mailbox.getRole() == null
                        ? CharSequences.EMPTY_STRING
                        : mailbox.getRole().toString());
        dataOutputStream.writeUTF(Strings.nullToEmpty(mailbox.getName()));
    }

    public static Data data(
            Long account,
            String threadId,
            List<IdentifiableMailboxWithRoleAndName> add,
            List<IdentifiableMailboxWithRoleAndName> remove) {
        return data(account, threadId, add, remove, false);
    }

    public static Data data(
            Long account,
            String threadId,
            List<IdentifiableMailboxWithRoleAndName> add,
            List<IdentifiableMailboxWithRoleAndName> remove,
            boolean exclusive) {
        return new Data.Builder()
                .putLong(ACCOUNT_KEY, account)
                .putString(THREAD_ID_KEY, threadId)
                .putByteArray(ADD_KEY, catchException(() -> of(add)))
                .putByteArray(REMOVE_KEY, catchException(() -> of(remove)))
                .putBoolean(EXCLUSIVE_KEY, exclusive)
                .build();
    }

    /**
     * One mailbox per email (Mailflare): each email that sits only in the mailboxes being changed gets exactly one,
     * the first of {@code add}. Done as one Email/set, because removing the Inbox through the library archives the
     * email as well, and two mailboxes would be refused. A sent reply in the conversation stays in Sent.
     */
    private ListenableFuture<Boolean> replaceMailbox(final List<EmailWithMailboxes> emails) {
        final IdentifiableMailboxWithRoleAndName target = add.isEmpty() ? null : add.get(0);
        if (target == null || target.getId() == null) {
            return com.google.common.util.concurrent.Futures.immediateFuture(false);
        }
        final java.util.Set<String> movable = new java.util.HashSet<>();
        movable.add(target.getId());
        for (final IdentifiableMailboxWithRoleAndName m : remove) if (m.getId() != null) movable.add(m.getId());
        final java.util.Map<String, java.util.Map<String, Object>> patches = new java.util.HashMap<>();
        for (final EmailWithMailboxes e : emails) {
            if (e.mailboxIds.isEmpty() || !movable.containsAll(e.mailboxIds)) continue;
            if (e.mailboxIds.size() == 1 && e.mailboxIds.contains(target.getId())) continue;
            patches.put(e.id, java.util.Collections.singletonMap("mailboxIds", java.util.Collections.singletonMap(target.getId(), true)));
        }
        LOGGER.info("Filing {} of {} emails in thread {} under {}", patches.size(), emails.size(), threadId, target.getName());
        if (patches.isEmpty()) {
            return com.google.common.util.concurrent.Futures.immediateFuture(false);
        }
        final rs.ltt.jmap.mua.Mua mua = getMua();
        final rs.ltt.jmap.common.method.call.email.SetEmailMethodCall call =
                rs.ltt.jmap.common.method.call.email.SetEmailMethodCall.builder()
                        .accountId(mua.getAccountId())
                        .update(patches)
                        .build();
        return com.google.common.util.concurrent.Futures.transformAsync(
                mua.getJmapClient().call(call),
                responses -> {
                    final rs.ltt.jmap.common.method.response.email.SetEmailMethodResponse response =
                            responses.getMain(rs.ltt.jmap.common.method.response.email.SetEmailMethodResponse.class);
                    if (response.getNotUpdated() != null && !response.getNotUpdated().isEmpty()) {
                        final rs.ltt.jmap.common.entity.SetError error = response.getNotUpdated().values().iterator().next();
                        throw new IllegalStateException(
                                "The server didn't file the emails: " + (error.getDescription() != null ? error.getDescription() : String.valueOf(error.getType())));
                    }
                    return com.google.common.util.concurrent.Futures.transform(
                            mua.refresh(), status -> true, com.google.common.util.concurrent.MoreExecutors.directExecutor());
                },
                com.google.common.util.concurrent.MoreExecutors.directExecutor());
    }

    @Override
    protected ListenableFuture<Boolean> modify(final List<EmailWithMailboxes> emails)
            throws ExecutionException {
        if (LOGGER.isInfoEnabled()) {
            LOGGER.info(
                    "Add {} and remove {} from {} emails in thread {}",
                    add.stream()
                            .map(IdentifiableMailboxWithRoleAndName::getName)
                            .collect(Collectors.toList()),
                    remove.stream()
                            .map(IdentifiableMailboxWithRoleAndName::getName)
                            .collect(Collectors.toList()),
                    emails.size(),
                    threadId);
        }
        if (exclusive) {
            return replaceMailbox(emails);
        }
        return getMua().modifyLabels(emails, add, remove);
    }
}
