use cantrip_inference_api::{AccountHealth, LimitKind, RateLimit};
use reqwest::{Response, StatusCode, header::HeaderMap};

pub(super) fn observe(response: &Response) -> Option<AccountHealth> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let headers = response.headers();
    let rate_limits = [
        (LimitKind::Requests, "requests"),
        (LimitKind::Tokens, "tokens"),
    ]
    .into_iter()
    .filter_map(|(kind, units)| {
        let limit = value(headers, &format!("x-ratelimit-limit-{units}"))?
            .parse()
            .ok()?;
        let remaining = value(headers, &format!("x-ratelimit-remaining-{units}"))?
            .parse()
            .ok()?;
        let reset_ms = duration_ms(value(headers, &format!("x-ratelimit-reset-{units}"))?)?;
        Some(RateLimit {
            kind,
            limit,
            remaining,
            reset_at_ms: now_ms + reset_ms,
        })
    })
    .collect::<Vec<_>>();
    let pause = match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Some(now_ms + 60_000),
        StatusCode::TOO_MANY_REQUESTS => {
            let retry_ms = value(headers, "retry-after")
                .and_then(|value| value.parse::<i64>().ok())
                .map(|seconds| seconds.clamp(1, 86_400) * 1000);
            let reset = rate_limits
                .iter()
                .filter(|limit| limit.remaining == 0)
                .map(|limit| limit.reset_at_ms)
                .max();
            Some(
                retry_ms
                    .map(|delay| now_ms + delay)
                    .or(reset)
                    .unwrap_or(now_ms + 30_000),
            )
        }
        _ => None,
    };
    (pause.is_some() || !rate_limits.is_empty()).then_some(AccountHealth {
        observed_at_ms: now_ms,
        retry_after_ms: pause,
        rate_limits,
    })
}

fn value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

fn duration_ms(mut input: &str) -> Option<i64> {
    let mut milliseconds = 0.0;
    while !input.is_empty() {
        let split = input.find(|value: char| !value.is_ascii_digit() && value != '.')?;
        let (number, suffix) = input.split_at(split);
        let amount = number.parse::<f64>().ok()?;
        let (multiplier, rest) = [
            ("ms", 1.0),
            ("h", 3_600_000.0),
            ("m", 60_000.0),
            ("s", 1000.0),
        ]
        .into_iter()
        .find_map(|(unit, multiplier)| suffix.strip_prefix(unit).map(|rest| (multiplier, rest)))?;
        milliseconds += amount * multiplier;
        input = rest;
    }
    (milliseconds.is_finite() && milliseconds > 0.0 && milliseconds <= 604_800_000.0)
        .then_some(milliseconds.ceil() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_openai_reset_windows() {
        assert_eq!(duration_ms("1m2.5s"), Some(62_500));
        assert_eq!(duration_ms("4ms"), Some(4));
        assert_eq!(duration_ms("unavailable"), None);
        assert_eq!(duration_ms("1s2"), None);
    }
}
