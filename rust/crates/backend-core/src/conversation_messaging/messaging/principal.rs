//! Who a principal is, as one vocabulary for the whole boundary.
//!
//! Human and agent are two kinds of ONE principal model, not a local alphabet
//! belonging to whoever happens to ask. The same two names answer for a direct
//! pair's endpoint, for the write gate's participation question, for what a body
//! addressed and for a mention copy's recipient — so the type and the grammar live
//! here rather than inside any one of those consumers.

use crate::identity_access::user_identity::is_addressable_participant_name;

/// Which namespace names a principal. One vocabulary, because "which table
/// answers for this name" is the same question whether it is asked of a direct
/// pair's endpoint or of something a message addressed.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum PrincipalKind {
    Human,
    Agent,
}

/// A participant name in the shared addressing grammar.
///
/// It exists as a type because a handle is interpolated into server-authored prose
/// that addresses people: raw text there could close a destination, open another
/// path segment, or start a new line. Anything outside the grammar is not a name
/// this system holds, so it is refused rather than escaped.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct ParticipantHandle(String);

impl ParticipantHandle {
    pub fn parse(raw: impl Into<String>) -> Result<Self, InvalidHandle> {
        let raw = raw.into();
        if !is_addressable_participant_name(&raw) {
            return Err(InvalidHandle);
        }
        Ok(Self(raw))
    }

    pub fn parse_for_kind(raw: &str, kind: PrincipalKind) -> Result<Self, InvalidHandle> {
        if kind == PrincipalKind::Agent && !raw.is_ascii() {
            return Err(InvalidHandle);
        }
        Self::parse(raw)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("handle is outside the grammar every stored name obeys")]
pub struct InvalidHandle;
