//! Deferred log records (docs/design/device-log.md "Deferred records"): the ONE decoder.
//!
//! A player logs a line as a record — its printf format string's offset into the image's
//! read-only data plus the raw arguments — and every reader turns records back into text
//! through this crate: the device itself (`LOG TEXT`, get_device_log TEXT; through
//! firmware/player_app/deflog_ffi.rs), the host tools and rigs (tools/logstrings.py, ctypes
//! over `abi/`), Go (go/, cgo over `abi/`) and the app and agent (web/src/net/logRecords.ts,
//! the same C ABI built for wasm32). The encoder stays C++ (it walks a `va_list`:
//! firmware/player_app/deflog.h, which specifies the record layout).
//!
//! The core is `no_std` and allocation-free: varints and the record header ([`wire`]), the
//! printf renderer with C's exact semantics ([`printf`]; floats are formatted from their
//! exact decimal expansion, so ties round half-even as C's printf does), CRC-8 / CRC-32
//! and the build id ([`crc`]) and the serial framing ([`frame`]).
//!
//! The `std` feature adds string tables (an ELF's read-only data, `.logstrings` files:
//! [`table`]) and the streaming serial decoder ([`decoder`]): frames among plain text,
//! the board's build line, `LOGSTR` answers and the questions that ask for them.
#![no_std]

#[cfg(feature = "std")]
extern crate std;

pub mod crc;
mod float;
pub mod frame;
pub mod printf;
pub mod wire;

#[cfg(feature = "std")]
pub mod decoder;
#[cfg(feature = "std")]
pub mod table;

pub use crc::{crc32, crc8, BuildId};
pub use printf::{render, render_text, Error, Image, Sink, SliceSink, Strings};
