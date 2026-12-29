//! The Bluetooth "busy" answer (netstack ble::PLAYER_BUSY_REPLY): what a phone gets for a request the
//! lamp had no room to receive (#2225, D-962). It must decode as error{busy}, the code the
//! app retries on, and be byte-for-byte what the encoder would make.

use ledmapper_pb::ledmapper_::v1_ as pb;
use ledmapper_netstack::ble::PLAYER_BUSY_REPLY as BUSY_REPLY;
use micropb::{MessageDecode, MessageEncode, PbEncoder};

#[test]
fn busy_reply_is_error_busy_and_needs_no_memory() {
    let mut reply = pb::ServerMessage::default();
    reply.decode_from_bytes(BUSY_REPLY).expect("decodes");
    match reply.r#msg {
        Some(pb::ServerMessage_::Msg::Error(ref e)) => {
            assert_eq!(e.r#code.as_str(), "busy");
            assert_eq!(e.r#message.as_str(), "short of memory for a moment, try again");
        }
        ref other => panic!("not an error reply: {other:?}"),
    }
    let mut enc = PbEncoder::new(micropb::heapless::Vec::<u8, 256>::new());
    reply.encode(&mut enc).unwrap();
    assert_eq!(enc.into_writer().as_slice(), BUSY_REPLY);
}
