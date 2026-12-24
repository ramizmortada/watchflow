//! Built-in video player: mpv process management and IPC.
//!
//! Step A2: locating the bundled mpv binary and probing its version. Later
//! steps add the IPC channel (A3), the player window (A4) and video embedding (A5).

mod attach;
mod external;
mod gesture;
mod host_window;
mod ipc;
mod platform;
mod pointer;
mod probe;
mod seek_thumbs;
mod session;
mod snapshot;

#[cfg(windows)]
mod drop_target;

#[allow(unused_imports)]
pub use attach::{
    apply_player_speed, apply_player_subtitle_style, attach_player_window, saved_player_prefs,
};
#[allow(unused_imports)]
pub use external::{detect_video_players, spawn_player_with_optional_sub, DetectedPlayer};
#[allow(unused_imports)]
pub use host_window::HostWindow;
#[allow(unused_imports)]
pub use ipc::{build_idle_args, MpvProcess};
#[allow(unused_imports)]
pub use platform::set_chrome_hwnds;
#[allow(unused_imports)]
pub use pointer::{set_cursor_autohide, set_overlay_regions, OverlayRegion};
#[allow(unused_imports)]
pub use probe::{
    build_spawn_args, dev_mpv_path, mpv_version, probe, resolve_mpv, sidecar_file_name, MpvSource,
    PlayerProbe,
};
pub use seek_thumbs::{get_seek_thumbnail, shutdown_thumb_worker};
#[allow(unused_imports)]
pub use session::{
    apply_subtitle_style, attach_session, crashed_snapshot, current_snapshot, ensure_idle_session,
    is_attached, list_system_fonts, load_file, send_session_command, set_video_rect,
    shutdown_session, subtitle_style_commands, CRASH_ERROR,
};
#[allow(unused_imports)]
pub use snapshot::{
    apply_event, apply_property, is_stream_url, playable_file_key, resolve_load_target,
    title_for_source, PlayerSnapshot,
};

#[cfg(test)]
mod tests;
