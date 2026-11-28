use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;

#[test]
fn cli_runs_plan_writes_junit_html_pdf_and_exits_zero() {
    if std::env::var_os("QASTUDIO_SKIP_E2E").is_some() {
        return;
    }

    // Minimal HTTP site to test against.
    let site = TcpListener::bind("127.0.0.1:0").unwrap();
    let site_port = site.local_addr().unwrap().port();
    let _site_thread = std::thread::spawn(move || {
        while let Ok((mut stream, _)) = site.accept() {
            let mut buf = [0_u8; 1024];
            let _ = stream.read(&mut buf);
            let body = "<!doctype html><html><head><title>CLI Test</title></head><body><h1>Hello CI</h1></body></html>";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("tests")).unwrap();
    std::fs::write(
        root.join("qastudio.yaml"),
        format!(
            "schemaVersion: 1\nname: CLI Sample\nbaseUrl: http://127.0.0.1:{site_port}\nenvironments:\n  - name: qa\n    baseUrl: http://127.0.0.1:{site_port}\nplans:\n  - id: smoke\n    name: CI Smoke\n    tags: [smoke]\n    browser: chromium\n    workers: 1\n"
        ),
    )
    .unwrap();
    std::fs::write(
        root.join("tests/hello.test.yaml"),
        "schemaVersion: 1\nid: TC-0001\ntitle: Hello check\ntags: [smoke]\nsteps:\n  - id: go\n    action: navigate\n    value: /\n  - id: h1\n    action: assert\n    target:\n      by: css\n      selector: h1\n    assert:\n      type: textEquals\n      value: Hello CI\n",
    )
    .unwrap();

    let out_dir = root.join("reports");
    let junit = out_dir.join("junit.xml");
    let html = out_dir.join("report.html");
    let pdf = out_dir.join("report.pdf");

    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let status = Command::new(env!("CARGO_BIN_EXE_qastudio"))
        .args([
            "run",
            "smoke",
            "--project",
            &root.to_string_lossy(),
            "--env",
            "qa",
            "--browser",
            "chromium",
            "--junit",
            &junit.to_string_lossy(),
            "--html",
            &html.to_string_lossy(),
            "--pdf",
            &pdf.to_string_lossy(),
        ])
        .env("QASTUDIO_SIDECAR_ENTRY", repo.join("sidecar/src/index.ts"))
        .status()
        .unwrap();

    assert!(status.success(), "expected exit 0, got {status}");
    assert!(std::fs::read_to_string(&junit).unwrap().contains("tests=\"1\" failures=\"0\""));
    assert!(std::fs::read_to_string(&html).unwrap().contains("CI Smoke"));
    assert!(std::fs::read(&pdf).unwrap().starts_with(b"%PDF-1.4\n"));
}
