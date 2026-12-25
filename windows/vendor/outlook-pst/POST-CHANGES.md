# Post's changes to outlook-pst 1.2.0 (MIT, github.com/microsoft/outlook-pst-rs)

- `src/ltp/heap.rs`: a heap page whose `cFree` doesn't match the page map is accepted (real Outlook files often
  disagree; the count doesn't affect reading). Without this, every message of such files was unreadable.
