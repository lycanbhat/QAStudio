//! Pure health-check and restart policies (no I/O, unit tested).

use std::collections::VecDeque;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Health {
    Healthy,
    /// Some pings missed, not yet fatal.
    Degraded {
        misses: u32,
    },
    /// Too many consecutive misses: the sidecar must be restarted.
    Dead,
}

/// Tracks consecutive missed pings.
#[derive(Debug, Clone)]
pub struct HealthTracker {
    misses: u32,
    max_misses: u32,
}

impl HealthTracker {
    pub fn new(max_misses: u32) -> Self {
        Self { misses: 0, max_misses: max_misses.max(1) }
    }

    pub fn record(&mut self, ok: bool) -> Health {
        if ok {
            self.misses = 0;
            return Health::Healthy;
        }
        self.misses += 1;
        if self.misses >= self.max_misses { Health::Dead } else { Health::Degraded { misses: self.misses } }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RestartPolicyConfig {
    /// Give up after this many restarts within `window`.
    pub max_restarts: usize,
    pub window: Duration,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for RestartPolicyConfig {
    fn default() -> Self {
        Self {
            max_restarts: 5,
            window: Duration::from_secs(60),
            base_delay: Duration::from_millis(250),
            max_delay: Duration::from_secs(8),
        }
    }
}

/// Exponential backoff with a sliding-window cap on restarts.
#[derive(Debug, Clone)]
pub struct RestartPolicy {
    cfg: RestartPolicyConfig,
    history: VecDeque<Instant>,
}

impl RestartPolicy {
    pub fn new(cfg: RestartPolicyConfig) -> Self {
        Self { cfg, history: VecDeque::new() }
    }

    /// Record a failure at `now`. Returns the delay before restarting, or `None` to give up.
    pub fn on_failure(&mut self, now: Instant) -> Option<Duration> {
        while let Some(&t) = self.history.front() {
            if now.duration_since(t) > self.cfg.window {
                self.history.pop_front();
            } else {
                break;
            }
        }
        if self.history.len() >= self.cfg.max_restarts {
            return None;
        }
        self.history.push_back(now);
        let exp = u32::try_from(self.history.len() - 1).unwrap_or(u32::MAX).min(16);
        let delay = self.cfg.base_delay.saturating_mul(1u32 << exp);
        Some(delay.min(self.cfg.max_delay))
    }

    /// Restarts counted in the current window.
    pub fn recent_restarts(&self) -> usize {
        self.history.len()
    }

    pub fn reset(&mut self) {
        self.history.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_degrades_then_dies_and_recovers() {
        let mut h = HealthTracker::new(3);
        assert_eq!(h.record(true), Health::Healthy);
        assert_eq!(h.record(false), Health::Degraded { misses: 1 });
        assert_eq!(h.record(false), Health::Degraded { misses: 2 });
        assert_eq!(h.record(true), Health::Healthy);
        assert_eq!(h.record(false), Health::Degraded { misses: 1 });
        assert_eq!(h.record(false), Health::Degraded { misses: 2 });
        assert_eq!(h.record(false), Health::Dead);
    }

    #[test]
    fn backoff_doubles_and_caps() {
        let cfg = RestartPolicyConfig {
            max_restarts: 10,
            window: Duration::from_secs(60),
            base_delay: Duration::from_millis(100),
            max_delay: Duration::from_millis(500),
        };
        let mut p = RestartPolicy::new(cfg);
        let t = Instant::now();
        let delays: Vec<_> = (0..5).map(|_| p.on_failure(t).unwrap().as_millis()).collect();
        assert_eq!(delays, vec![100, 200, 400, 500, 500]);
    }

    #[test]
    fn gives_up_after_max_in_window_and_forgets_old_failures() {
        let mut p = RestartPolicy::new(RestartPolicyConfig { max_restarts: 2, ..Default::default() });
        let t0 = Instant::now();
        assert!(p.on_failure(t0).is_some());
        assert!(p.on_failure(t0 + Duration::from_secs(1)).is_some());
        assert!(p.on_failure(t0 + Duration::from_secs(2)).is_none());
        // Once the window has passed, restarts are allowed again with base delay.
        let later = t0 + Duration::from_secs(120);
        assert_eq!(p.on_failure(later), Some(Duration::from_millis(250)));
        assert_eq!(p.recent_restarts(), 1);
        p.reset();
        assert_eq!(p.recent_restarts(), 0);
    }
}
