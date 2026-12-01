// The menu bar item: its title and right-click menu, and the panel that opens under it.

use std::sync::atomic::{AtomicU64, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

fn tray_menu(app: &AppHandle, lines: &[String]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for (i, line) in lines.iter().take(12).enumerate() {
        let text: String = line.chars().take(80).collect();
        menu.append(&MenuItem::with_id(
            app,
            format!("info-{i}"),
            text,
            false,
            None::<&str>,
        )?)?;
    }
    if !lines.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open Pitwall",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Pitwall",
        true,
        Some("CmdOrCtrl+Q"),
    )?)?;
    Ok(menu)
}

#[tauri::command]
pub fn update_tray(app: AppHandle, title: String, lines: Vec<String>) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("main") else {
        return Ok(());
    };
    let title: String = title.chars().take(24).collect();
    tray.set_title(Some(title)).map_err(|e| e.to_string())?;
    let menu = tray_menu(&app, &lines).map_err(|e| e.to_string())?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())
}

/// When the panel last hid itself, so the click that took its focus doesn't reopen it.
static PANEL_HIDDEN_AT: AtomicU64 = AtomicU64::new(0);

/// Show the panel centred under the menu bar item, or hide it if it is open.
fn toggle_panel(app: &AppHandle, rect: tauri::Rect) {
    let Some(panel) = app.get_webview_window("panel") else {
        return;
    };
    if panel.is_visible().unwrap_or(false) {
        let _ = panel.hide();
        return;
    }
    if crate::now_ms().saturating_sub(PANEL_HIDDEN_AT.load(Ordering::Relaxed)) < 300 {
        return;
    }
    let scale = panel.scale_factor().unwrap_or(1.0);
    let at = rect.position.to_physical::<f64>(scale);
    let item = rect.size.to_physical::<f64>(scale);
    let width = panel.outer_size().map_or(420.0 * scale, |s| s.width as f64);
    let x = (at.x + item.width / 2.0 - width / 2.0).max(8.0 * scale);
    let _ = panel.set_position(PhysicalPosition::new(x, at.y + item.height + 6.0 * scale));
    let _ = panel.show();
    let _ = panel.set_focus();
}

#[tauri::command]
pub fn open_main(app: AppHandle) {
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.hide();
    }
    show_window(&app);
}

pub fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The panel lost focus: note when, so the click that took it doesn't reopen it.
pub fn panel_hidden() {
    PANEL_HIDDEN_AT.store(crate::now_ms(), Ordering::Relaxed);
}

/// Put the item in the menu bar and make the (hidden) panel window.
pub fn build(app: &App) -> tauri::Result<()> {
    let menu = tray_menu(app.handle(), &[])?;
    TrayIconBuilder::with_id("main")
        .icon_templated(tauri::image::Image::from_bytes(include_bytes!(
            "../icons/tray.png"
        ))?)
        .tooltip("Pitwall")
        .menu(&menu)
        .show_menu_on_left_click(false) // left click opens the panel, right click the menu
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_panel(tray.app_handle(), rect);
            }
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    WebviewWindowBuilder::new(app, "panel", WebviewUrl::App("panel.html".into()))
        .title("Pitwall")
        .inner_size(420.0, 560.0)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .build()?;
    Ok(())
}
