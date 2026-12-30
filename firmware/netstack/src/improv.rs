//! Improv Wi-Fi (BLE) provisioning protocol — the RPC codec + provisioning state
//! machine, independent of the GATT transport. A central writes RPC commands to
//! the RPC-command characteristic; we parse them here, drive the state, and emit
//! current-state / RPC-result / error payloads for the notify characteristics.
//!
//! Everything is bounded and `no_std`: SSID/passphrase are copied into fixed
//! buffers, a malformed/oversize/bad-checksum packet yields an error state rather
//! than an out-of-bounds access. See <https://www.improv-wifi.com/ble/>.

use crate::rx::Buf;

/// Improv service + characteristic 128-bit UUIDs (little-endian byte order as they
/// appear on-air). Base: `00467768-6228-2272-4663-2774782680XX`.
pub const IMPROV_SVC_UUID: [u8; 16] = uuid128(0x00);
pub const IMPROV_CHAR_CURRENT_STATE: [u8; 16] = uuid128(0x01);
pub const IMPROV_CHAR_ERROR_STATE: [u8; 16] = uuid128(0x02);
pub const IMPROV_CHAR_RPC_COMMAND: [u8; 16] = uuid128(0x03);
pub const IMPROV_CHAR_RPC_RESULT: [u8; 16] = uuid128(0x04);
pub const IMPROV_CHAR_CAPABILITIES: [u8; 16] = uuid128(0x05);

/// Build an Improv 128-bit UUID (last byte `n`) in on-air little-endian order.
const fn uuid128(n: u8) -> [u8; 16] {
    // 00467768-6228-2272-4663-2774782680{n} reversed to LE.
    [
        n, 0x80, 0x26, 0x78, 0x74, 0x27, 0x63, 0x46, 0x72, 0x22, 0x28, 0x62, 0x68, 0x77, 0x46, 0x00,
    ]
}

/// Player-protocol transport service (a SECOND GATT service alongside Improv):
/// RX (app->device write) + TX (device->app notify) carry the full ledmapper.v1
/// protocol over BLE for fully-offline configuration. Must match improv_ble.cpp
/// (vendor) and web/src/net/bleTransport.ts: 9f5b000X-8a2e-4c1d-9b3a-1f0e2d3c4b5a.
pub const PLAYER_SVC_UUID: [u8; 16] = player_uuid128(0x00);
pub const PLAYER_RX_UUID: [u8; 16] = player_uuid128(0x01); // app -> device (write)
pub const PLAYER_TX_UUID: [u8; 16] = player_uuid128(0x02); // device -> app (notify)
/// Flow control for write-without-response uploads (read + notify): the device's count
/// of RX writes consumed, how many may be in flight, and the ATT MTU (ble_ffi.rs
/// player_credit_value). An app that finds it streams RX writes without response.
pub const PLAYER_CREDIT_UUID: [u8; 16] = player_uuid128(0x03);

/// Build a player-transport 128-bit UUID (the `9f5b00{sub}` byte varies) in
/// on-air little-endian order: 9f5b00{sub}-8a2e-4c1d-9b3a-1f0e2d3c4b5a reversed.
const fn player_uuid128(sub: u8) -> [u8; 16] {
    [
        0x5a, 0x4b, 0x3c, 0x2d, 0x0e, 0x1f, 0x3a, 0x9b, 0x1d, 0x4c, 0x2e, 0x8a, sub, 0x00, 0x5b,
        0x9f,
    ]
}

/// Current-state characteristic values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum State {
    /// Awaiting activation/authorization (we auto-authorize: not used as a gate).
    AuthorizationRequired = 0x01,
    Authorized = 0x02,
    Provisioning = 0x03,
    Provisioned = 0x04,
}

/// Error-state characteristic values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ErrorState {
    None = 0x00,
    InvalidRpcPacket = 0x01,
    UnknownRpcCommand = 0x02,
    UnableToConnect = 0x03,
    NotAuthorized = 0x04,
}

/// Splanc's reason byte after `UnableToConnect` in the error-state value: `[0x03, reason]`.
/// Improv clients read the error code from byte 0 (the app, the HITL harness, ESPHome's
/// clients), so they all keep seeing a standard "unable to connect"; the Splanc app also
/// reads byte 1 to say WHY (firmware/player_app/improv_codec.h, web/src/net/improv.ts).
pub mod join_failure {
    /// No detail (a 1-byte error value, as before).
    pub const NONE: u8 = 0x00;
    /// The SSID isn't on the air where the board can hear it.
    pub const NOT_FOUND: u8 = 0x01;
    /// The AP rejected the password (4-way M2 refused).
    pub const PASSWORD_REJECTED: u8 = 0x02;
    /// The password was rejected and the board is going back to its previous network.
    pub const PASSWORD_REJECTED_FELL_BACK: u8 = 0x03;
}

/// The error-state characteristic value: 1 byte, or 2 with Splanc's reason byte.
pub struct ErrorValue {
    b: [u8; 2],
    n: u8,
}

impl ErrorValue {
    pub fn as_slice(&self) -> &[u8] {
        &self.b[..self.n as usize]
    }
}

/// RPC command identifiers (first byte of an RPC packet).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Command {
    SendWifi = 0x01,
    Identify = 0x02,
    GetCurrentState = 0x03,
    GetDeviceInfo = 0x04,
    ScanWifi = 0x05,
}

impl Command {
    fn from_u8(v: u8) -> Option<Command> {
        match v {
            0x01 => Some(Command::SendWifi),
            0x02 => Some(Command::Identify),
            0x03 => Some(Command::GetCurrentState),
            0x04 => Some(Command::GetDeviceInfo),
            0x05 => Some(Command::ScanWifi),
            _ => None,
        }
    }
}

pub const MAX_SSID: usize = 32;
pub const MAX_PASS: usize = 64;

/// Wi-Fi credentials extracted from a SendWifi RPC.
pub struct Credentials {
    pub ssid: Buf<MAX_SSID>,
    pub pass: Buf<MAX_PASS>,
}

/// What the caller (firmware) must act on after feeding an RPC packet.
pub enum Action {
    /// Nothing to do beyond the state/error updates already applied.
    None,
    /// Central requested identify (e.g. blink an LED).
    Identify,
    /// Central sent Wi-Fi credentials: connect, then call
    /// [`Improv::provisioning_result`] with the outcome.
    Provision(Credentials),
}

/// The Improv provisioning state machine + RPC codec.
pub struct Improv {
    pub state: State,
    pub error: ErrorState,
    /// Splanc join-failure reason sent after `UnableToConnect` ([`join_failure`]; 0 = none).
    pub error_detail: u8,
    /// The last RPC result payload to expose on the RPC-result characteristic.
    result: Buf<64>,
    /// 1 = supports identify (bit0 of the capabilities characteristic).
    capabilities: u8,
}

impl Improv {
    pub const fn new() -> Self {
        Improv {
            state: State::Authorized, // no user-authorization gate
            error: ErrorState::None,
            error_detail: join_failure::NONE,
            result: Buf::new(),
            // Identify is supported: the player blinks every output (D-259).
            capabilities: 0x01,
        }
    }

    /// Capabilities characteristic value (1 byte).
    pub fn capabilities(&self) -> [u8; 1] {
        [self.capabilities]
    }
    /// Current-state characteristic value (1 byte).
    pub fn current_state(&self) -> [u8; 1] {
        [self.state as u8]
    }
    /// Error-state characteristic value: the Improv error code, plus Splanc's reason byte
    /// after an `UnableToConnect` that carries one.
    pub fn error_state(&self) -> ErrorValue {
        let two = self.error == ErrorState::UnableToConnect && self.error_detail != join_failure::NONE;
        ErrorValue { b: [self.error as u8, self.error_detail], n: if two { 2 } else { 1 } }
    }
    /// RPC-result characteristic value.
    pub fn rpc_result(&self) -> &[u8] {
        self.result.as_slice()
    }

    /// Feed a write to the RPC-command characteristic. Validates framing +
    /// checksum, updates state/error, and returns the [`Action`] the firmware
    /// must take. A bad packet sets `error = InvalidRpcPacket` and returns
    /// `Action::None`.
    pub fn on_rpc(&mut self, pkt: &[u8]) -> Action {
        self.error = ErrorState::None;
        self.error_detail = join_failure::NONE;
        // Framing: [command][data_len][data..data_len][checksum].
        if pkt.len() < 3 {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        }
        let data_len = pkt[1] as usize;
        // The packet is [command][data_len][data..][checksum] = data_len + 3 bytes. Accept a
        // LONGER write (>=) and read the checksum at the FRAMED position, not pkt[len-1]: some
        // ATT stacks pad the write value, and requiring an exact length (or checksumming to the
        // last byte) rejected an otherwise-valid SendWifi — an intermittent provisioning
        // "invalid_rpc" on marginal links. A genuinely short/corrupt packet still fails.
        let checksum_idx = data_len + 2;
        if pkt.len() < data_len + 3 {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        }
        // Checksum = sum of the command + length + data bytes, low 8 bits.
        let sum = pkt[..checksum_idx].iter().fold(0u8, |a, &b| a.wrapping_add(b));
        if sum != pkt[checksum_idx] {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        }
        let data = &pkt[2..2 + data_len];
        match Command::from_u8(pkt[0]) {
            Some(Command::SendWifi) => self.on_send_wifi(data),
            Some(Command::Identify) => Action::Identify,
            Some(Command::GetCurrentState) => Action::None,
            Some(Command::GetDeviceInfo) => Action::None,
            Some(Command::ScanWifi) => Action::None,
            None => {
                self.error = ErrorState::UnknownRpcCommand;
                Action::None
            }
        }
    }

    /// Parse a SendWifi payload: `[ssid_len][ssid][pass_len][pass]`.
    fn on_send_wifi(&mut self, data: &[u8]) -> Action {
        let mut creds = Credentials { ssid: Buf::new(), pass: Buf::new() };
        let Some((ssid, rest)) = take_lv(data) else {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        };
        let Some((pass, _)) = take_lv(rest) else {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        };
        if ssid.len() > MAX_SSID || pass.len() > MAX_PASS || creds.ssid.extend(ssid).is_err()
            || creds.pass.extend(pass).is_err()
        {
            self.error = ErrorState::InvalidRpcPacket;
            return Action::None;
        }
        self.state = State::Provisioning;
        // A new SendWifi starts a new join: drop the previous join's result (its redirect
        // URL) and any earlier error. Left in place, the stale result was notified with this
        // write's state change and a central took it as "joined" — e.g. an Improv to a
        // network that isn't on the air reported success with the OLD network's URL.
        self.result.clear();
        self.error = ErrorState::None;
        Action::Provision(creds)
    }

    /// Report the outcome of a provisioning attempt. On success, `redirect_urls`
    /// (each `&str`) are packed into the SendWifi RPC result; on failure the state
    /// reverts to Authorized with `error = UnableToConnect`.
    pub fn provisioning_result(&mut self, ok: bool, redirect_urls: &[&str]) {
        self.provisioning_result_detail(ok, join_failure::NONE, redirect_urls);
    }

    /// Not taken at all, whatever the network: back to Authorized with `NotAuthorized`.
    pub fn refuse(&mut self) {
        self.provisioning_result(false, &[]);
        self.error = ErrorState::NotAuthorized;
    }

    /// [`Self::provisioning_result`] with a [`join_failure`] reason for a failed join.
    pub fn provisioning_result_detail(&mut self, ok: bool, detail: u8, redirect_urls: &[&str]) {
        self.result.clear();
        self.error_detail = if ok { join_failure::NONE } else { detail };
        if !ok {
            self.state = State::Authorized;
            self.error = ErrorState::UnableToConnect;
            return;
        }
        self.state = State::Provisioned;
        self.error = ErrorState::None;
        // RPC result: [command=SendWifi][data_len][ (len,str).. ][checksum].
        let mut body: Buf<48> = Buf::new();
        for url in redirect_urls {
            let b = url.as_bytes();
            if body.extend(&[b.len() as u8]).is_err() || body.extend(b).is_err() {
                return;
            }
        }
        let _ = self.result.extend(&[Command::SendWifi as u8, body.len() as u8]);
        let _ = self.result.extend(body.as_slice());
        let sum = self.result.as_slice().iter().fold(0u8, |a, &b| a.wrapping_add(b));
        let _ = self.result.extend(&[sum]);
    }
}

impl Default for Improv {
    fn default() -> Self {
        Self::new()
    }
}

// --- GATT binding: the Improv service exposed over the GATT database ----------

use crate::gatt::{
    GattDb, Uuid, GATT_RSP_MAX, PROP_NOTIFY, PROP_READ, PROP_WRITE, PROP_WRITE_NO_RSP,
};

/// What the firmware should do after feeding an ATT op to [`ImprovService`].
pub struct ImprovOutcome {
    /// ATT response length written to `out` (0 = no response, e.g. write-command).
    pub resp_len: usize,
    /// A provisioning action to perform (connect Wi-Fi / identify), if any.
    pub action: Action,
    /// Characteristic value handles whose values changed and should be notified
    /// (current-state, error-state, rpc-result), terminated by 0.
    pub notify: [u16; 3],
}

/// The Improv service bound onto a GATT database: owns the attribute layout, keeps
/// the characteristic values in sync with the [`Improv`] state machine, and routes
/// ATT writes on the RPC-command characteristic through it.
pub struct ImprovService {
    pub db: GattDb<32>,
    pub improv: Improv,
    h_device_name: u16,
    h_current: u16,
    h_error: u16,
    h_rpc_cmd: u16,
    h_rpc_result: u16,
    h_player_rx: u16,
    h_player_tx: u16,
    h_player_credit: u16,
}

/// Fallback GAP Device Name until the firmware calls `set_device_name` with the
/// live NVS name. A central that connects before the name is applied still reads
/// something sane rather than an empty value.
const DEFAULT_DEVICE_NAME: &[u8] = b"splanc-device";

impl ImprovService {
    /// A service with no attributes yet (call [`ImprovService::reset`] to build
    /// it). `const`, so a static can hold one without a stack temporary.
    pub const fn empty() -> Self {
        ImprovService {
            db: GattDb::new(),
            improv: Improv::new(),
            h_device_name: 0,
            h_current: 0,
            h_error: 0,
            h_rpc_cmd: 0,
            h_rpc_result: 0,
            h_player_rx: 0,
            h_player_tx: 0,
            h_player_credit: 0,
        }
    }

    pub fn new() -> Self {
        let mut svc = Self::empty();
        svc.reset();
        svc
    }

    /// Write the [`ImprovService::empty`] state into possibly-uninitialized
    /// storage at `p` (then [`ImprovService::reset`] it as usual). For a static
    /// kept in zeroed `.bss` storage: a const `empty()` initializer has non-zero
    /// bytes (the GATT table's `None` niches, `State::Authorized`, ...) and would
    /// put the ~4 KiB service in `.data`, which the image also carries in flash.
    ///
    /// # Safety
    /// `p` must be valid for writes and suitably aligned; any previous value is
    /// overwritten without being dropped.
    pub unsafe fn init_in_place(p: *mut Self) {
        use core::ptr::addr_of_mut;
        GattDb::init_in_place(addr_of_mut!((*p).db));
        addr_of_mut!((*p).improv).write(Improv::new());
        addr_of_mut!((*p).h_device_name).write(0);
        addr_of_mut!((*p).h_current).write(0);
        addr_of_mut!((*p).h_error).write(0);
        addr_of_mut!((*p).h_rpc_cmd).write(0);
        addr_of_mut!((*p).h_rpc_result).write(0);
        addr_of_mut!((*p).h_player_rx).write(0);
        addr_of_mut!((*p).h_player_tx).write(0);
        addr_of_mut!((*p).h_player_credit).write(0);
    }

    /// Rebuild the service IN PLACE: a fresh Improv state machine and GATT table
    /// (the firmware resets it on every new central connection). Building into
    /// `self` rather than returning a new value keeps the ~4 KiB table off the BLE
    /// HCI handler's stack.
    pub fn reset(&mut self) {
        self.improv = Improv::new();
        self.db.clear();
        let improv = &self.improv;
        let db = &mut self.db;
        // Generic Access Profile service (0x1800) with the Device Name (0x2A00)
        // characteristic. This exposes the board's name over GATT, readable after a
        // plain connect — INDEPENDENT of the scan-response Complete-Local-Name, whose
        // SCAN_RSP TX reply window BLE/WiFi coex starves on a busy unprovisioned board
        // (the name then never reaches a scanning iOS central, which surfaces the board
        // UNNAMED). iOS/CoreBluetooth also reads 0x2A00 on connect to populate
        // `CBPeripheral.name`, so a connect-and-read fallback resolves the name here.
        let _ = db.add_primary_service(Uuid::U16(0x1800));
        let h_device_name = db
            .add_characteristic(Uuid::U16(0x2A00), PROP_READ, DEFAULT_DEVICE_NAME)
            .unwrap_or(0);
        // Standard GATT Service (0x1801) with the feature characteristics a central
        // probes during robust-caching setup: Server (0x2B3A) + Client (0x2B29)
        // Supported Features. Without a GATT service, BlueZ's probe gets Attribute
        // Not Found and stops before characteristic discovery.
        let _ = db.add_primary_service(Uuid::U16(0x1801));
        let _ = db.add_characteristic(Uuid::U16(0x2B3A), PROP_READ, &[0x00]);
        let _ = db.add_characteristic(Uuid::U16(0x2B29), PROP_READ | PROP_WRITE, &[0x00]);
        let _ = db.add_primary_service(Uuid::U128(IMPROV_SVC_UUID));
        // Order per spec; each value handle is used by the central after discovery.
        let h_current = db
            .add_characteristic(Uuid::U128(IMPROV_CHAR_CURRENT_STATE), PROP_READ | PROP_NOTIFY, &improv.current_state())
            .unwrap_or(0);
        let h_error = db
            .add_characteristic(Uuid::U128(IMPROV_CHAR_ERROR_STATE), PROP_READ | PROP_NOTIFY, improv.error_state().as_slice())
            .unwrap_or(0);
        let h_rpc_cmd = db
            .add_characteristic(Uuid::U128(IMPROV_CHAR_RPC_COMMAND), PROP_WRITE | PROP_WRITE_NO_RSP, &[])
            .unwrap_or(0);
        let h_rpc_result = db
            .add_characteristic(Uuid::U128(IMPROV_CHAR_RPC_RESULT), PROP_READ | PROP_NOTIFY, &[])
            .unwrap_or(0);
        let _ = db.add_characteristic(Uuid::U128(IMPROV_CHAR_CAPABILITIES), PROP_READ, &improv.capabilities());
        // Player-transport service: RX (write, app->device) + TX (notify,
        // device->app). Discovered by the app after connecting (it filters the
        // scan on the Improv service, then uses this one) — no advertising change.
        // Writes to RX and notifies on TX are handled specially in ble_ffi (they
        // stream length-prefixed frames far larger than an attribute value), so the
        // db here only carries the declarations for discovery.
        let _ = db.add_primary_service(Uuid::U128(PLAYER_SVC_UUID));
        let h_player_rx = db
            .add_characteristic(Uuid::U128(PLAYER_RX_UUID), PROP_WRITE | PROP_WRITE_NO_RSP, &[])
            .unwrap_or(0);
        let h_player_tx = db
            .add_characteristic(Uuid::U128(PLAYER_TX_UUID), PROP_READ | PROP_NOTIFY, &[])
            .unwrap_or(0);
        // Read + notify; ble_ffi answers its reads and builds its notifications live.
        let h_player_credit = db
            .add_characteristic(Uuid::U128(PLAYER_CREDIT_UUID), PROP_READ | PROP_NOTIFY, &[0; 8])
            .unwrap_or(0);
        self.h_device_name = h_device_name;
        self.h_current = h_current;
        self.h_error = h_error;
        self.h_rpc_cmd = h_rpc_cmd;
        self.h_rpc_result = h_rpc_result;
        self.h_player_rx = h_player_rx;
        self.h_player_tx = h_player_tx;
        self.h_player_credit = h_player_credit;
    }

    /// Set the GAP Device Name (0x2A00) value so a central reading it over GATT
    /// gets the board's live name. The firmware calls this with the current NVS
    /// device name (the same name it puts in the scan response), and re-applies it
    /// whenever the service is rebuilt on a fresh connection.
    pub fn set_device_name(&mut self, name: &[u8]) {
        if !name.is_empty() {
            self.db.set_value(self.h_device_name, name);
        }
    }

    /// Value handle of the GAP Device Name (0x2A00) characteristic.
    pub fn device_name_handle(&self) -> u16 {
        self.h_device_name
    }

    /// Copy the current Improv state into the characteristic values.
    fn sync(&mut self) {
        self.db.set_value(self.h_current, &self.improv.current_state());
        self.db.set_value(self.h_error, self.improv.error_state().as_slice());
        self.db.set_value(self.h_rpc_result, self.improv.rpc_result());
    }

    /// Handle an ATT op. Writes to the RPC-command characteristic drive the Improv
    /// state machine; everything else is a plain GATT read/discovery. Returns the
    /// response length, any provisioning [`Action`], and the changed value handles.
    pub fn handle_att(&mut self, opcode: u8, params: &[u8], out: &mut Buf<GATT_RSP_MAX>) -> ImprovOutcome {
        const ATT_WRITE_REQ: u8 = 0x12;
        const ATT_WRITE_CMD: u8 = 0x52;
        let is_rpc_write = (opcode == ATT_WRITE_REQ || opcode == ATT_WRITE_CMD)
            && params.len() >= 2
            && u16::from_le_bytes([params[0], params[1]]) == self.h_rpc_cmd;
        if is_rpc_write {
            let action = self.improv.on_rpc(&params[2..]);
            self.sync();
            let resp_len = self.db.handle_att(opcode, params, out); // records value + ACKs
            // Notify the RPC-result characteristic ONLY when it actually carries a result. A
            // SendWifi write leaves it empty (the result — the redirect URL — is produced later
            // by finish_provisioning), and an empty Handle-Value-Notification on it still reaches
            // the central: the provisioner treats ANY rpc-result notification as "join done" and
            // completes early with no URL (state 3), never seeing the real redirect. Gate it.
            let rpc_h = if self.improv.rpc_result().is_empty() { 0 } else { self.h_rpc_result };
            return ImprovOutcome {
                resp_len,
                action,
                notify: [self.h_current, self.h_error, rpc_h],
            };
        }
        let resp_len = self.db.handle_att(opcode, params, out);
        ImprovOutcome { resp_len, action: Action::None, notify: [0, 0, 0] }
    }

    /// After a provisioning attempt completes, update state + values (call before
    /// notifying the changed handles).
    pub fn finish_provisioning(&mut self, ok: bool, redirect_urls: &[&str]) {
        self.finish_provisioning_detail(ok, join_failure::NONE, redirect_urls);
    }

    /// [`Self::finish_provisioning`] with a [`join_failure`] reason for a failed join.
    pub fn finish_provisioning_detail(&mut self, ok: bool, detail: u8, redirect_urls: &[&str]) {
        self.improv.provisioning_result_detail(ok, detail, redirect_urls);
        self.sync();
    }

    /// The device won't take these Wi-Fi details at all: `NotAuthorized`, not a failed join.
    pub fn refuse_provisioning(&mut self) {
        self.improv.refuse();
        self.sync();
    }

    /// Value handle of the RPC-command characteristic (Improv provisioning writes).
    pub fn rpc_command_handle(&self) -> u16 {
        self.h_rpc_cmd
    }

    /// Value handle of the player-transport RX characteristic (app->device write).
    pub fn player_rx_handle(&self) -> u16 {
        self.h_player_rx
    }
    /// Value handle of the player-transport TX characteristic (device->app notify).
    pub fn player_tx_handle(&self) -> u16 {
        self.h_player_tx
    }

    /// Value handle of the player-transport flow-control characteristic (read + notify).
    pub fn player_credit_handle(&self) -> u16 {
        self.h_player_credit
    }

    /// Value handles for the notify characteristics.
    pub fn current_state_handle(&self) -> u16 {
        self.h_current
    }
    pub fn error_state_handle(&self) -> u16 {
        self.h_error
    }
    pub fn rpc_result_handle(&self) -> u16 {
        self.h_rpc_result
    }
}

impl Default for ImprovService {
    fn default() -> Self {
        Self::new()
    }
}

/// Split a length-prefixed value off the front: `[len][bytes..len]` -> (bytes, rest).
fn take_lv(data: &[u8]) -> Option<(&[u8], &[u8])> {
    let len = *data.first()? as usize;
    if data.len() < 1 + len {
        return None;
    }
    Some((&data[1..1 + len], &data[1 + len..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a valid RPC packet [cmd][len][data][checksum].
    fn rpc(cmd: u8, data: &[u8]) -> Buf<128> {
        let mut b: Buf<128> = Buf::new();
        b.extend(&[cmd, data.len() as u8]).unwrap();
        b.extend(data).unwrap();
        let sum = b.as_slice().iter().fold(0u8, |a, &x| a.wrapping_add(x));
        b.extend(&[sum]).unwrap();
        b
    }

    #[test]
    fn uuids_are_improv_base() {
        // Full on-air LE bytes of 00467768-6228-2272-4663-277478268000.
        assert_eq!(
            IMPROV_SVC_UUID,
            [
                0x00, 0x80, 0x26, 0x78, 0x74, 0x27, 0x63, 0x46, 0x72, 0x22, 0x28, 0x62, 0x68, 0x77,
                0x46, 0x00
            ]
        );
        // Only the last string byte (on-air index 0) varies per characteristic.
        assert_eq!(IMPROV_CHAR_RPC_COMMAND[0], 0x03);
        assert_eq!(IMPROV_CHAR_CAPABILITIES[0], 0x05);
        assert_eq!(IMPROV_CHAR_RPC_COMMAND[1..], IMPROV_SVC_UUID[1..]);
    }

    #[test]
    fn send_wifi_extracts_credentials_and_provisions() {
        let mut im = Improv::new();
        // data = [ssid_len]"net"[pass_len]"secret"
        let mut data: Buf<64> = Buf::new();
        data.extend(&[3]).unwrap();
        data.extend(b"net").unwrap();
        data.extend(&[6]).unwrap();
        data.extend(b"secret").unwrap();
        let pkt = rpc(Command::SendWifi as u8, data.as_slice());
        match im.on_rpc(pkt.as_slice()) {
            Action::Provision(c) => {
                assert_eq!(c.ssid.as_slice(), b"net");
                assert_eq!(c.pass.as_slice(), b"secret");
            }
            _ => panic!("expected Provision"),
        }
        assert_eq!(im.state, State::Provisioning);
        assert_eq!(im.error, ErrorState::None);

        im.provisioning_result(true, &["http://192.168.1.5"]);
        assert_eq!(im.state, State::Provisioned);
        // result parses back: cmd=SendWifi, one url.
        let r = im.rpc_result();
        assert_eq!(r[0], Command::SendWifi as u8);
        let sum = r[..r.len() - 1].iter().fold(0u8, |a, &b| a.wrapping_add(b));
        assert_eq!(sum, r[r.len() - 1]); // checksum valid
    }

    #[test]
    fn a_new_send_wifi_drops_the_previous_result_and_error() {
        let mut im = Improv::new();
        let mut data: Buf<64> = Buf::new();
        data.extend(&[3]).unwrap();
        data.extend(b"net").unwrap();
        data.extend(&[6]).unwrap();
        data.extend(b"secret").unwrap();
        let pkt = rpc(Command::SendWifi as u8, data.as_slice());
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::Provision(_)));
        im.provisioning_result(true, &["http://192.168.1.5"]);
        assert!(!im.rpc_result().is_empty());
        // Re-provision: the old redirect must not be readable/notified as this join's.
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::Provision(_)));
        assert!(im.rpc_result().is_empty());
        assert_eq!(im.state, State::Provisioning);
        // A failed join, then a retry: the error is cleared by the new attempt.
        im.provisioning_result(false, &[]);
        assert_eq!(im.error, ErrorState::UnableToConnect);
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::Provision(_)));
        assert_eq!(im.error, ErrorState::None);
    }

    #[test]
    fn bad_checksum_sets_invalid_error() {
        let mut im = Improv::new();
        let mut pkt = rpc(Command::Identify as u8, &[]);
        let n = pkt.len();
        pkt.as_mut_slice()[n - 1] ^= 0xff; // corrupt checksum
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::None));
        assert_eq!(im.error, ErrorState::InvalidRpcPacket);
    }

    #[test]
    fn unknown_command_sets_error() {
        let mut im = Improv::new();
        let pkt = rpc(0x7f, &[]);
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::None));
        assert_eq!(im.error, ErrorState::UnknownRpcCommand);
    }

    #[test]
    fn identify_returns_action() {
        let mut im = Improv::new();
        let pkt = rpc(Command::Identify as u8, &[]);
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::Identify));
    }

    #[test]
    fn oversize_length_field_is_rejected() {
        let mut im = Improv::new();
        // Claims data_len 200 but packet is short -> InvalidRpcPacket, no OOB.
        let pkt = [Command::SendWifi as u8, 200, 0x00];
        assert!(matches!(im.on_rpc(&pkt), Action::None));
        assert_eq!(im.error, ErrorState::InvalidRpcPacket);
    }

    #[test]
    fn failed_join_carries_the_splanc_reason_byte() {
        let mut im = Improv::new();
        im.state = State::Provisioning;
        // No reason: the 1-byte value every Improv client knows.
        im.provisioning_result(false, &[]);
        assert_eq!(im.error_state().as_slice(), &[0x03]);
        // A rejected password: still "unable to connect" in byte 0, the reason in byte 1.
        im.provisioning_result_detail(false, join_failure::PASSWORD_REJECTED, &[]);
        assert_eq!(im.state, State::Authorized);
        assert_eq!(im.error_state().as_slice(), &[0x03, 0x02]);
        im.provisioning_result_detail(false, join_failure::NOT_FOUND, &[]);
        assert_eq!(im.error_state().as_slice(), &[0x03, 0x01]);
        // The next SendWifi clears both bytes.
        let mut data: Buf<64> = Buf::new();
        data.extend(&[3]).unwrap();
        data.extend(b"net").unwrap();
        data.extend(&[0]).unwrap();
        let pkt = rpc(Command::SendWifi as u8, data.as_slice());
        assert!(matches!(im.on_rpc(pkt.as_slice()), Action::Provision(_)));
        assert_eq!(im.error_state().as_slice(), &[0x00]);
        // Success never carries a reason.
        im.refuse();
        assert_eq!(im.error_state().as_slice(), &[0x04]);
        im.provisioning_result_detail(true, join_failure::PASSWORD_REJECTED, &["http://x/"]);
        assert_eq!(im.error_state().as_slice(), &[0x00]);
    }

    #[test]
    fn init_in_place_matches_empty() {
        // Garbage-filled storage, initialized in place, then reset: behaves like new().
        let mut slot = core::mem::MaybeUninit::<ImprovService>::uninit();
        unsafe {
            core::ptr::write_bytes(slot.as_mut_ptr() as *mut u8, 0xa5, core::mem::size_of::<ImprovService>());
            ImprovService::init_in_place(slot.as_mut_ptr());
        }
        let svc = unsafe { slot.assume_init_mut() };
        assert_eq!(svc.improv.state, State::Authorized);
        assert_eq!(svc.improv.error, ErrorState::None);
        assert_eq!(svc.db.value_of(1), None); // empty table
        svc.reset();
        let fresh = ImprovService::new();
        for h in 0..40u16 {
            assert_eq!(svc.db.value_of(h), fresh.db.value_of(h), "handle {h}");
        }
        assert_eq!(svc.h_rpc_cmd, fresh.h_rpc_cmd);
        assert_eq!(svc.h_player_tx, fresh.h_player_tx);
    }

    #[test]
    fn player_service_has_the_credit_characteristic() {
        // The GATT table (GattDb<32>) must still fit every attribute: a full table
        // silently drops the tail, and the app would fall back to the slow transport.
        let svc = ImprovService::new();
        let (rx, tx, cr) = (svc.player_rx_handle(), svc.player_tx_handle(), svc.player_credit_handle());
        assert!(rx != 0 && tx > rx && cr > tx, "{rx} {tx} {cr}");
        assert_eq!(svc.db.value_of(cr), Some(&[0u8; 8][..]));
    }

    #[test]
    fn service_exposes_the_reason_byte() {
        let mut svc = ImprovService::new();
        svc.finish_provisioning_detail(false, join_failure::PASSWORD_REJECTED, &[]);
        assert_eq!(svc.improv.error_state().as_slice(), &[0x03, 0x02]);
    }

    #[test]
    fn failed_provision_reverts_with_error() {
        let mut im = Improv::new();
        im.state = State::Provisioning;
        im.provisioning_result(false, &[]);
        assert_eq!(im.state, State::Authorized);
        assert_eq!(im.error, ErrorState::UnableToConnect);
    }

    #[test]
    fn improv_service_is_discoverable() {
        use crate::gatt::GATT_RSP_MAX;
        let mut svc = ImprovService::new();
        // Negotiate a large MTU so one response can hold all elements.
        let mut out: Buf<GATT_RSP_MAX> = Buf::new();
        svc.db.handle_att(0x02, &[0xff, 0x00], &mut out); // Exchange MTU

        // Walk primary services (Read By Group Type) across re-queries: the standard
        // GATT service (0x1801) is first (16-bit UUID, own response), then the Improv
        // service (128-bit). Confirm the Improv 128-bit UUID is discoverable.
        let mut found_improv = false;
        let mut start = 1u16;
        for _ in 0..4 {
            let p = [start.to_le_bytes()[0], start.to_le_bytes()[1], 0xff, 0xff, 0x00, 0x28];
            let n = svc.db.handle_att(0x10, &p, &mut out);
            if n == 0 || out.as_slice()[0] != 0x11 {
                break; // error / no more services
            }
            let s = out.as_slice();
            let elem = s[1] as usize;
            let mut off = 2;
            while off + elem <= s.len() {
                let end = u16::from_le_bytes([s[off + 2], s[off + 3]]);
                if elem == 20 && s[off + 4..off + 20] == IMPROV_SVC_UUID {
                    found_improv = true;
                }
                start = end + 1;
                off += elem;
            }
        }
        assert!(found_improv, "Improv 128-bit service not discoverable");

        // All 128-bit characteristics are discoverable (Read By Type, large MTU):
        // the 5 Improv chars + the 2 player-transport chars (RX/TX).
        let mut chars: Buf<GATT_RSP_MAX> = Buf::new();
        let mut cstart = 1u16;
        let mut char_count = 0;
        for _ in 0..8 {
            let cp = [cstart.to_le_bytes()[0], cstart.to_le_bytes()[1], 0xff, 0xff, 0x03, 0x28];
            let n = svc.db.handle_att(0x08, &cp, &mut chars);
            if n == 0 || chars.as_slice()[0] != 0x09 {
                break;
            }
            let s = chars.as_slice();
            let elem = s[1] as usize;
            let mut off = 2;
            while off + elem <= s.len() {
                if elem >= 5 && s[off + 5..off + elem] == IMPROV_CHAR_RPC_RESULT[..elem - 5] {
                    // the RPC-result char (…8004) that Bleak couldn't find
                }
                let h = u16::from_le_bytes([s[off], s[off + 1]]);
                cstart = h + 1;
                if elem == 21 {
                    char_count += 1; // a 128-bit (Improv) characteristic
                }
                off += elem;
            }
        }
        assert_eq!(char_count, 8, "5 Improv + 3 player-transport characteristics discoverable");
    }

    #[test]
    fn gap_device_name_readable_and_updatable() {
        use crate::gatt::GATT_RSP_MAX;
        let mut svc = ImprovService::new();
        let h = svc.device_name_handle();
        assert_ne!(h, 0, "GAP device-name handle assigned");
        let mut out: Buf<GATT_RSP_MAX> = Buf::new();
        // Negotiate a large MTU so the full name fits in one read response.
        svc.db.handle_att(0x02, &[0xff, 0x00], &mut out);
        // Default name is readable before the firmware sets one.
        svc.db.handle_att(0x0a /*READ_REQ*/, &h.to_le_bytes(), &mut out);
        assert_eq!(out.as_slice()[0], 0x0b /*READ_RSP*/);
        assert_eq!(&out.as_slice()[1..], DEFAULT_DEVICE_NAME);
        // After set_device_name the live name reads back over GATT.
        svc.set_device_name(b"HITL Test 96804");
        svc.db.handle_att(0x0a, &h.to_le_bytes(), &mut out);
        assert_eq!(&out.as_slice()[1..], b"HITL Test 96804");
        // An empty name is ignored (keeps the previous value).
        svc.set_device_name(b"");
        svc.db.handle_att(0x0a, &h.to_le_bytes(), &mut out);
        assert_eq!(&out.as_slice()[1..], b"HITL Test 96804");
        // The GAP service (0x1800) is discoverable as a primary service.
        let params = [0x01, 0x00, 0xff, 0xff, 0x00, 0x28];
        svc.db.handle_att(0x10 /*READ_BY_GROUP_TYPE*/, &params, &mut out);
        let s = out.as_slice();
        assert_eq!(s[0], 0x11 /*READ_BY_GROUP_TYPE_RSP*/);
        // First 16-bit primary service is GAP (0x1800).
        assert_eq!(u16::from_le_bytes([s[6], s[7]]), 0x1800);
    }

    #[test]
    fn player_service_handles_are_assigned_and_distinct() {
        let svc = ImprovService::new();
        let rx = svc.player_rx_handle();
        let tx = svc.player_tx_handle();
        assert_ne!(rx, 0, "player RX handle assigned");
        assert_ne!(tx, 0, "player TX handle assigned");
        assert_ne!(rx, tx);
        // The player chars live after the Improv ones (added later).
        assert!(rx > svc.rpc_result_handle());
        assert!(tx > rx);
    }

    #[test]
    fn service_routes_rpc_write_to_state_machine() {
        use crate::gatt::GATT_RSP_MAX;
        let mut svc = ImprovService::new();
        let rpc_cmd_h = svc.h_rpc_cmd;
        // Build an ATT Write to the RPC-command handle with a SendWifi RPC.
        let mut data: Buf<64> = Buf::new();
        data.extend(&[2]).unwrap();
        data.extend(b"ap").unwrap();
        data.extend(&[3]).unwrap();
        data.extend(b"pwd").unwrap();
        let pkt = rpc(Command::SendWifi as u8, data.as_slice());
        let mut params: Buf<128> = Buf::new();
        params.extend(&rpc_cmd_h.to_le_bytes()).unwrap();
        params.extend(pkt.as_slice()).unwrap();

        let mut out: Buf<GATT_RSP_MAX> = Buf::new();
        let outcome = svc.handle_att(0x12 /*WRITE_REQ*/, params.as_slice(), &mut out);
        // Provisioning action surfaced with the parsed credentials.
        match outcome.action {
            Action::Provision(c) => {
                assert_eq!(c.ssid.as_slice(), b"ap");
                assert_eq!(c.pass.as_slice(), b"pwd");
            }
            _ => panic!("expected Provision"),
        }
        assert_eq!(svc.improv.state, State::Provisioning);
        // The write must NOT notify the (still-empty) RPC-result characteristic — an empty
        // notification makes the provisioner complete early with no redirect URL. Only
        // current-state + error are notified here; the result is notified by
        // finish_provisioning once it holds the URL.
        assert_eq!(outcome.notify[0], svc.h_current);
        assert_eq!(outcome.notify[1], svc.h_error);
        assert_eq!(outcome.notify[2], 0, "empty rpc-result must not be notified on the write");
        // Current-state characteristic now reads "provisioning" via a GATT read.
        let mut rd: Buf<GATT_RSP_MAX> = Buf::new();
        svc.db.handle_att(0x0a /*READ_REQ*/, &svc.h_current.to_le_bytes(), &mut rd);
        assert_eq!(rd.as_slice()[1], State::Provisioning as u8);

        // Complete provisioning; result characteristic + state update.
        svc.finish_provisioning(true, &["http://host"]);
        let mut ntf: Buf<GATT_RSP_MAX> = Buf::new();
        assert!(svc.db.notification(svc.rpc_result_handle(), &mut ntf) > 0);
        svc.db.handle_att(0x0a, &svc.h_current.to_le_bytes(), &mut rd);
        assert_eq!(rd.as_slice()[1], State::Provisioned as u8);
    }
}
