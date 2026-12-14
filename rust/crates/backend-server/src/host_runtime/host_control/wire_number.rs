//! JavaScript-safe integer admission for host-control wire numbers.

use ateam_backend_core::foundation::wire_number::JsSafeInteger;

pub(crate) fn js_safe_integer(value: i64) -> bool {
    JsSafeInteger::new(value).is_ok()
}
