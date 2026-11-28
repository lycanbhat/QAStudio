//! The live preview: one browser + session + screencast, driven by the UI.

use std::num::NonZeroU64;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};

use qa_core::{FrameFlow, Sidecar, Sink, pump};
use qa_protocol::{
    BrowserCloseParams, BrowserLaunchParams, InputInsertTextParams, InputKeyParams, InputMouseParams,
    KeyEventType, MockRule, MouseButton, MouseEventType, PageGoBackParams, PageGoForwardParams,
    PageNavigateParams, PageReloadParams, PageSetViewportParams, ScreencastStartParams, SessionCloseParams,
    SessionCreateParams, SessionSetMocksParams, SessionStorageStateParams, Viewport,
};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::dto::{
    CmdResult, CommandError, HistoryAction, KeyInput, MouseButtonKind, MouseInput, MouseKind, OpenRequest,
    PreviewBrowser, PreviewInfo, ViewportSize,
};

/// Frames the UI may have in flight (decoding/painting) before we hold back.
const MAX_FRAMES_IN_FLIGHT: u32 = 2;
const JPEG_QUALITY: u64 = 70;

#[derive(Debug, Clone)]
struct BrowserSlot {
    kind: PreviewBrowser,
    headed: bool,
    id: String,
    version: String,
}

#[derive(Debug, Default)]
struct State {
    browser: Option<BrowserSlot>,
    session: Option<String>,
    stream: Option<String>,
    stream_size: Option<(u32, u32)>,
    mocks: Vec<MockRule>,
}

pub struct RunSessionOpts {
    pub browser: PreviewBrowser,
    pub size: ViewportSize,
    pub emulation: Option<qa_protocol::Emulation>,
    pub reuse: bool,
    pub record_video_dir: Option<String>,
    pub storage_state_path: Option<String>,
    pub mocks: Vec<MockRule>,
}

pub struct Preview {
    sidecar: Sidecar,
    state: tokio::sync::Mutex<State>,
    /// Session id for the input fast path (no async lock per mouse move).
    current: RwLock<Option<String>>,
    flow: Arc<FrameFlow>,
    pump: Mutex<Option<JoinHandle<()>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn nz(v: u32) -> CmdResult<NonZeroU64> {
    NonZeroU64::new(u64::from(v)).ok_or_else(|| CommandError::msg("size must be > 0"))
}

fn viewport(v: ViewportSize) -> CmdResult<Viewport> {
    Ok(Viewport { width: nz(v.width)?, height: nz(v.height)? })
}

impl Preview {
    pub fn new(sidecar: Sidecar) -> Self {
        Self {
            sidecar,
            state: tokio::sync::Mutex::new(State::default()),
            current: RwLock::new(None),
            flow: Arc::new(FrameFlow::new(MAX_FRAMES_IN_FLIGHT)),
            pump: Mutex::new(None),
        }
    }

    fn set_current(&self, session: Option<String>) {
        *self.current.write().unwrap_or_else(PoisonError::into_inner) = session;
    }

    pub fn current(&self) -> Option<String> {
        self.current.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn require_session(&self) -> CmdResult<String> {
        self.current().ok_or_else(|| CommandError::msg("No preview is open"))
    }

    pub fn is_session(&self, id: &str) -> bool {
        self.current().as_deref() == Some(id)
    }

    /// Open (or reuse) the preview and navigate to `req.url`.
    pub async fn open(&self, req: OpenRequest, storage_state_path: Option<String>) -> CmdResult<PreviewInfo> {
        let mut st = self.state.lock().await;

        let reuse = st.browser.as_ref().is_some_and(|b| b.kind == req.browser && b.headed == req.headed);
        if !reuse {
            self.teardown(&mut st).await;
            let launched = self
                .sidecar
                .call(&BrowserLaunchParams { browser: req.browser.into(), headless: Some(!req.headed) })
                .await?;
            st.browser = Some(BrowserSlot {
                kind: req.browser,
                headed: req.headed,
                id: launched.browser_id,
                version: launched.version,
            });
        }
        let browser = st.browser.clone().ok_or_else(|| CommandError::msg("browser missing"))?;

        if st.session.is_none() {
            let created = self
                .sidecar
                .call(&SessionCreateParams {
                    browser_id: browser.id.clone(),
                    viewport: viewport(req.viewport)?,
                    device_scale_factor: None,
                    emulation: req.emulation.as_ref().and_then(crate::dto::EmulationInput::to_protocol),
                    record_video_dir: None,
                    storage_state_path,
                    mocks: st.mocks.clone(),
                })
                .await?;
            st.session = Some(created.session_id.clone());
            self.set_current(Some(created.session_id));
            self.flow.reset();
            self.start_stream(&mut st).await?;
        }
        let session_id = st.session.clone().ok_or_else(|| CommandError::msg("session missing"))?;
        let stream_id = st.stream.clone().unwrap_or_default();
        drop(st);

        self.navigate(req.url).await?;
        Ok(PreviewInfo { session_id, stream_id, browser_version: browser.version })
    }

    async fn start_stream(&self, st: &mut State) -> CmdResult<()> {
        let Some(session_id) = st.session.clone() else { return Ok(()) };
        let (max_width, max_height) = match st.stream_size {
            Some((w, h)) => (Some(nz(w)?), Some(nz(h)?)),
            None => (None, None),
        };
        let started = self
            .sidecar
            .call(&ScreencastStartParams {
                session_id,
                quality: NonZeroU64::new(JPEG_QUALITY),
                max_width,
                max_height,
            })
            .await?;
        st.stream = Some(started.stream_id);
        Ok(())
    }

    pub async fn navigate(&self, url: String) -> CmdResult<()> {
        let session_id = self.require_session()?;
        self.sidecar
            .call(&PageNavigateParams { session_id, url, wait_until: None, timeout_ms: None })
            .await?;
        Ok(())
    }

    pub async fn history(&self, action: HistoryAction) -> CmdResult<()> {
        let session_id = self.require_session()?;
        match action {
            HistoryAction::Back => {
                self.sidecar.call(&PageGoBackParams { session_id, timeout_ms: None }).await?.url
            }
            HistoryAction::Forward => {
                self.sidecar.call(&PageGoForwardParams { session_id, timeout_ms: None }).await?.url
            }
            HistoryAction::Reload => {
                self.sidecar.call(&PageReloadParams { session_id, timeout_ms: None }).await?.url
            }
        };
        Ok(())
    }

    pub async fn set_viewport(&self, size: ViewportSize) -> CmdResult<()> {
        let session_id = self.require_session()?;
        self.sidecar.call(&PageSetViewportParams { session_id, viewport: viewport(size)? }).await?;
        Ok(())
    }

    /// The UI's drawable size changed: ask Chrome for frames at that resolution.
    pub async fn set_stream_size(&self, width: u32, height: u32) -> CmdResult<()> {
        let mut st = self.state.lock().await;
        if st.stream_size == Some((width, height)) {
            return Ok(());
        }
        st.stream_size = Some((width, height));
        if st.stream.is_some() {
            self.start_stream(&mut st).await?;
        }
        Ok(())
    }

    pub async fn close(&self) -> CmdResult<()> {
        let mut st = self.state.lock().await;
        self.teardown(&mut st).await;
        Ok(())
    }

    /// A fresh session (new browser context) for a test run, shown in the preview.
    /// Reuses the browser when it is the same kind; closes the previous session.
    pub async fn open_run_session(&self, opts: RunSessionOpts) -> CmdResult<(String, String)> {
        let mut st = self.state.lock().await;
        // "Run from here": keep the page that is on screen.
        if opts.reuse
            && let (Some(b), Some(session)) = (st.browser.as_ref(), st.session.clone())
            && b.kind == opts.browser
        {
            return Ok((session, b.version.clone()));
        }
        if st.browser.as_ref().is_none_or(|b| b.kind != opts.browser) {
            self.teardown(&mut st).await;
            let launched = self
                .sidecar
                .call(&BrowserLaunchParams { browser: opts.browser.into(), headless: Some(true) })
                .await?;
            st.browser = Some(BrowserSlot {
                kind: opts.browser,
                headed: false,
                id: launched.browser_id,
                version: launched.version,
            });
        }
        let browser = st.browser.clone().ok_or_else(|| CommandError::msg("browser missing"))?;
        self.set_current(None);
        if let Some(old) = st.session.take() {
            let _ = self.sidecar.call(&SessionCloseParams { session_id: old }).await;
        }
        st.stream = None;
        let created = self
            .sidecar
            .call(&SessionCreateParams {
                browser_id: browser.id.clone(),
                viewport: viewport(opts.size)?,
                device_scale_factor: None,
                emulation: opts.emulation,
                record_video_dir: opts.record_video_dir,
                storage_state_path: opts.storage_state_path,
                mocks: opts.mocks,
            })
            .await?;
        st.session = Some(created.session_id.clone());
        self.set_current(Some(created.session_id.clone()));
        self.flow.reset();
        self.start_stream(&mut st).await?;
        Ok((created.session_id, browser.version))
    }

    pub async fn close_run_session(&self, session_id: &str) -> Option<String> {
        let mut st = self.state.lock().await;
        if st.session.as_deref() != Some(session_id) {
            return None;
        }
        st.session = None;
        st.stream = None;
        self.set_current(None);
        self.sidecar
            .call(&SessionCloseParams { session_id: session_id.into() })
            .await
            .ok()
            .and_then(|r| r.video_path)
    }

    pub async fn set_mocks(&self, mocks: Vec<MockRule>) -> CmdResult<()> {
        let mut st = self.state.lock().await;
        st.mocks = mocks.clone();
        if let Some(session_id) = st.session.clone() {
            self.sidecar.call(&SessionSetMocksParams { session_id, mocks }).await?;
        }
        Ok(())
    }

    pub async fn active_mocks(&self) -> Vec<MockRule> {
        self.state.lock().await.mocks.clone()
    }

    pub async fn save_storage_state(&self, path: &std::path::Path) -> CmdResult<()> {
        let session_id = self.require_session()?;
        self.sidecar
            .call(&SessionStorageStateParams { session_id, path: path.to_string_lossy().into() })
            .await?;
        Ok(())
    }

    /// Close session and browser, ignoring errors (they may already be gone).
    async fn teardown(&self, st: &mut State) {
        self.set_current(None);
        if let Some(session_id) = st.session.take() {
            let _ = self.sidecar.call(&SessionCloseParams { session_id }).await;
        }
        if let Some(b) = st.browser.take() {
            let _ = self.sidecar.call(&BrowserCloseParams { browser_id: b.id }).await;
        }
        st.stream = None;
    }

    /// Forget all state without talking to the sidecar (it restarted or the page died).
    /// With `only_browser`/`only_session`, reset only if they match.
    pub async fn forget(&self, only_browser: Option<&str>, only_session: Option<&str>) -> bool {
        let mut st = self.state.lock().await;
        if st.session.is_none() && st.browser.is_none() {
            return false;
        }
        if let Some(b) = only_browser
            && st.browser.as_ref().is_none_or(|x| x.id != b)
        {
            return false;
        }
        if let Some(s) = only_session
            && st.session.as_deref() != Some(s)
        {
            return false;
        }
        if only_session.is_some() {
            // Page died but the browser lives: close the dead session's context.
            if let Some(session_id) = st.session.take() {
                let _ = self.sidecar.call(&SessionCloseParams { session_id }).await;
            }
        } else {
            st.session = None;
            st.browser = None;
        }
        st.stream = None;
        self.set_current(None);
        true
    }

    // ---------------------------------------------------------------- input

    pub fn mouse(&self, m: MouseInput) -> CmdResult<()> {
        let Some(session_id) = self.current() else { return Ok(()) };
        let wheel = matches!(m.kind, MouseKind::Wheel);
        let params = InputMouseParams {
            session_id,
            type_: match m.kind {
                MouseKind::Move => MouseEventType::Move,
                MouseKind::Down => MouseEventType::Down,
                MouseKind::Up => MouseEventType::Up,
                MouseKind::Wheel => MouseEventType::Wheel,
            },
            x: m.x,
            y: m.y,
            button: Some(match m.button {
                MouseButtonKind::None => MouseButton::None,
                MouseButtonKind::Left => MouseButton::Left,
                MouseButtonKind::Middle => MouseButton::Middle,
                MouseButtonKind::Right => MouseButton::Right,
                MouseButtonKind::Back => MouseButton::Back,
                MouseButtonKind::Forward => MouseButton::Forward,
            }),
            buttons: Some(u64::from(m.buttons)),
            click_count: Some(u64::from(m.click_count)),
            modifiers: Some(i64::from(m.modifiers & 0x0f)),
            delta_x: wheel.then_some(m.delta_x),
            delta_y: wheel.then_some(m.delta_y),
        };
        Ok(self.sidecar.notify(&params)?)
    }

    pub fn key(&self, k: KeyInput) -> CmdResult<()> {
        let Some(session_id) = self.current() else { return Ok(()) };
        if k.key.is_empty() {
            return Ok(());
        }
        let params = InputKeyParams {
            session_id,
            type_: if k.down { KeyEventType::Down } else { KeyEventType::Up },
            key: k.key,
            code: (!k.code.is_empty()).then_some(k.code),
            modifiers: Some(i64::from(k.modifiers & 0x0f)),
        };
        Ok(self.sidecar.notify(&params)?)
    }

    pub fn insert_text(&self, text: String) -> CmdResult<()> {
        let Some(session_id) = self.current() else { return Ok(()) };
        Ok(self.sidecar.notify(&InputInsertTextParams { session_id, text })?)
    }

    // ---------------------------------------------------------------- frames

    /// Start streaming frames to `channel` (replacing any previous subscriber).
    pub fn subscribe(self: &Arc<Self>, channel: Channel<InvokeResponseBody>) {
        let mut slot = lock(&self.pump);
        if let Some(old) = slot.take() {
            old.abort();
        }
        self.flow.reset();
        let me = Arc::clone(self);
        let rx = self.sidecar.frames();
        *slot = Some(tauri::async_runtime::spawn(pump(rx, self.flow.clone(), move |frame| {
            if !me.is_session(&frame.header.session_id) {
                return Sink::Skipped;
            }
            match channel.send(InvokeResponseBody::Raw(frame.data.clone())) {
                Ok(()) => Sink::Sent,
                Err(_) => Sink::Stop,
            }
        })));
    }

    /// The UI painted (or dropped) a frame.
    pub fn ack(&self) {
        self.flow.release();
    }
}
