use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LimitKind {
    Requests,
    Tokens,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateLimit {
    pub kind: LimitKind,
    pub limit: u64,
    pub remaining: u64,
    pub reset_at_ms: i64,
}

impl RateLimit {
    pub fn remaining_basis_points(&self) -> Option<u64> {
        if self.limit == 0 || self.remaining > self.limit {
            return None;
        }
        Some((u128::from(self.remaining) * 10_000 / u128::from(self.limit)) as u64)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountHealth {
    pub observed_at_ms: i64,
    pub retry_after_ms: Option<i64>,
    pub rate_limits: Vec<RateLimit>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub health: Option<AccountHealth>,
    pub usage: Option<serde_json::Value>,
    pub completed: bool,
}

impl AccountHealth {
    pub fn current_limits(&self, now_ms: i64) -> impl Iterator<Item = &RateLimit> {
        self.rate_limits.iter().filter(move |limit| {
            self.observed_at_ms <= now_ms
                && now_ms.saturating_sub(self.observed_at_ms) <= 5 * 60_000
                && limit.reset_at_ms > now_ms
        })
    }
}
