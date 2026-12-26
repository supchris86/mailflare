package rs.ltt.android.entity;

import rs.ltt.jmap.common.entity.Attachment;

/** A whole message attached to another one (Post's Forward as attachment): the original's blob, as message/rfc822. */
public class MessageAttachment implements Attachment {
    private final String blobId;
    private final String name;
    private final Long size;

    public MessageAttachment(final String blobId, final String name, final Long size) {
        this.blobId = blobId;
        this.name = name;
        this.size = size;
    }

    @Override
    public String getBlobId() { return blobId; }

    @Override
    public String getType() { return "message/rfc822"; }

    @Override
    public Long getSize() { return size; }

    @Override
    public String getName() { return name; }

    @Override
    public String getCharset() { return null; }
}
