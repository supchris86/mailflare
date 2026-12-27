//! Post: sends Win+H, which opens Windows voice typing in the focused text box (dictation in Compose).

use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VIRTUAL_KEY, VK_LWIN,
};

fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, time: 0, dwExtraInfo: 0 },
        },
    }
}

/// Presses and releases Win+H; false if Windows didn't take all four key events.
pub fn press_win_h() -> bool {
    let h = VIRTUAL_KEY(0x48);
    let inputs = [key(VK_LWIN, false), key(h, false), key(h, true), key(VK_LWIN, true)];
    // SAFETY: the INPUT array is fully initialised and its element size is passed alongside.
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    sent as usize == inputs.len()
}
