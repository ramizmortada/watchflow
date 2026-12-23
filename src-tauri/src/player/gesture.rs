use std::time::{Duration, Instant};

// ---------------------------------------------------------------------------
// E1: mouse & wheel gestures over the native video host
// ---------------------------------------------------------------------------

/// A mouse button the watcher polls over the video host. The gesture id is the
/// payload sent to the UI and matches `src/lib/player/mouse.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PointerButton {
    Left,
    Right,
    Middle,
    Back,
    Forward,
}

impl PointerButton {
    pub(super) const ALL: [PointerButton; 5] = [
        PointerButton::Left,
        PointerButton::Right,
        PointerButton::Middle,
        PointerButton::Back,
        PointerButton::Forward,
    ];

    pub(super) fn index(self) -> usize {
        match self {
            PointerButton::Left => 0,
            PointerButton::Right => 1,
            PointerButton::Middle => 2,
            PointerButton::Back => 3,
            PointerButton::Forward => 4,
        }
    }

    pub(super) fn gesture(self) -> &'static str {
        match self {
            PointerButton::Left => "left",
            PointerButton::Right => "right",
            PointerButton::Middle => "middle",
            PointerButton::Back => "back",
            PointerButton::Forward => "forward",
        }
    }
}

/// Something the watcher should do after feeding an event to `GestureMachine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum GestureEffect {
    /// Emit `player://mouse-action` with this gesture id.
    Emit(&'static str),
    /// Hand the left press to Windows' window-move loop (no click).
    StartDrag,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum PointerEvent {
    Down {
        button: PointerButton,
        pos: (i32, i32),
        at: Instant,
        over_host: bool,
    },
    Up {
        button: PointerButton,
        pos: (i32, i32),
        at: Instant,
        over_host: bool,
    },
    Move {
        pos: (i32, i32),
    },
}

/// Movement (px) after which a left press over the video becomes a window drag.
pub(super) const DRAG_THRESHOLD_PX: i32 = 4;
/// Movement (px) allowed between the two clicks of a double-click.
const DOUBLE_CLICK_SLOP_PX: i32 = 4;
/// Win32 `WHEEL_DELTA`: wheel units per notch.
const WHEEL_DELTA: i32 = 120;

fn distance(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs().max((a.1 - b.1).abs())
}

#[derive(Debug, Clone, Copy)]
struct LeftPress {
    start: (i32, i32),
    /// When the left button went down (double-click timing is press-to-press).
    down_at: Instant,
    /// True when the left button went down over the video host.
    over_host: bool,
    /// The press turned into a window drag; its release is not a click.
    dragging: bool,
}

/// Pure click / double-click / drag state machine for the pointer watcher
/// (E1). Win32 only supplies the events; this keeps the rules testable.
///
/// - A left press over the host only becomes a click when it is released
///   without moving further than `drag_threshold`; crossing the threshold asks
///   for a window drag and suppresses the click. There is no single-click
///   delay: a valid left release emits `left` immediately.
/// - A second press that starts within the system double-click time and is
///   released within `DOUBLE_CLICK_SLOP_PX` of the previous click emits
///   `double` instead of a second `left` (the first `left` was already sent).
/// - The other buttons fire on release, provided the press started over the
///   host; they do not drag the window.
#[derive(Debug)]
pub(super) struct GestureMachine {
    double_click_time: Duration,
    drag_threshold: i32,
    left: Option<LeftPress>,
    /// Release time and position of the previous left click, the anchor for a
    /// possible double-click.
    last_click: Option<(Instant, (i32, i32))>,
    /// Non-left buttons whose press started over the host.
    armed: [bool; 5],
}

impl GestureMachine {
    pub(super) fn new(double_click_time: Duration, drag_threshold: i32) -> Self {
        Self {
            double_click_time,
            drag_threshold,
            left: None,
            last_click: None,
            armed: [false; 5],
        }
    }

    pub(super) fn on_event(&mut self, event: PointerEvent) -> Vec<GestureEffect> {
        let mut effects = Vec::new();

        match event {
            PointerEvent::Move { pos } => {
                if let Some(left) = self.left.as_mut() {
                    if !left.dragging
                        && left.over_host
                        && distance(left.start, pos) > self.drag_threshold
                    {
                        left.dragging = true;
                        effects.push(GestureEffect::StartDrag);
                    }
                }
            }
            PointerEvent::Down {
                button: PointerButton::Left,
                pos,
                at,
                over_host,
            } => {
                if over_host {
                    self.left = Some(LeftPress {
                        start: pos,
                        down_at: at,
                        over_host,
                        dragging: false,
                    });
                }
            }
            PointerEvent::Up {
                button: PointerButton::Left,
                pos,
                at,
                over_host,
            } => {
                let Some(left) = self.left.take() else {
                    return effects;
                };
                if left.dragging || !left.over_host || !over_host {
                    return effects;
                }
                let is_double = self
                    .last_click
                    .map(|(last_at, last_pos)| {
                        left.down_at.saturating_duration_since(last_at) <= self.double_click_time
                            && distance(last_pos, pos) <= DOUBLE_CLICK_SLOP_PX
                    })
                    .unwrap_or(false);
                if is_double {
                    self.last_click = None;
                    effects.push(GestureEffect::Emit("double"));
                } else {
                    self.last_click = Some((at, pos));
                    effects.push(GestureEffect::Emit("left"));
                }
            }
            PointerEvent::Down {
                button,
                over_host,
                ..
            } => {
                if over_host {
                    self.armed[button.index()] = true;
                }
            }
            PointerEvent::Up {
                button,
                over_host,
                ..
            } => {
                let index = button.index();
                if self.armed[index] {
                    self.armed[index] = false;
                    if over_host {
                        effects.push(GestureEffect::Emit(button.gesture()));
                    }
                }
            }
        }
        effects
    }
}

/// Accumulates raw wheel deltas into notches (E1): one `wheel-up` /
/// `wheel-down` gesture per `WHEEL_DELTA` (120) units. Partial scrolls in one
/// direction carry over; reversing direction starts a fresh count.
#[derive(Debug, Default)]
pub(super) struct WheelAccumulator {
    up: i32,
    down: i32,
}

impl WheelAccumulator {
    pub(super) fn reset(&mut self) {
        self.up = 0;
        self.down = 0;
    }

    /// Feeds one raw delta (positive = wheel up / away from the user) and
    /// returns the gesture ids that completed a notch.
    pub(super) fn push(&mut self, delta: i32) -> Vec<&'static str> {
        let mut out = Vec::new();
        if delta > 0 {
            self.up += delta;
            self.down = 0;
            while self.up >= WHEEL_DELTA {
                self.up -= WHEEL_DELTA;
                out.push("wheel-up");
            }
        } else if delta < 0 {
            self.down += -delta;
            self.up = 0;
            while self.down >= WHEEL_DELTA {
                self.down -= WHEEL_DELTA;
                out.push("wheel-down");
            }
        }
        out
    }
}
