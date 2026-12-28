//! Post for Mac: the menu bar. Tauri's standard Mac menus (Post, File, Edit, View, Window, Help) with Post's
//! own items added to File: New Email, New Event and New Contact. They open the same way as the Windows jump
//! list's tasks (`czlmail://new/...`, open_requests.rs), so the page needs nothing new.

use tauri::{
    AppHandle, Manager, Wry,
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem},
};

use crate::{host::Shell, window};

const NEW: [(&str, &str, &str, &str); 3] = [
    ("post-new-compose", "New Email", "CmdOrCtrl+N", "czlmail://new/compose"),
    ("post-new-event", "New Event", "CmdOrCtrl+Shift+E", "czlmail://new/event"),
    ("post-new-contact", "New Contact", "CmdOrCtrl+Shift+K", "czlmail://new/contact"),
];

pub(crate) fn install(app: &AppHandle<Wry>) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let mut items: Vec<MenuItem<Wry>> = Vec::new();
    for (id, title, keys, _) in NEW {
        items.push(MenuItem::with_id(app, id, title, true, Some(keys))?);
    }
    let separator = PredefinedMenuItem::separator(app)?;
    let file = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(sub) if sub.text().is_ok_and(|t| t == "File") => Some(sub),
        _ => None,
    });
    if let Some(file) = file {
        file.prepend(&separator)?;
        for item in items.iter().rev() {
            file.prepend(item)?;
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let Some((_, _, _, link)) = NEW.iter().find(|(id, ..)| event.id() == *id) else {
            return;
        };
        window::show(app);
        let _ = app.state::<Shell>().hooks().handle_args(&[(*link).to_owned()]);
    });
    Ok(())
}
