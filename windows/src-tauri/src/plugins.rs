//! Post for Windows: Mailflare's plugins (Calendar, Contacts, Drive, Clock, Calls…) inside Post's window.
//!
//! Mailflare's pages refuse to be framed (`frame-ancestors 'self'`), so each plugin is a native WebView2 view
//! laid over Post's main area. The page measures that area and tells the shell where it is; switching rail items
//! hides the view, coming back shows it again where it was left. The views share Post's browser profile, so
//! signing in to Mailflare once is enough. They get no access to Post's own commands.

use serde_json::Value;
use tauri::{
    LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder, WebviewUrl, Window,
    webview::{Color, PageLoadEvent},
};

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

/// Where the main area is (the last bounds the page reported), for a view that finishes loading later.
static AREA: std::sync::Mutex<Option<(f64, f64, f64, f64)>> = std::sync::Mutex::new(None);

fn set_area(rect: (f64, f64, f64, f64)) {
    if let Ok(mut a) = AREA.lock() {
        *a = Some(rect);
    }
}

/// Post: after a new plugin page has loaded, a short wait for Mailflare's own start screen to pass, so the first visit
/// goes from Post's "Loading…" straight to the app instead of flashing an empty view and loading screens.
const SETTLE: std::time::Duration = std::time::Duration::from_millis(450);

/// Post's dark background, so a view never flashes another colour before its page paints.
const BACKGROUND: Color = Color(30, 31, 34, 255);

/// Out of sight, in case WebView2 shows it again.
fn park(view: &Webview) {
    let _ = view.hide();
    let _ = view.set_position(LogicalPosition::new(-20000.0, -20000.0));
    let _ = view.set_size(LogicalSize::new(1.0, 1.0));
}

/// The page's size (Post's "Display size": its zoom). The page reports plugin bounds in its own (zoomed) pixels.
static UI_ZOOM: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0x3FF0_0000_0000_0000); // 1.0

pub(crate) fn ui_zoom() -> f64 {
    f64::from_bits(UI_ZOOM.load(std::sync::atomic::Ordering::Relaxed))
}

/// The page changed its zoom: plugin views take the same zoom.
pub(crate) fn set_ui_zoom(window: &tauri::Window, zoom: f64) {
    UI_ZOOM.store(zoom.to_bits(), std::sync::atomic::Ordering::Relaxed);
    for view in plugin_views(window) {
        let _ = view.set_zoom(zoom);
    }
}

fn bounds(args: &[Value], from: usize) -> Option<(f64, f64, f64, f64)> {
    let n = |i: usize| args.get(from + i).and_then(Value::as_f64);
    let z = ui_zoom();
    Some((n(0)? * z, n(1)? * z, (n(2)? * z).max(1.0), (n(3)? * z).max(1.0)))
}

fn plugin_views(window: &tauri::Window) -> Vec<Webview> {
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
pub(crate) fn show(window: &tauri::Window, args: &[Value]) -> Result<(), String> {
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
    set_area(rect);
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
    // First visit: the view loads out of sight (Post's "Loading…" shows meanwhile) and comes on screen once its page
    // has loaded, if it is still the one asked for.
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .background_color(BACKGROUND)
        .on_page_load(|view, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            let _ = view.set_zoom(ui_zoom());
            std::thread::spawn(move || {
                std::thread::sleep(SETTLE);
                let label = view.label().to_owned();
                if active().as_deref() != Some(label.as_str()) {
                    return;
                }
                let rect = AREA.lock().ok().and_then(|a| *a);
                if let Some(rect) = rect {
                    let _ = place(&view, rect);
                    let _ = view.show();
                    let _ = view.set_focus();
                }
            });
        });
    let view = window
        .add_child(builder, LogicalPosition::new(-20000.0, -20000.0), LogicalSize::new(rect.2, rect.3))
        .map_err(fail)?;
    let _ = view.hide();
    Ok(())
}

/// `PluginBounds(x, y, w, h)`: the main area moved or changed size.
pub(crate) fn set_bounds(window: &tauri::Window, args: &[Value]) -> Result<(), String> {
    let rect = bounds(args, 0).ok_or("2993 invalid plugin bounds")?;
    set_area(rect);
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
pub(crate) fn hide(window: &tauri::Window) {
    set_active(None);
    for view in plugin_views(window) {
        park(&view);
    }
}

/// `PluginNavigate(id, url)`: back to the plugin's start page (the Home button).
pub(crate) fn navigate(window: &tauri::Window, args: &[Value]) -> Result<(), String> {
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
pub(crate) fn reload(window: &tauri::Window, args: &[Value]) {
    let id = args.first().and_then(Value::as_str).unwrap_or_default();
    if let Some(view) = window.app_handle().get_webview(&format!("{PREFIX}{id}")) {
        let _ = view.eval("location.reload()");
    }
}
