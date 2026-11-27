//! Binary screencast frame codec.
//!
//! Layout: `[u32 BE header length N][N bytes JSON FrameHeader][JPEG bytes]`.
//! The host only parses the header; the full message is forwarded to the UI as-is.

use crate::FrameHeader;

/// Upper bound on header size, to reject garbage quickly.
pub const MAX_HEADER_BYTES: usize = 64 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("frame too short ({0} bytes)")]
    TooShort(usize),
    #[error("invalid frame header length {0}")]
    BadHeaderLength(usize),
    #[error("invalid frame header JSON: {0}")]
    BadHeader(#[from] serde_json::Error),
}

/// Parse the header of a frame message. Returns the header and the image byte offset.
pub fn decode_header(data: &[u8]) -> Result<(FrameHeader, usize), FrameError> {
    let len_bytes: [u8; 4] = data
        .get(..4)
        .and_then(|b| b.try_into().ok())
        .ok_or(FrameError::TooShort(data.len()))?;
    let len = u32::from_be_bytes(len_bytes) as usize;
    let end = 4usize.saturating_add(len);
    if len > MAX_HEADER_BYTES || end > data.len() {
        return Err(FrameError::BadHeaderLength(len));
    }
    let header = serde_json::from_slice(&data[4..end])?;
    Ok((header, end))
}

/// Encode a frame message (used by tests and tooling; the sidecar encodes in TS).
pub fn encode(header: &FrameHeader, image: &[u8]) -> Result<Vec<u8>, FrameError> {
    let json = serde_json::to_vec(header)?;
    let len = u32::try_from(json.len()).map_err(|_| FrameError::BadHeaderLength(json.len()))?;
    let mut out = Vec::with_capacity(4 + json.len() + image.len());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(image);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ScreencastMode;

    fn header() -> FrameHeader {
        FrameHeader {
            stream_id: "st1".into(),
            session_id: "s1".into(),
            seq: 7,
            timestamp: 1.0,
            mode: ScreencastMode::Cdp,
            device_width: 1280.0,
            device_height: 720.0,
            page_scale_factor: 1.0,
            offset_top: 0.0,
            scroll_offset_x: 0.0,
            scroll_offset_y: 0.0,
        }
    }

    #[test]
    fn round_trip() {
        let msg = encode(&header(), &[0xff, 0xd8, 0xff]).unwrap();
        let (h, off) = decode_header(&msg).unwrap();
        assert_eq!(h.seq, 7);
        assert_eq!(h.stream_id, "st1");
        assert_eq!(&msg[off..], &[0xff, 0xd8, 0xff]);
    }

    #[test]
    fn rejects_short_and_bad_lengths() {
        assert!(matches!(decode_header(&[0, 0]), Err(FrameError::TooShort(2))));
        assert!(matches!(decode_header(&[0, 0, 0, 50, b'{']), Err(FrameError::BadHeaderLength(50))));
        assert!(matches!(decode_header(&[0, 0, 0, 1, b'{']), Err(FrameError::BadHeader(_))));
    }
}
