//! 发送系统原生通知。
//!
//! 邮件通知点开必须能跳到那封信, 点击回调是硬需求, 因此各平台各写原生实现:
//! - Windows: WinRT toast (`windows` crate; a click opens `czlmail://notify/...`, which also starts a closed Post), 通知归属 AppUserModelID, 显示名与图标写在注册表里。
//! - macOS / iOS / Android: 原生通知由宿主 (Tauri 壳或原生壳) 发, 内核经 [`set_poster`] 交出去,
//!   用户点开时宿主调 [`activated`] 把 ActionID 送回来。macOS 上宿主没登记时退回 osascript
//!   (挂在「脚本编辑器」名下, 点击回不到本应用, 只当兜底)。
//! - 其它平台: 什么都不做 (通知缺失不应妨碍邮件客户端本身可用)。

mod appid;
mod error;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
mod native;
#[cfg(not(any(windows, target_os = "macos", target_os = "ios", target_os = "android")))]
mod noop;
#[cfg(windows)]
mod windows;

use std::sync::Arc;

pub use appid::{DEFAULT_APP_ID, app_for_instance};
pub use error::NotifyError;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
pub use native::{Poster, activated, set_poster};

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
use self::native as platform;
#[cfg(not(any(windows, target_os = "macos", target_os = "ios", target_os = "android")))]
use self::noop as platform;
#[cfg(windows)]
use self::windows as platform;

/// 一条待发送的通知。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Notification {
    pub title: String,
    pub body: String,
    /// 用户点击通知时原样回传, 用于定位到具体邮件 (`<本机账号 id>/<邮件 id>`、`event:`、`task:` 等)。
    pub action_id: String,
}

/// 通知归属的应用。目前只有 Windows 用到: 操作中心里显示的名字与图标取自这里,
/// 不再是 AppUserModelID 本身 (net.czl.mail)。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct App {
    /// AppUserModelID。测试实例 (`CZLMAIL_INSTANCE`) 用自己的 ID,
    /// 通知、点击唤起与系统里的通知设置都与正式版分开。
    pub id: String,
    /// 通知上显示的应用名。
    pub name: String,
    /// PNG 格式的应用图标, 可为空。
    pub icon: Vec<u8>,
}

/// 点击回调。同一时刻只有一个生效。
type Callback = Arc<dyn Fn(String) + Send + Sync>;

/// 存放点击回调: 回调在通知线程 (WinRT 事件、宿主调用) 里触发, 注册在别处。
#[cfg(any(
    windows,
    target_os = "macos",
    target_os = "ios",
    target_os = "android",
    test
))]
#[derive(Default)]
struct ActivationSlot(std::sync::RwLock<Option<Callback>>);

#[cfg(any(
    windows,
    target_os = "macos",
    target_os = "ios",
    target_os = "android",
    test
))]
impl ActivationSlot {
    fn set(&self, f: Callback) {
        if let Ok(mut slot) = self.0.write() {
            *slot = Some(f);
        }
    }

    /// 空 ActionID 不回调 (汇总类通知没有要定位的东西)。回调在锁外执行。
    fn fire(&self, action_id: &str) {
        if action_id.is_empty() {
            return;
        }
        let callback = self.0.read().ok().and_then(|slot| slot.clone());
        if let Some(f) = callback {
            f(action_id.to_owned());
        }
    }
}

/// 发送通知。发送失败不应视为致命错误 —— 用户可能在系统设置里关掉了通知, 那是他的选择。
pub struct Notifier {
    inner: platform::Platform,
}

impl Notifier {
    /// 构造平台通知器并完成注册。
    pub fn new(app: &App) -> Result<Self, NotifyError> {
        Ok(Self {
            inner: platform::Platform::new(app)?,
        })
    }

    /// 发送一条通知。
    pub fn notify(&self, n: &Notification) -> Result<(), NotifyError> {
        self.inner.notify(n)
    }

    /// Post: takes away a shown notification by its tag (Clock rings; Windows only).
    pub fn withdraw(&self, tag: &str) {
        self.inner.withdraw(tag);
    }

    /// Post: takes away a new-mail notification (by its ActionID) once the email was read, archived or deleted
    /// somewhere else, so it isn't waiting in the notification list when this computer is next used (Windows only).
    pub fn withdraw_mail(&self, action_id: &str) {
        if let Some(tag) = mail_tag(action_id) {
            self.inner.withdraw_mail(&tag);
        }
    }

    /// 注册点击回调, 替换之前的。
    pub fn on_activated(&self, f: impl Fn(String) + Send + Sync + 'static) {
        self.inner.on_activated(Arc::new(f));
    }
}

/// Post: the toast tag of a new-mail notification (ActionID `<account>/<email>`; events, tasks and Clock rings have a
/// `kind:` prefix and get none). A short hash, since Windows limits tags to 64 characters.
pub(crate) fn mail_tag(action_id: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    let (account, email) = action_id.split_once('/')?;
    if account.is_empty() || email.is_empty() || account.contains(':') {
        return None;
    }
    let hash = Sha256::digest(action_id.as_bytes());
    Some(format!("m{}", hash.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>()))
}

/// 删掉 [`Notifier::new`] 写进系统的通知登记 (显示名、图标与点击唤起路径), 给「删除所有数据」用。
/// 只在 Windows 上有事可做; 不存在的项不算错。
pub fn unregister(app_id: &str) -> Result<(), NotifyError> {
    platform::unregister(app_id)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[test]
    fn mail_tags_only_for_mail_and_stay_short() {
        let a = mail_tag("acc1/M1").unwrap();
        assert!(a.len() <= 64 && a.starts_with('m'));
        assert_eq!(mail_tag("acc1/M1"), Some(a.clone()), "same email, same tag");
        assert_ne!(mail_tag("acc1/M2"), Some(a));
        assert!(mail_tag("s2~acc/M1").is_some());
        for other in ["event:acc/E1", "task:acc/T1", "clock:s:Radar:k", "update:", "", "acc/"] {
            assert_eq!(mail_tag(other), None, "{other}");
        }
    }

    #[test]
    fn slot_fires_latest_callback_and_skips_empty() {
        let slot = ActivationSlot::default();
        slot.fire("before any callback");
        let seen = Arc::new(Mutex::new(Vec::new()));
        let first = Arc::clone(&seen);
        slot.set(Arc::new(move |id| {
            first.lock().unwrap().push(format!("1:{id}"))
        }));
        let second = Arc::clone(&seen);
        slot.set(Arc::new(move |id| {
            second.lock().unwrap().push(format!("2:{id}"))
        }));
        slot.fire("");
        slot.fire("a/m1");
        assert_eq!(*seen.lock().unwrap(), ["2:a/m1"]);
    }
}
