//! The machine a run happened on (OS, time zone), for reports and test documents.

use chrono::{Local, Offset, TimeZone};

/// e.g. "macOS 15.2 (arm64)", "Windows 11 build 10.0.22631.4460 (x86_64)",
/// "Ubuntu 24.04.1 LTS (x86_64)". Worked out once per process.
pub fn os_description() -> String {
    static OS: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    OS.get_or_init(describe_os).clone()
}

fn describe_os() -> String {
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        a => a,
    };
    let name = os_name().unwrap_or_else(|| match std::env::consts::OS {
        "macos" => "macOS".into(),
        "windows" => "Windows".into(),
        "linux" => "Linux".into(),
        other => other.into(),
    });
    format!("{name} ({arch})")
}

fn command_output(cmd: &str, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new(cmd).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
fn os_name() -> Option<String> {
    command_output("sw_vers", &["-productVersion"]).filter(|v| !v.is_empty()).map(|v| format!("macOS {v}"))
}

#[cfg(target_os = "windows")]
fn os_name() -> Option<String> {
    // "Microsoft Windows [Version 10.0.22631.4460]": build 22000+ is Windows 11.
    let v = command_output("cmd", &["/C", "ver"])?;
    let ver = v.split("Version").nth(1)?.trim().trim_end_matches(']').trim().to_string();
    let build: u32 = ver.split('.').nth(2)?.parse().ok()?;
    let name = if build >= 22000 { "Windows 11" } else { "Windows 10" };
    Some(format!("{name} build {ver}"))
}

#[cfg(target_os = "linux")]
fn os_name() -> Option<String> {
    let text = std::fs::read_to_string("/etc/os-release").ok()?;
    text.lines()
        .find_map(|l| l.strip_prefix("PRETTY_NAME="))
        .map(|v| v.trim_matches('"').to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn os_name() -> Option<String> {
    None
}

/// "+05:30" for an offset in seconds.
fn offset_text(secs: i32) -> String {
    let sign = if secs < 0 { '-' } else { '+' };
    let m = secs.unsigned_abs() / 60;
    format!("{sign}{:02}:{:02}", m / 60, m % 60)
}

/// The local time zone, e.g. "Asia/Kolkata (UTC+05:30)".
pub fn time_zone() -> String {
    let offset = offset_text(Local::now().offset().fix().local_minus_utc());
    match iana_time_zone::get_timezone() {
        Ok(name) if !name.is_empty() => format!("{name} (UTC{offset})"),
        _ => format!("UTC{offset}"),
    }
}

/// A timestamp (ms since the epoch) in local time: "2026-12-02 19:24:05 UTC+05:30".
pub fn local_time(ms: f64) -> String {
    #[allow(clippy::cast_possible_truncation)]
    let ms = ms as i64;
    match Local.timestamp_millis_opt(ms).single() {
        Some(t) => format!(
            "{} UTC{}",
            t.format("%Y-%m-%d %H:%M:%S"),
            offset_text(t.offset().fix().local_minus_utc())
        ),
        None => String::new(),
    }
}

/// Only the time of day, for step rows: "19:24:05".
pub fn local_clock(ms: f64) -> String {
    #[allow(clippy::cast_possible_truncation)]
    let ms = ms as i64;
    Local.timestamp_millis_opt(ms).single().map(|t| t.format("%H:%M:%S").to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_the_machine() {
        let os = os_description();
        assert!(os.ends_with(')') && os.contains('('), "{os}");
        assert!(time_zone().contains("UTC"), "{}", time_zone());
        assert_eq!(offset_text(19800), "+05:30");
        assert_eq!(offset_text(-12600), "-03:30");
        let t = local_time(1_764_680_645_000.0);
        assert!(t.starts_with("2025-12-0") && t.contains(" UTC"), "{t}");
        assert_eq!(local_clock(1_764_680_645_000.0).len(), 8);
    }
}
