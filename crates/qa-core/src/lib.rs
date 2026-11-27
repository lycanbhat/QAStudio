//! QA Studio core.
//!
//! Phase 1 scope: supervising the Node sidecar (spawn, handshake, health checks,
//! restart with backoff), a typed JSON-RPC client, and screencast frame flow control.

pub mod error;
pub mod frames;
pub mod health;
pub mod rpc_client;
pub mod sidecar;

pub use error::CoreError;
pub use frames::{Frame, FrameFlow, Sink, pump};
pub use sidecar::{CoreEvent, Sidecar, SidecarConfig, SidecarStatus, StatusInfo};
