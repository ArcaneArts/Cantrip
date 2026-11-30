use super::{Failure, output::Output};
use crate::{Error, MAX_RESPONSE_BYTES};
use axum::body::{Body, BodyDataStream, Bytes};
use futures_util::{StreamExt, stream::unfold};
use serde_json::Value;
use std::{collections::VecDeque, io};

pub(super) fn translate(body: Body, model: String) -> Body {
    let stream = Relay {
        source: Reader {
            source: body.into_data_stream(),
            pending: Vec::new(),
            data: Vec::new(),
        },
        output: Some(Output::new(model)),
        outgoing: VecDeque::new(),
    };
    Body::from_stream(unfold(stream, |mut relay| async move {
        while relay.outgoing.is_empty() && relay.output.is_some() {
            if let Err(error) = relay.advance().await {
                relay.output.take();
                relay.outgoing.push_back(frame(Failure::from(error).body()));
            }
        }
        relay
            .outgoing
            .pop_front()
            .map(|item| (Ok::<_, io::Error>(item), relay))
    }))
}

struct Relay {
    source: Reader,
    output: Option<Output>,
    outgoing: VecDeque<Bytes>,
}

impl Relay {
    async fn advance(&mut self) -> Result<(), Error> {
        let payload = self.source.next().await?;
        let events = match payload.as_deref() {
            None | Some(b"[DONE]") => self.output.take().unwrap().finish(true)?.1,
            Some(data) => {
                let input: Value = serde_json::from_slice(data).map_err(|_| Error::upstream())?;
                self.output.as_mut().unwrap().read(&input, true)?
            }
        };
        self.outgoing.extend(events.into_iter().map(frame));
        Ok(())
    }
}

fn frame(event: Value) -> Bytes {
    let kind = event["type"].as_str().unwrap_or("error");
    Bytes::from(format!("event: {kind}\ndata: {event}\n\n"))
}

struct Reader {
    source: BodyDataStream,
    pending: Vec<u8>,
    data: Vec<u8>,
}

impl Reader {
    async fn next(&mut self) -> Result<Option<Vec<u8>>, Error> {
        loop {
            if let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
                let (line, _) = self.pending.split_at(end);
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if let Some(data) = line.strip_prefix(b"data:") {
                    let data = data.strip_prefix(b" ").unwrap_or(data);
                    if !self.data.is_empty() {
                        self.data.push(b'\n');
                    }
                    self.data.extend_from_slice(data);
                }
                let end_of_frame = line.is_empty() && !self.data.is_empty();
                self.pending.drain(..=end);
                if end_of_frame {
                    return Ok(Some(std::mem::take(&mut self.data)));
                }
                continue;
            }
            let Some(bytes) = self.source.next().await else {
                return if self.pending.is_empty() && self.data.is_empty() {
                    Ok(None)
                } else {
                    Err(Error::upstream())
                };
            };
            let bytes = bytes.map_err(|_| Error::upstream())?;
            if self.pending.len() + self.data.len() + bytes.len() > MAX_RESPONSE_BYTES {
                return Err(Error::upstream());
            }
            self.pending.extend_from_slice(&bytes);
        }
    }
}
