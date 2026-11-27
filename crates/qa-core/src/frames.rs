//! Screencast frame hand-off from the sidecar connection to the UI.
//!
//! The connection publishes into a `watch` channel (latest frame wins, never queues).
//! A pump forwards frames to the UI only while the UI has credit: each delivered
//! frame takes one credit and the UI returns it after painting. A slow UI therefore
//! skips stale frames instead of building up latency.

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use qa_protocol::FrameHeader;
use tokio::sync::{Notify, watch};

/// One frame message from the sidecar. `data` is the whole wire message
/// (header + JPEG), forwarded to the UI unchanged.
#[derive(Debug)]
pub struct Frame {
    pub header: FrameHeader,
    pub data: Vec<u8>,
}

pub type FrameReceiver = watch::Receiver<Option<Arc<Frame>>>;

/// Credit-based flow control between the host and the UI renderer.
#[derive(Debug)]
pub struct FrameFlow {
    in_flight: AtomicU32,
    max_in_flight: u32,
    notify: Notify,
}

impl FrameFlow {
    pub fn new(max_in_flight: u32) -> Self {
        Self { in_flight: AtomicU32::new(0), max_in_flight: max_in_flight.max(1), notify: Notify::new() }
    }

    pub fn in_flight(&self) -> u32 {
        self.in_flight.load(Ordering::Acquire)
    }

    async fn acquire(&self) {
        loop {
            let notified = self.notify.notified();
            let cur = self.in_flight.load(Ordering::Acquire);
            if cur < self.max_in_flight
                && self.in_flight.compare_exchange(cur, cur + 1, Ordering::AcqRel, Ordering::Acquire).is_ok()
            {
                return;
            }
            notified.await;
        }
    }

    /// The UI finished painting a frame.
    pub fn release(&self) {
        let mut cur = self.in_flight.load(Ordering::Acquire);
        while cur > 0 {
            match self.in_flight.compare_exchange_weak(cur, cur - 1, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => break,
                Err(actual) => cur = actual,
            }
        }
        self.notify.notify_waiters();
    }

    /// Forget outstanding credits (new UI subscriber, stream restart).
    pub fn reset(&self) {
        self.in_flight.store(0, Ordering::Release);
        self.notify.notify_waiters();
    }
}

/// What the sink did with a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sink {
    /// Delivered; the credit is returned later via [`FrameFlow::release`].
    Sent,
    /// Not for this consumer (e.g. another session); credit returned immediately.
    Skipped,
    /// Consumer is gone; stop pumping.
    Stop,
}

/// Forward frames from `rx` to `sink` under `flow` control until the channel closes
/// or `sink` returns [`Sink::Stop`].
pub async fn pump<F>(mut rx: FrameReceiver, flow: Arc<FrameFlow>, mut sink: F)
where
    F: FnMut(&Frame) -> Sink,
{
    loop {
        if rx.changed().await.is_err() {
            return;
        }
        flow.acquire().await;
        // Take whatever is newest *after* waiting for credit.
        let frame = rx.borrow_and_update().clone();
        match frame {
            Some(f) => match sink(&f) {
                Sink::Sent => {}
                Sink::Skipped => flow.release(),
                Sink::Stop => {
                    flow.release();
                    return;
                }
            },
            None => flow.release(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use qa_protocol::ScreencastMode;
    use std::sync::Mutex;
    use std::time::Duration;

    fn frame(seq: u64) -> Arc<Frame> {
        Arc::new(Frame {
            header: FrameHeader {
                stream_id: "st".into(),
                session_id: "s".into(),
                seq,
                timestamp: 0.0,
                mode: ScreencastMode::Cdp,
                device_width: 1.0,
                device_height: 1.0,
                page_scale_factor: 1.0,
                offset_top: 0.0,
                scroll_offset_x: 0.0,
                scroll_offset_y: 0.0,
            },
            data: vec![],
        })
    }

    async fn settle() {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    #[tokio::test]
    async fn slow_consumer_gets_latest_frame_only() {
        let (tx, rx) = watch::channel(None);
        let flow = Arc::new(FrameFlow::new(1));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        let task = tokio::spawn(pump(rx, flow.clone(), move |f| {
            seen2.lock().unwrap().push(f.header.seq);
            Sink::Sent
        }));

        tx.send_replace(Some(frame(1)));
        settle().await;
        assert_eq!(*seen.lock().unwrap(), vec![1]);
        assert_eq!(flow.in_flight(), 1);

        // UI is busy: these frames pile up in the watch slot, only the last survives.
        for s in 2..=5 {
            tx.send_replace(Some(frame(s)));
        }
        settle().await;
        assert_eq!(*seen.lock().unwrap(), vec![1]);

        flow.release();
        settle().await;
        assert_eq!(*seen.lock().unwrap(), vec![1, 5]);

        drop(tx);
        flow.release();
        task.await.unwrap();
    }

    #[tokio::test]
    async fn skipped_frames_do_not_consume_credit() {
        let (tx, rx) = watch::channel(None);
        let flow = Arc::new(FrameFlow::new(1));
        let task = tokio::spawn(pump(rx, flow.clone(), |f| {
            if f.header.seq % 2 == 0 { Sink::Skipped } else { Sink::Sent }
        }));
        tx.send_replace(Some(frame(2)));
        settle().await;
        assert_eq!(flow.in_flight(), 0);
        tx.send_replace(Some(frame(3)));
        settle().await;
        assert_eq!(flow.in_flight(), 1);
        drop(tx);
        flow.release();
        task.await.unwrap();
    }

    #[tokio::test]
    async fn sink_stop_ends_pump() {
        let (tx, rx) = watch::channel(None);
        let flow = Arc::new(FrameFlow::new(2));
        let task = tokio::spawn(pump(rx, flow.clone(), |_| Sink::Stop));
        tx.send_replace(Some(frame(1)));
        task.await.unwrap();
        assert_eq!(flow.in_flight(), 0);
    }
}
