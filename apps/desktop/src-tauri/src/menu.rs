//! The macOS menu bar. Custom items send their id to the web app as a `menu` event,
//! which runs the matching action (see `src/lib/menu.ts`).

use tauri::menu::{Menu, MenuItemBuilder, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Runtime};

type R<T> = tauri::Result<T>;

/// A menu item with an id and an optional accelerator.
fn item<RT: Runtime>(app: &AppHandle<RT>, id: &str, text: &str, accel: Option<&str>) -> R<tauri::menu::MenuItem<RT>> {
    let b = MenuItemBuilder::with_id(id, text);
    match accel {
        Some(a) => b.accelerator(a).build(app),
        None => b.build(app),
    }
}

fn app_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "QA Studio")
        .item(&item(app, "about", "About QA Studio", None)?)
        .separator()
        .item(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()
}

fn file_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    let import = SubmenuBuilder::new(app, "Import")
        .item(&item(app, "import_sheet", "Test Cases from CSV / Excel…", None)?)
        .item(&item(app, "import_code", "Playwright .spec.ts or Gherkin .feature…", None)?)
        .build()?;
    let export = SubmenuBuilder::new(app, "Export")
        .item(&item(app, "export_doc", "Test Case Document (Word, PDF, Excel)…", Some("CmdOrCtrl+Shift+E"))?)
        .separator()
        .item(&item(app, "export_xlsx", "Excel (.xlsx)…", None)?)
        .item(&item(app, "export_csv", "CSV…", None)?)
        .separator()
        .item(&item(app, "export_playwright", "Playwright (.spec.ts)…", None)?)
        .item(&item(app, "export_gherkin", "Gherkin / BDD (.feature)…", None)?)
        .item(&item(app, "export_cypress", "Cypress (.cy.js)…", None)?)
        .item(&item(app, "export_selenium_python", "Selenium Python (pytest)…", None)?)
        .item(&item(app, "export_selenium_java", "Selenium Java (JUnit 5)…", None)?)
        .build()?;
    SubmenuBuilder::new(app, "File")
        .item(&item(app, "new_test", "New Test", Some("CmdOrCtrl+N"))?)
        .item(&item(app, "new_folder", "New Folder", None)?)
        .item(&item(app, "new_project", "New Project…", Some("CmdOrCtrl+Shift+N"))?)
        .separator()
        .item(&item(app, "open_project", "Open Project…", Some("CmdOrCtrl+O"))?)
        .item(&item(app, "open_demo", "Open Sample Project", None)?)
        .item(&item(app, "project_settings", "Project Settings…", None)?)
        .separator()
        .item(&import)
        .item(&export)
        .separator()
        .item(&item(app, "save", "Save Test", Some("CmdOrCtrl+S"))?)
        .item(&item(app, "revert", "Revert Test", None)?)
        .separator()
        .close_window()
        .build()
}

fn edit_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item(app, "undo_step", "Undo Step Change", Some("CmdOrCtrl+Alt+Z"))?)
        .item(&item(app, "redo_step", "Redo Step Change", Some("CmdOrCtrl+Alt+Shift+Z"))?)
        .separator()
        .item(&item(app, "find", "Find Tests", Some("CmdOrCtrl+F"))?)
        .build()
}

fn test_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    let copy = SubmenuBuilder::new(app, "Copy Steps As")
        .item(&item(app, "copy_text", "Text (numbered list)", None)?)
        .item(&item(app, "copy_table", "Table (Excel, Sheets, Jira)", None)?)
        .item(&item(app, "copy_markdown", "Markdown table", None)?)
        .item(&item(app, "copy_gherkin", "Gherkin", None)?)
        .build()?;
    SubmenuBuilder::new(app, "Test")
        .item(&item(app, "record", "Record / Stop Recording", Some("CmdOrCtrl+Shift+R"))?)
        .item(&item(app, "add_from_page", "Add Step from Page", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&item(app, "debug_test", "Debug Test", Some("CmdOrCtrl+Shift+D"))?)
        .item(&item(app, "run_manual", "Run Manually", Some("CmdOrCtrl+Shift+M"))?)
        .separator()
        .item(&copy)
        .item(&item(app, "doc_test", "Test Case Document…", None)?)
        .item(&item(app, "testrail_cases", "Send to TestRail", None)?)
        .separator()
        .item(&item(app, "clone_test", "Clone Test", None)?)
        .item(&item(app, "history", "Git History…", None)?)
        .build()
}

fn run_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "Run")
        .item(&item(app, "run_selected", "Run Selected Tests", Some("CmdOrCtrl+Enter"))?)
        .item(&item(app, "run_all", "Run All Tests", Some("CmdOrCtrl+Shift+Enter"))?)
        .item(&item(app, "stop_run", "Stop", Some("CmdOrCtrl+."))?)
        .separator()
        .item(&item(app, "plans", "Plans & Schedules…", None)?)
        .item(&item(app, "responsive", "Responsive Check…", None)?)
        .separator()
        .item(&item(app, "start_app", "Start / Stop Your App", None)?)
        .build()
}

fn view_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    let theme = SubmenuBuilder::new(app, "Theme")
        .item(&item(app, "theme_system", "System", None)?)
        .item(&item(app, "theme_light", "Light", None)?)
        .item(&item(app, "theme_dark", "Dark", None)?)
        .build()?;
    SubmenuBuilder::new(app, "View")
        .item(&item(app, "tab_steps", "Steps", Some("CmdOrCtrl+1"))?)
        .item(&item(app, "tab_code", "Code", Some("CmdOrCtrl+2"))?)
        .item(&item(app, "tab_runs", "Runs", Some("CmdOrCtrl+3"))?)
        .item(&item(app, "tab_dashboard", "Dashboard", Some("CmdOrCtrl+4"))?)
        .item(&item(app, "tab_console", "Console", Some("CmdOrCtrl+5"))?)
        .item(&item(app, "tab_network", "Network", Some("CmdOrCtrl+6"))?)
        .item(&item(app, "tab_errors", "Errors", Some("CmdOrCtrl+7"))?)
        .item(&item(app, "tab_log", "Engine Log", Some("CmdOrCtrl+8"))?)
        .separator()
        .item(&theme)
        .item(&item(app, "reload_tests", "Reload Tests from Disk", None)?)
        .separator()
        .fullscreen()
        .build()
}

fn tools_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "Tools")
        .item(&item(app, "variables", "Variables & Environments…", None)?)
        .item(&item(app, "integrations", "Integrations (Jira, GitHub, TestRail…)…", None)?)
        .item(&item(app, "browsers", "Browsers…", None)?)
        .separator()
        .item(&item(app, "diagnostics", "Diagnostics…", None)?)
        .build()
}

fn window_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()
}

fn help_menu<RT: Runtime>(app: &AppHandle<RT>) -> R<Submenu<RT>> {
    SubmenuBuilder::new(app, "Help")
        .item(&item(app, "help_docs", "QA Studio Documentation", None)?)
        .item(&item(app, "help_shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?)
        .separator()
        .item(&item(app, "help_issue", "Report an Issue…", None)?)
        .item(&item(app, "help_discussions", "Ask a Question…", None)?)
        .item(&item(app, "help_website", "QA Studio Website", None)?)
        .separator()
        .item(&item(app, "help_author", "Developed by Akshay Bhat", None)?)
        .build()
}

/// Build and install the menu bar; custom items are forwarded to the web app.
pub fn install<RT: Runtime>(app: &AppHandle<RT>) -> R<()> {
    let menu = Menu::with_items(
        app,
        &[
            &app_menu(app)?,
            &file_menu(app)?,
            &edit_menu(app)?,
            &test_menu(app)?,
            &run_menu(app)?,
            &view_menu(app)?,
            &tools_menu(app)?,
            &window_menu(app)?,
            &help_menu(app)?,
        ],
    )?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let _ = app.emit("menu", event.id().0.clone());
    });
    Ok(())
}
