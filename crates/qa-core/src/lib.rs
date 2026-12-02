//! QA Studio core.
//!
//! Phase 1 scope: supervising the Node sidecar (spawn, handshake, health checks,
//! restart with backoff), a typed JSON-RPC client, and screencast frame flow control.

pub mod bugs;
pub mod data;
pub mod env;
pub mod error;
pub mod flows;
pub mod frames;
pub mod har;
pub mod health;
pub mod manage;
pub mod manual;
pub mod model;
pub mod notify;
pub mod process;
pub mod project;
pub mod reports;
pub mod rpc_client;
pub mod runner;
pub mod schedule;
pub mod secrets;
pub mod sheets;
pub mod sidecar;
pub mod store;
pub mod testdoc;
pub mod testrail;
pub mod trace;
pub mod vars;
pub mod visual;

pub use error::CoreError;
pub use frames::{Frame, FrameFlow, Sink, pump};
pub use sidecar::{CoreEvent, Sidecar, SidecarConfig, SidecarStatus, StatusInfo};
