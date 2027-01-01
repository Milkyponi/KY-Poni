use super::*;
use std::{fs, path::Path};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
#[cfg(target_os = "linux")]
fn exec_argument(path: &str) -> std::io::Result<String> {
    if path.contains(['\r', '\n']) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let mut arg = String::new();
    for ch in path.chars() {
        if matches!(ch, '"' | '$' | '\\' | '`') {
            arg.push('\\');
        }
        arg.push(ch);
    }
    Ok(format!(
        "\"{}\"",
        arg.replace('\\', "\\\\").replace('%', "%%")
    ))
}
#[cfg(target_os = "linux")]
fn login(enabled: bool) -> std::io::Result<()> {
    let dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(".config")))
        .ok_or(std::io::ErrorKind::NotFound)?
        .join("autostart");
    let file = dir.join("ky-poni.desktop");
    if !enabled {
        if file.exists() {
            fs::remove_file(file)?
        }
        return Ok(());
    }
    let path = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .unwrap_or(std::env::current_exe()?);
    let exec = exec_argument(path.to_str().ok_or(std::io::ErrorKind::InvalidInput)?)?;
    fs::create_dir_all(&dir)?;
    fs::write(
        file,
        format!("[Desktop Entry]\nType=Application\nName=KY-Poni\nExec={exec}\nTerminal=false\n"),
    )
}
#[cfg(windows)]
fn login(enabled: bool) -> std::io::Result<()> {
    use winreg::{enums::*, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        KEY_WRITE | KEY_READ,
    )?;
    if !enabled {
        return key.delete_value("KY-Poni").or_else(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                Ok(())
            } else {
                Err(e)
            }
        });
    }
    let path = std::env::var_os("PORTABLE_EXECUTABLE_FILE")
        .map(std::path::PathBuf::from)
        .unwrap_or(std::env::current_exe()?);
    let exec = format!("\"{}\"", path.display());
    key.set_value("KY-Poni", &exec)?;
    if key.get_value::<String, _>("KY-Poni")? != exec {
        return Err(std::io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}
#[cfg(not(any(target_os = "linux", windows)))]
fn login(_: bool) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}
fn restore(win: &tauri::WebviewWindow, path: &Path) -> Option<()> {
    let v: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let get = |k: &str| i32::try_from(v[k].as_i64()?).ok().map(i64::from);
    let (x, y, w, h) = (get("x")?, get("y")?, get("width")?, get("height")?);
    if w < 1040 || h < 720 {
        return None;
    }
    for monitor in win.available_monitors().ok()? {
        let area = monitor.work_area();
        let (left, top) = (area.position.x as i64, area.position.y as i64);
        let (width, height) = (area.size.width as i64, area.size.height as i64);
        if y >= top && y + 40 <= top + height && x + w > left && x < left + width {
            let (w, h) = (w.min(width), h.min(height));
            win.set_size(tauri::PhysicalSize::new(w as u32, h as u32))
                .ok()?;
            win.set_position(tauri::PhysicalPosition::new(
                x.clamp(left, left + width - w) as i32,
                y.min(top + height - h) as i32,
            ))
            .ok()?;
            break;
        }
    }
    Some(())
}
impl Controller {
    fn visibility(&self) {
        if let Some(win) = self.window() {
            let mut visible = win.is_visible().unwrap_or(false);
            if win.is_minimized().unwrap_or(false) {
                if self.has_tray() && self.settings()["minimizeToTray"] == true {
                    let _ = win.hide();
                }
                visible = false;
            }
            let _ = self.0.app.emit("ky:visibility", visible);
        }
    }
    pub fn on_load(&self) {
        let was = {
            let mut c = self.0.core.lock();
            c.editing = false;
            std::mem::take(&mut c.recording)
        };
        if was {
            self.bind();
        }
        self.visibility();
        self.refresh();
    }
    fn has_tray(&self) -> bool {
        self.0.core.lock().desktop["tray"] == true
    }
    fn show(&self) {
        if let Some(w) = self.window() {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            self.visibility();
        }
    }
    pub(super) fn toggle(&self) {
        if let Some(w) = self.window() {
            if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
                self.show()
            } else if self.has_tray() {
                let _ = w.hide();
            } else {
                let _ = w.minimize();
            }
            self.visibility();
        }
    }
    fn exit(&self) {
        let state = self.snapshot();
        if state["settings"]["confirmExit"] == true
            && (state["obs"]["streaming"] == true
                || matches!(
                    state["youtube"].as_str(),
                    Some("connected" | "reconnecting")
                ))
        {
            self.show();
            let result=rfd::MessageDialog::new().set_title("KY-Poni").set_level(rfd::MessageLevel::Warning).set_description("Siaran aktif. Keluar dari KY-Poni? Overlay dan koneksi chat akan berhenti. Siaran OBS tetap berjalan.").set_buttons(rfd::MessageButtons::YesNo).show();
            if result != rfd::MessageDialogResult::Yes {
                return;
            }
        }
        if state["settings"]["rememberBounds"] == true {
            if let Some(w) = self.window() {
                if let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) {
                    let file = self.0.core.lock().store.dir.join("studio-bounds.json");
                    let _ = fs::create_dir_all(file.parent().unwrap());
                    let _ = fs::write(
                        file,
                        json!({"x":pos.x,"y":pos.y,"width":size.width,"height":size.height})
                            .to_string(),
                    );
                }
            }
        }
        {
            let mut c = self.0.core.lock();
            c.closed = true;
            c.disconnect();
        }
        if self.0.shortcuts {
            let _ = self.0.app.global_shortcut().unregister_all();
        }
        self.0.app.exit(0);
    }
    pub(super) fn bind(&self) {
        // Dispatch the whole operation before the plugin acquires its own lock.
        // The window close handler also unregisters shortcuts on this thread.
        let ctl = self.clone();
        let _ = self.0.app.run_on_main_thread(move || {
            ctl.bind_on_main();
            ctl.refresh();
        });
    }
    fn bind_on_main(&self) {
        if self.0.core.lock().closed {
            return;
        }
        let s = self.settings();
        let mut registered = Vec::new();
        let mut failed = Vec::new();
        if self.0.shortcuts {
            let _ = self.0.app.global_shortcut().unregister_all();
        }
        if s["hotkeysEnabled"] == true && !self.0.core.lock().recording {
            for key in settings::KEYS {
                let shortcut = s["hotkeys"][key].as_str().unwrap_or("");
                if shortcut.is_empty() {
                    continue;
                }
                let ctl = self.clone();
                if self.0.shortcuts
                    && self
                        .0
                        .app
                        .global_shortcut()
                        .on_shortcut(shortcut, move |_, _, e| {
                            if e.state == ShortcutState::Pressed {
                                let c = ctl.clone();
                                tauri::async_runtime::spawn(async move {
                                    c.action(key);
                                });
                            }
                        })
                        .is_ok()
                {
                    registered.push(key)
                } else {
                    failed.push(key)
                }
            }
        }
        let mut c = self.0.core.lock();
        c.desktop["registered"] = json!(registered);
        c.desktop["failed"] = json!(failed);
    }
    pub(super) fn apply(&self, prev: &Value) {
        let s = self.settings();
        if s["alwaysOnTop"] != prev["alwaysOnTop"] {
            if let Some(win) = self.window() {
                let _ = win.set_always_on_top(s["alwaysOnTop"] == true);
            }
        }
        if (s["login"] == true) != (prev["login"] == true)
            || self.0.core.lock().desktop["loginError"] != ""
        {
            let err = if login(s["login"] == true).is_err() {
                "Gagal mengubah pengaturan buka saat login."
            } else {
                ""
            };
            self.0.core.lock().desktop["loginError"] = json!(err);
        }
        if s["hotkeys"] != prev["hotkeys"] || s["hotkeysEnabled"] != prev["hotkeysEnabled"] {
            self.bind()
        }
    }
    pub(super) fn install(&self) -> Result<(), String> {
        let w = self.window().ok_or("Jendela Studio belum dibuat.")?;
        let c = self.clone();
        let menu_c = self.clone();
        let click_c = self.clone();
        let app = &self.0.app;
        let tray = (|| -> tauri::Result<()> {
            let image = tauri::image::Image::from_bytes(include_bytes!(
                "../../../src/public/assets/icon.png"
            ))?;
            let menu = Menu::new(app)?;
            TrayIconBuilder::with_id("kyponi")
                .icon(image)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |_, e| match e.id.as_ref() {
                    "show" => menu_c.show(),
                    "quit" => menu_c.exit(),
                    name => menu_c.action(name),
                })
                .on_tray_icon_event(move |_, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        click_c.show();
                    }
                })
                .build(app)?;
            Ok(())
        })();
        self.0.core.lock().desktop["tray"] = json!(tray.is_ok());
        w.on_window_event(move |event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if c.has_tray() && c.settings()["closeToTray"] == true {
                    if let Some(w) = c.window() {
                        let _ = w.hide();
                    }
                    c.visibility();
                } else {
                    c.exit();
                }
            }
            WindowEvent::Focused(_) | WindowEvent::Resized(_) => c.visibility(),
            _ => {}
        });
        let s = self.settings();
        if s["rememberBounds"] == true {
            let path = self.0.core.lock().store.dir.join("studio-bounds.json");
            restore(&w, &path);
        }
        self.apply(&Value::Null);
        if s["startMinimized"] == true {
            if self.has_tray() && s["minimizeToTray"] == true {
                let _ = w.hide();
            } else {
                let _ = w.show();
                let _ = w.minimize();
            }
        } else {
            let _ = w.show();
        }
        Ok(())
    }
    pub(super) fn update_tray(&self, v: Value) {
        if v["desktop"]["tray"] != true {
            return;
        }
        let status = format!(
            "OBS {} · YouTube {}",
            if v["obs"]["streaming"] == true {
                "LIVE"
            } else if v["obs"]["connected"] == true {
                "terhubung"
            } else {
                "offline"
            },
            v["youtube"].as_str().unwrap_or("idle")
        );
        let key = json!([
            status,
            v["active"],
            v["profiles"],
            v["hidden"],
            v["paused"],
            v["muted"],
            v["locked"]
        ]);
        {
            let mut prev = self.0.tray_key.lock();
            if *prev == key {
                return;
            }
            *prev = key;
        }
        let app = self.0.app.clone();
        let _ = self.0.app.run_on_main_thread(move || {
            let _ = (|| -> tauri::Result<()> {
                let Some(tray) = app.tray_by_id("kyponi") else {
                    return Ok(());
                };
                let menu = Menu::new(&app)?;
                let item = |id: &str, label: &str, enabled| {
                    MenuItem::with_id(&app, id, label, enabled, None::<&str>)
                };
                menu.append(&item("show", "Buka Studio", true)?)?;
                menu.append(&item("status", &status, false)?)?;
                let active = v["active"].as_str().unwrap_or("—");
                let profiles = Submenu::new(
                    &app,
                    format!("Profil · {}", active.replace('&', "&&")),
                    v["locked"] != true,
                )?;
                for (i, p) in v["profiles"].as_array().into_iter().flatten().enumerate() {
                    let name = p.as_str().unwrap_or("");
                    let label = format!(
                        "{}{}",
                        if name == active { "✓ " } else { "" },
                        name.replace('&', "&&")
                    );
                    profiles.append(&item(&format!("profile{}", i + 1), &label, true)?)?;
                }
                menu.append(&profiles)?;
                menu.append(&PredefinedMenuItem::separator(&app)?)?;
                for (id, label) in [
                    (
                        "hide",
                        if v["hidden"] == true {
                            "Tampilkan overlay"
                        } else {
                            "Sembunyikan overlay"
                        },
                    ),
                    (
                        "pause",
                        if v["paused"] == true {
                            "Lanjutkan chat"
                        } else {
                            "Jeda chat"
                        },
                    ),
                    (
                        "mute",
                        if v["muted"] == true {
                            "Aktifkan suara"
                        } else {
                            "Bisukan suara"
                        },
                    ),
                    ("clear", "Bersihkan chat"),
                ] {
                    menu.append(&item(id, label, true)?)?;
                }
                menu.append(&PredefinedMenuItem::separator(&app)?)?;
                menu.append(&item("quit", "Keluar dari KY-Poni", true)?)?;
                tray.set_menu(Some(menu))?;
                let _ = tray.set_tooltip(Some(format!("KY-Poni · {active} · {status}")));
                Ok(())
            })();
        });
    }
}
#[cfg(all(test, target_os = "linux"))]
#[test]
fn linux_login_quoting() {
    assert_eq!(
        exec_argument("/a path/test%file").unwrap(),
        "\"/a path/test%%file\""
    );
    assert!(exec_argument("x\ny").is_err());
}
