//! Post for Windows: Mailflare's plugins (Calendar, Contacts, Drive, Clock, Calls…) inside Post's window.
//!
//! Mailflare's pages refuse to be framed (`frame-ancestors 'self'`), so each plugin is a native WebView2 view
//! laid over Post's main area. The page measures that area and tells the shell where it is; switching rail items
//! hides the view, coming back shows it again where it was left. The views share Post's browser profile, so
//! signing in to Mailflare once is enough. They get no access to Post's own commands.

use serde_json::Value;
use tauri::{LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder, WebviewUrl, WebviewWindow};

const PREFIX: &str = "plugin-";

/// The plugin on screen, if any. WebView2 turns child views visible again when the window is restored or
/// resized, so hiding alone isn't enough: views not on screen are also parked outside the window, and only
/// this one is ever placed in the main area.
static ACTIVE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

fn set_active(label: Option<String>) {
    if let Ok(mut a) = ACTIVE.lock() {
        *a = label;
    }
}

fn active() -> Option<String> {
    ACTIVE.lock().ok().and_then(|a| a.clone())
}

/// Out of sight, in case WebView2 shows it again.
fn park(view: &Webview) {
    let _ = view.hide();
    let _ = view.set_position(LogicalPosition::new(-20000.0, -20000.0));
    let _ = view.set_size(LogicalSize::new(1.0, 1.0));
}

fn bounds(args: &[Value], from: usize) -> Option<(f64, f64, f64, f64)> {
    let n = |i: usize| args.get(from + i).and_then(Value::as_f64);
    Some((n(0)?, n(1)?, n(2)?.max(1.0), n(3)?.max(1.0)))
}

fn plugin_views(window: &WebviewWindow) -> Vec<Webview> {
    window
        .app_handle()
        .webviews()
        .into_iter()
        .filter(|(label, _)| label.starts_with(PREFIX))
        .map(|(_, w)| w)
        .collect()
}

fn place(view: &Webview, (x, y, w, h): (f64, f64, f64, f64)) -> tauri::Result<()> {
    view.set_position(LogicalPosition::new(x, y))?;
    view.set_size(LogicalSize::new(w, h))
}

/// `PluginShow(id, url, x, y, w, h)`: shows plugin `id` there (made on first use), hiding the others.
pub(crate) fn show(window: &WebviewWindow, args: &[Value]) -> Result<(), String> {
    let id = args.first().and_then(Value::as_str).ok_or("2993 invalid plugin")?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("2993 invalid plugin".into());
    }
    let url = args.get(1).and_then(Value::as_str).ok_or("2993 invalid plugin")?;
    let url: Url = url.parse().map_err(|_| "2993 invalid plugin address".to_owned())?;
    if url.scheme() != "https" {
        return Err("2995 plugins must be https".into());
    }
    let rect = bounds(args, 2).ok_or("2993 invalid plugin bounds")?;
    let label = format!("{PREFIX}{id}");
    set_active(Some(label.clone()));
    for view in plugin_views(window) {
        if view.label() != label {
            park(&view);
        }
    }
    let fail = |err: tauri::Error| {
        tracing::warn!(%err, "plugin view");
        "2996 window action failed".to_owned()
    };
    if let Some(view) = window.app_handle().get_webview(&label) {
        place(&view, rect).map_err(fail)?;
        view.show().map_err(fail)?;
        return Ok(());
    }
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url));
    let view = window
        .as_ref()
        .window()
        .add_child(builder, LogicalPosition::new(rect.0, rect.1), LogicalSize::new(rect.2, rect.3))
        .map_err(fail)?;
    let _ = view.set_focus();
    Ok(())
}

/// `PluginBounds(x, y, w, h)`: the main area moved or changed size.
pub(crate) fn set_bounds(window: &WebviewWindow, args: &[Value]) -> Result<(), String> {
    let rect = bounds(args, 0).ok_or("2993 invalid plugin bounds")?;
    let on = active();
    for view in plugin_views(window) {
        if on.as_deref() == Some(view.label()) {
            let _ = place(&view, rect);
        } else {
            park(&view);
        }
    }
    Ok(())
}

/// `PluginHide()`: another rail item (or a dialog) needs the main area.
pub(crate) fn hide(window: &WebviewWindow) {
    set_active(None);
    for view in plugin_views(window) {
        park(&view);
    }
}

/// `PluginNavigate(id, url)`: back to the plugin's start page (the Home button).
pub(crate) fn navigate(window: &WebviewWindow, args: &[Value]) -> Result<(), String> {
    let id = args.first().and_then(Value::as_str).unwrap_or_default();
    let url: Url = args
        .get(1)
        .and_then(Value::as_str)
        .and_then(|u| u.parse().ok())
        .filter(|u: &Url| u.scheme() == "https")
        .ok_or("2993 invalid plugin address")?;
    if let Some(view) = window.app_handle().get_webview(&format!("{PREFIX}{id}")) {
        view.navigate(url).map_err(|_| "2996 window action failed".to_owned())?;
    }
    Ok(())
}

/// `PluginReload(id)`.
pub(crate) fn reload(window: &WebviewWindow, args: &[Value]) {
    let id = args.first().and_then(Value::as_str).unwrap_or_default();
    if let Some(view) = window.app_handle().get_webview(&format!("{PREFIX}{id}")) {
        let _ = view.eval("location.reload()");
    }
}
