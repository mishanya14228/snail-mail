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

/// Lets Snail's notifications appear as banners, with their sound, while Snail is the active app.
///
/// The notification backend (mac-notification-sys) installs an NSUserNotificationCenter delegate
/// that does not answer `shouldPresentNotification:`, and without it macOS files the
/// notifications of the frontmost app straight into Notification Center, silently. That hid
/// the Settings test and any mail arriving while the window was in front.
#[cfg(target_os = "macos")]
pub fn present_notifications_while_active() {
    use std::ffi::CString;

    use objc2::encode::Encode;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{ffi, sel};

    extern "C-unwind" fn should_present(
        _this: *mut AnyObject,
        _cmd: Sel,
        _center: *mut AnyObject,
        _notification: *mut AnyObject,
    ) -> Bool {
        Bool::YES
    }

    let Some(class) = AnyClass::get(c"NotificationCenterDelegate") else {
        tracing::warn!("notification delegate class not found; banners stay hidden while Snail is in front");
        return;
    };
    let Ok(types) = CString::new(format!("{}@:@@", Bool::ENCODING)) else { return };
    let added = unsafe {
        // SAFETY: the signature matches the selector's (BOOL, self, _cmd, two objects), and the
        // runtime only stores the pointer; the class is not otherwise mutated.
        let imp: Imp = std::mem::transmute(
            should_present as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject) -> Bool,
        );
        ffi::class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            sel!(userNotificationCenter:shouldPresentNotification:),
            imp,
            types.as_ptr(),
        )
    };
    if !added.as_bool() {
        tracing::debug!("notification delegate already decides presentation");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn present_notifications_while_active() {}
