use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tokio::sync::watch;

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

struct RateState {
    /// Allowed burst, in bytes. May go negative: that is the pending debt for
    /// bytes already read but not yet "paid for" by the rate limit.
    tokens: f64,
    last: Instant,
}

pub(super) struct RateLimiter {
    limit_bps: AtomicU64,
    state: Mutex<RateState>,
}

impl RateLimiter {
    pub(super) fn new() -> Self {
        Self {
            limit_bps: AtomicU64::new(0),
            state: Mutex::new(RateState {
                tokens: 0.0,
                last: Instant::now(),
            }),
        }
    }

    pub(super) fn set_kbps(&self, kbps: u32) {
        let bps = kbps as u64 * 1024;
        self.limit_bps.store(bps, Ordering::Relaxed);
        if let Ok(mut s) = self.state.lock() {
            s.last = Instant::now();
            s.tokens = 0.0;
        }
    }

    /// Waits until `bytes` may be transferred under the current limit.
    /// Returns `false` if `cancel` fires while waiting.
    ///
    /// Uses a debt model: the whole chunk is charged to the bucket up front
    /// (even if it is larger than one second's budget) and the caller sleeps
    /// until the debt is paid off. This guarantees termination for any chunk
    /// size — a fixed-size token bucket would spin forever on chunks larger
    /// than its cap.
    pub(super) async fn consume(&self, bytes: u64, cancel: &watch::Receiver<bool>) -> bool {
        if bytes == 0 {
            return true;
        }
        let mut charged = false;
        loop {
            let limit = self.limit_bps.load(Ordering::Relaxed);
            if limit == 0 {
                return true;
            }
            if *cancel.borrow() {
                return false;
            }
            let wait = {
                let mut s = match self.state.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let now = Instant::now();
                let elapsed = now.duration_since(s.last).as_secs_f64().clamp(0.0, 5.0);
                s.last = now;
                let cap = limit as f64;
                s.tokens = (s.tokens + elapsed * limit as f64).min(cap);
                if !charged {
                    s.tokens -= bytes as f64;
                    charged = true;
                }
                if s.tokens >= 0.0 {
                    None
                } else {
                    Some(Duration::from_secs_f64((-s.tokens / limit as f64).max(0.001)))
                }
            };
            match wait {
                None => return true,
                Some(d) => {
                    let mut c = cancel.clone();
                    tokio::select! {
                        _ = c.changed() => return false,
                        _ = tokio::time::sleep(d) => {}
                    }
                }
            }
        }
    }
}

