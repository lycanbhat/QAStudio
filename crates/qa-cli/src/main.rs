//! QA Studio CLI: headless CI execution and report generation.
//! Usage:
//!   qastudio run <plan|test-id|all> [--project <dir>] [--env <name>] [--browser <name>]
//!                [--workers <n>] [--retries <n>] [--junit <path>] [--html <path>] [--pdf <path>]
//!   qastudio report <run-id> [--project <dir>] [--junit <path>] [--html <path>] [--pdf <path>]

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use qa_core::notify::send_run_notifications;
use qa_core::project::Project;
use qa_core::reports::{to_html_report, to_junit_xml, to_pdf_report};
use qa_core::runner::{HeadlessProvider, RunEvent, RunRequest, RunTest, start_run};
use qa_core::secrets::{KeychainStore, SecretStore, secret_key};
use qa_core::sidecar::{CoreEvent, Sidecar, SidecarConfig, SidecarStatus};
use qa_core::store::{Status, Store};
use qa_core::vars::Vars;
use qa_protocol::BrowserName;
use tokio::sync::mpsc;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Command {
    Help,
    Version,
    Run {
        target: String,
        project: PathBuf,
        env: Option<String>,
        browser: Option<String>,
        workers: Option<usize>,
        retries: Option<u32>,
        junit: Option<PathBuf>,
        html: Option<PathBuf>,
        pdf: Option<PathBuf>,
    },
    Report {
        run_id: String,
        project: PathBuf,
        junit: Option<PathBuf>,
        html: Option<PathBuf>,
        pdf: Option<PathBuf>,
    },
}

fn usage() -> &'static str {
    "Usage:
  qastudio run <plan-or-test-id|all> [options]
  qastudio report <run-id> [options]

Options:
  --project <dir>    Project root (default: current directory)
  --env <name>       Environment name from qastudio.yaml
  --browser <name>   chromium | chrome | msedge | firefox | webkit
  --workers <n>      Parallel workers (1..8)
  --retries <n>      Retry failed tests (0..5)
  --junit <file>     Write JUnit XML report
  --html <file>      Write standalone HTML report
  --pdf <file>       Write PDF summary report
  -h, --help         Show help
  -V, --version      Show version"
}

fn next_arg(args: &[String], i: &mut usize, flag: &str) -> Result<String, String> {
    *i += 1;
    args.get(*i).cloned().ok_or_else(|| format!("Missing value for {flag}"))
}

fn parse_args(args: &[String]) -> Result<Command, String> {
    let Some(cmd) = args.first().map(String::as_str) else {
        return Ok(Command::Help);
    };
    match cmd {
        "-h" | "--help" | "help" => Ok(Command::Help),
        "-V" | "--version" | "version" => Ok(Command::Version),
        "run" => {
            let mut target: Option<String> = None;
            let mut project = PathBuf::from(".");
            let mut env = None;
            let mut browser = None;
            let mut workers = None;
            let mut retries = None;
            let mut junit = None;
            let mut html = None;
            let mut pdf = None;
            let mut i = 1;
            while i < args.len() {
                let a = &args[i];
                match a.as_str() {
                    "-h" | "--help" => return Ok(Command::Help),
                    "--project" => project = PathBuf::from(next_arg(args, &mut i, a)?),
                    "--env" => env = Some(next_arg(args, &mut i, a)?),
                    "--browser" => browser = Some(next_arg(args, &mut i, a)?),
                    "--workers" => {
                        let v = next_arg(args, &mut i, a)?;
                        workers = Some(v.parse().map_err(|_| format!("Invalid --workers: {v}"))?);
                    }
                    "--retries" => {
                        let v = next_arg(args, &mut i, a)?;
                        retries = Some(v.parse().map_err(|_| format!("Invalid --retries: {v}"))?);
                    }
                    "--junit" => junit = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    "--html" => html = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    "--pdf" => pdf = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    s if s.starts_with('-') => return Err(format!("Unknown flag: {s}")),
                    positional if target.is_none() => target = Some(positional.to_string()),
                    extra => return Err(format!("Unexpected argument: {extra}")),
                }
                i += 1;
            }
            Ok(Command::Run {
                target: target.unwrap_or_else(|| "all".into()),
                project,
                env,
                browser,
                workers,
                retries,
                junit,
                html,
                pdf,
            })
        }
        "report" => {
            let Some(run_id) = args.get(1).cloned() else {
                return Err("Missing <run-id>".into());
            };
            let mut project = PathBuf::from(".");
            let mut junit = None;
            let mut html = None;
            let mut pdf = None;
            let mut i = 2;
            while i < args.len() {
                let a = &args[i];
                match a.as_str() {
                    "--project" => project = PathBuf::from(next_arg(args, &mut i, a)?),
                    "--junit" => junit = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    "--html" => html = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    "--pdf" => pdf = Some(PathBuf::from(next_arg(args, &mut i, a)?)),
                    s => return Err(format!("Unknown option: {s}")),
                }
                i += 1;
            }
            Ok(Command::Report { run_id, project, junit, html, pdf })
        }
        other => Err(format!("Unknown command: {other}")),
    }
}

fn parse_browser(name: &str) -> Result<BrowserName, String> {
    match name.to_ascii_lowercase().as_str() {
        "chromium" => Ok(BrowserName::Chromium),
        "chrome" => Ok(BrowserName::Chrome),
        "msedge" | "edge" => Ok(BrowserName::Msedge),
        "firefox" => Ok(BrowserName::Firefox),
        "webkit" | "safari" => Ok(BrowserName::Webkit),
        other => Err(format!("Unsupported browser: {other}")),
    }
}

fn find_sidecar_entry(project_root: &Path) -> Result<String, String> {
    if let Ok(p) = std::env::var("QASTUDIO_SIDECAR_ENTRY") {
        return Ok(p);
    }
    let mut dirs = vec![std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))];
    dirs.push(project_root.to_path_buf());
    for base in dirs {
        for anc in base.ancestors() {
            let candidate = anc.join("sidecar/src/index.ts");
            if candidate.is_file() {
                return Ok(candidate.to_string_lossy().to_string());
            }
        }
    }
    Err("Could not locate sidecar/src/index.ts; set QASTUDIO_SIDECAR_ENTRY".into())
}

fn build_vars(project: &Project, env_name: Option<&str>) -> Result<(Vars, Option<String>), String> {
    let mut vars = Vars::new();
    vars.extend(project.manifest.variables.iter().map(|(k, v)| (k.clone(), v.clone())));
    let mut base_url = None;
    if let Some(name) = env_name.filter(|s| !s.is_empty()) {
        let env = project
            .manifest
            .environments
            .iter()
            .find(|e| e.name == name)
            .ok_or_else(|| format!("Unknown environment \"{name}\""))?;
        vars.extend(env.variables.iter().map(|(k, v)| (k.clone(), v.clone())));
        for secret in &env.secrets {
            let env_override = std::env::var(format!("QASTUDIO_SECRET_{}", secret.to_ascii_uppercase())).ok();
            if let Some(val) = env_override {
                vars.set_secret(secret.clone(), val);
                continue;
            }
            if let Ok(Some(val)) = KeychainStore.get(&secret_key(&project.root, name, secret)) {
                vars.set_secret(secret.clone(), val);
            }
        }
        base_url = env.base_url.clone();
    }
    Ok((vars, base_url))
}

fn write_reports(
    detail: &qa_core::store::RunDetail,
    junit: Option<&Path>,
    html: Option<&Path>,
    pdf: Option<&Path>,
) -> Result<(), String> {
    if let Some(p) = junit {
        if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(p, to_junit_xml(detail)).map_err(|e| e.to_string())?;
        println!("JUnit XML report: {}", p.display());
    }
    if let Some(p) = html {
        if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(p, to_html_report(detail)).map_err(|e| e.to_string())?;
        println!("HTML report: {}", p.display());
    }
    if let Some(p) = pdf {
        if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(p, to_pdf_report(detail)).map_err(|e| e.to_string())?;
        println!("PDF report: {}", p.display());
    }
    Ok(())
}

async fn run_cmd(cmd: Command) -> Result<ExitCode, String> {
    match cmd {
        Command::Help => {
            println!("{}", usage());
            Ok(ExitCode::SUCCESS)
        }
        Command::Version => {
            println!("qastudio {}", env!("CARGO_PKG_VERSION"));
            Ok(ExitCode::SUCCESS)
        }
        Command::Report { run_id, project, junit, html, pdf } => {
            let proj = Project::open(project).map_err(|e| e.to_string())?;
            let store = Store::open(&proj.db_path()).await.map_err(|e| e.to_string())?;
            let detail = store.run_detail(&run_id).await.map_err(|e| e.to_string())?;
            write_reports(&detail, junit.as_deref(), html.as_deref(), pdf.as_deref())?;
            Ok(ExitCode::SUCCESS)
        }
        Command::Run { target, project, env, browser, workers, retries, junit, html, pdf } => {
            let proj = Project::open(project).map_err(|e| e.to_string())?;
            let store = Store::open(&proj.db_path()).await.map_err(|e| e.to_string())?;

            let matched_plan = proj
                .manifest
                .plans
                .iter()
                .find(|p| p.id.eq_ignore_ascii_case(&target) || p.name.eq_ignore_ascii_case(&target))
                .cloned();

            let (run_name, test_ids, eff_env, eff_browser, eff_workers, eff_retries, eff_notify) =
                if let Some(plan) = matched_plan {
                    let ids = proj.plan_test_ids(&plan);
                    (
                        plan.name.clone(),
                        ids,
                        env.or(plan.env),
                        browser.or_else(|| plan.browser.map(|b| qa_core::model::wire_name(&b))),
                        workers.or_else(|| plan.workers.and_then(|w| usize::try_from(w.get()).ok())),
                        retries.or_else(|| plan.retries.and_then(|r| u32::try_from(r).ok())),
                        plan.notify.or_else(|| proj.manifest.notifications.clone()),
                    )
                } else if target.eq_ignore_ascii_case("all") {
                    let ids: Vec<String> = proj
                        .tests
                        .iter()
                        .filter(|t| !t.archived && t.error.is_none())
                        .map(|t| t.id.clone())
                        .collect();
                    (
                        "All tests".into(),
                        ids,
                        env,
                        browser,
                        workers,
                        retries,
                        proj.manifest.notifications.clone(),
                    )
                } else {
                    (
                        target.clone(),
                        vec![target],
                        env,
                        browser,
                        workers,
                        retries,
                        proj.manifest.notifications.clone(),
                    )
                };

            let prepared = RunTest::prepare(&proj, &test_ids).map_err(|e| e.to_string())?;
            if prepared.is_empty() {
                return Err("No runnable tests matched the plan or test id".into());
            }

            let node =
                std::env::var_os("QASTUDIO_NODE").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("node"));
            let entry = find_sidecar_entry(&proj.root)?;
            let mut cfg = SidecarConfig::new(node, entry);
            cfg.client_name = "qa-studio-cli".into();
            cfg.client_version = env!("CARGO_PKG_VERSION").into();

            let (core_tx, mut core_rx) = mpsc::unbounded_channel();
            let sidecar = Sidecar::start(cfg, core_tx, &tokio::runtime::Handle::current());
            while let Some(ev) = core_rx.recv().await {
                if matches!(ev, CoreEvent::Status(ref s) if s.status == SidecarStatus::Ready) {
                    break;
                }
                if matches!(ev, CoreEvent::Status(ref s) if s.status == SidecarStatus::Failed) {
                    return Err(ev_msg(ev));
                }
            }

            let (vars, env_base) = build_vars(&proj, eff_env.as_deref())?;
            let mut req = RunRequest::for_project(&proj, run_name, prepared);
            req.trigger = "cli".into();
            req.vars = vars;
            if env_base.is_some() {
                req.base_url = env_base;
            }
            if let Some(b) = eff_browser.as_deref() {
                req.browser = parse_browser(b)?;
            }
            if let Some(w) = eff_workers {
                req.workers = w.clamp(1, 8);
            }
            if let Some(r) = eff_retries {
                req.retries = r.min(5);
            }

            let provider = Arc::new(HeadlessProvider::new(sidecar.clone()));
            let (ev_tx, mut ev_rx) = mpsc::unbounded_channel();
            let handle = start_run(sidecar.clone(), store.clone(), provider, req, ev_tx)
                .await
                .map_err(|e| e.to_string())?;
            let run_id = handle.run_id.clone();

            let printer = tokio::spawn(async move {
                while let Some(ev) = ev_rx.recv().await {
                    if let RunEvent::TestFinished { test_result_id, status, duration_ms, .. } = ev {
                        println!("  [{status:?}] {test_result_id} ({duration_ms:.0}ms)");
                    }
                }
            });

            let status = handle.wait().await;
            let _ = printer.await;
            let detail = store.run_detail(&run_id).await.map_err(|e| e.to_string())?;
            println!(
                "\nRun {} complete: {:?} — {}/{} passed, {} failed, {} skipped",
                detail.run.id,
                status,
                detail.run.passed,
                detail.run.total,
                detail.run.failed,
                detail.run.skipped
            );
            write_reports(&detail, junit.as_deref(), html.as_deref(), pdf.as_deref())?;
            if let Some(notify_cfg) = eff_notify {
                for warn in send_run_notifications(&notify_cfg, &detail.run).await {
                    eprintln!("Warning: {warn}");
                }
            }
            sidecar.shutdown().await;
            store.close().await;

            Ok(if status == Status::Passed { ExitCode::SUCCESS } else { ExitCode::from(1) })
        }
    }
}

fn ev_msg(ev: CoreEvent) -> String {
    match ev {
        CoreEvent::Status(s) => s.message.unwrap_or_else(|| "Sidecar failed to start".into()),
        _ => "Sidecar startup failed".into(),
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = match parse_args(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Error: {e}\n\n{}", usage());
            return ExitCode::from(2);
        }
    };
    match run_cmd(cmd).await {
        Ok(code) => code,
        Err(e) => {
            eprintln!("Error: {e}");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_run_and_report_flags() {
        let args: Vec<String> = [
            "run",
            "smoke",
            "--project",
            "./examples/demo-project",
            "--env",
            "qa",
            "--browser",
            "firefox",
            "--workers",
            "4",
            "--retries",
            "2",
            "--junit",
            "out/junit.xml",
            "--html",
            "out/report.html",
            "--pdf",
            "out/report.pdf",
        ]
        .iter()
        .map(ToString::to_string)
        .collect();
        let parsed = parse_args(&args).unwrap();
        assert_eq!(
            parsed,
            Command::Run {
                target: "smoke".into(),
                project: PathBuf::from("./examples/demo-project"),
                env: Some("qa".into()),
                browser: Some("firefox".into()),
                workers: Some(4),
                retries: Some(2),
                junit: Some(PathBuf::from("out/junit.xml")),
                html: Some(PathBuf::from("out/report.html")),
                pdf: Some(PathBuf::from("out/report.pdf")),
            }
        );

        assert!(parse_browser("msedge").is_ok());
        assert!(parse_browser("opera").is_err());
    }
}
