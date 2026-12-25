//! Post: local accounts whose calendars come over CalDAV (see `syncer::dav`). The cached account's features
//! read this, so the Calendar module shows for them although their JMAP session has no calendars.

use std::{collections::HashSet, sync::{LazyLock, RwLock}};

static CALENDARS: LazyLock<RwLock<HashSet<String>>> = LazyLock::new(|| RwLock::new(HashSet::new()));

pub fn set_calendars(account: &str, on: bool) {
    let mut s = CALENDARS.write().unwrap_or_else(std::sync::PoisonError::into_inner);
    if on {
        s.insert(account.to_owned());
    } else {
        s.remove(account);
    }
}

pub fn calendars(account: &str) -> bool {
    CALENDARS.read().unwrap_or_else(std::sync::PoisonError::into_inner).contains(account)
}

static CONTACTS: LazyLock<RwLock<HashSet<String>>> = LazyLock::new(|| RwLock::new(HashSet::new()));

pub fn set_contacts(account: &str, on: bool) {
    let mut s = CONTACTS.write().unwrap_or_else(std::sync::PoisonError::into_inner);
    if on {
        s.insert(account.to_owned());
    } else {
        s.remove(account);
    }
}

pub fn contacts(account: &str) -> bool {
    CONTACTS.read().unwrap_or_else(std::sync::PoisonError::into_inner).contains(account)
}

/// Post: the primary Mailflare account, whose automatic reply and signatures go through Mailflare's own API
/// (see `app::mailflare_settings`).
static MAILFLARE: LazyLock<RwLock<HashSet<String>>> = LazyLock::new(|| RwLock::new(HashSet::new()));

pub fn set_mailflare(account: &str, on: bool) {
    let mut s = MAILFLARE.write().unwrap_or_else(std::sync::PoisonError::into_inner);
    if on {
        s.insert(account.to_owned());
    } else {
        s.remove(account);
    }
}

pub fn mailflare(account: &str) -> bool {
    MAILFLARE.read().unwrap_or_else(std::sync::PoisonError::into_inner).contains(account)
}
