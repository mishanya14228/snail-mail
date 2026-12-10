/// Tells macOS that Snail does user-visible work in the background, so App Nap does not
/// throttle its timers while the window is hidden. Idle system sleep stays allowed.
#[cfg(target_os = "macos")]
pub fn keep_awake_for_sync() {
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    let reason = NSString::from_str("Syncing mail and calendars, delivering reminders");
    let activity = NSProcessInfo::processInfo()
        .beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, &reason);
    // The activity lasts as long as this object lives: keep it for the life of the process.
    std::mem::forget(activity);
}

#[cfg(not(target_os = "macos"))]
pub fn keep_awake_for_sync() {}
