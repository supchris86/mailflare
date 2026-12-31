//! Post: whether someone is using this computer right now, for Gmail-style notifications (a computer that's in use
//! announces new mail; one that's locked or left alone stays quiet and lets the phone or the computer in use do it).
//!
//! - [`seconds`]: seconds since the last keyboard, mouse or touch input in this session.
//! - [`locked`]: the lock screen (or another secure desktop) is up (Windows; macOS reports false and relies on
//!   the idle time, which grows while the screen is locked).

/// Seconds since the last input in this session, or None if the system wouldn't say.
#[cfg(windows)]
pub fn seconds() -> Option<u64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: `info` is a valid, writable LASTINPUTINFO whose cbSize is set as the API requires.
    let ok = unsafe { GetLastInputInfo(&mut info) }.as_bool();
    if !ok {
        return None;
    }
    // SAFETY: GetTickCount has no preconditions. Both values are 32-bit tick counts, so the difference wraps
    // correctly every ~49.7 days.
    let now = unsafe { GetTickCount() };
    Some(u64::from(now.wrapping_sub(info.dwTime)) / 1000)
}

/// True while the lock screen (or another secure desktop) is up: this session can't open the input desktop then.
#[cfg(windows)]
pub fn locked() -> bool {
    use windows::Win32::System::StationsAndDesktops::{
        CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_SWITCHDESKTOP, OpenInputDesktop,
    };

    // SAFETY: plain call with constant arguments; a handle it returns is closed right below.
    match unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_SWITCHDESKTOP) } {
        Ok(desk) => {
            // SAFETY: `desk` was just opened by OpenInputDesktop and is closed exactly once.
            let _ = unsafe { CloseDesktop(desk) };
            false
        }
        Err(_) => true,
    }
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

/// Seconds since the last input in this login session, or None if the system wouldn't say.
#[cfg(target_os = "macos")]
pub fn seconds() -> Option<u64> {
    // kCGEventSourceStateCombinedSessionState = 0, kCGAnyInputEventType = ~0.
    // SAFETY: a pure query with valid constant arguments.
    let secs = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
    (secs.is_finite() && secs >= 0.0).then(|| secs as u64)
}

/// macOS: not detected directly; the idle time covers it (nobody types while the screen is locked).
#[cfg(target_os = "macos")]
pub fn locked() -> bool {
    false
}
