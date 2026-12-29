//! 按本地月查询消息数量与首条位置。只读时间和编号，定位时再由 page 核对范围。
use super::{ensure_access, invalid, AppError, AppResult, AppState, Db, ErrCode, HISTORY_SCOPE};
use crate::util::{compose_local, local_date_of, to_utc_string};
use chrono::{Months, NaiveDate};
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Day {
    pub(super) count: usize,
    pub(super) first: i64,
}

#[derive(Serialize)]
pub struct Calendar {
    pub(super) days: BTreeMap<String, Day>,
    pub(super) earlier: Option<String>,
    pub(super) later: Option<String>,
}

#[tauri::command(async)]
pub fn library_calendar(
    state: tauri::State<'_, AppState>,
    group_id: String,
    month: String,
) -> AppResult<Calendar> {
    ensure_access(&state)?;
    let account = state.account();
    let result = read(&state.db, &account, &group_id, &month)?;
    ensure_access(&state)?;
    if state.account() != account {
        return Err(AppError::new(ErrCode::Cancelled));
    }
    Ok(result)
}

pub(super) fn read(db: &Db, account: &str, group: &str, month: &str) -> AppResult<Calendar> {
    let start = NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d")
        .ok()
        .filter(|d| d.format("%Y-%m").to_string() == month && month.len() == 7)
        .ok_or_else(invalid)?;
    let end = start
        .checked_add_months(Months::new(1))
        .ok_or_else(invalid)?;
    let bound = |day: NaiveDate| {
        compose_local(day, None)
            .map(|local| to_utc_string(&local))
            .ok_or_else(invalid)
    };
    let (from, to) = (bound(start)?, bound(end)?);
    db.with(|conn| {
        let scope = format!("{HISTORY_SCOPE} AND group_id=?2 AND withdraw_at IS NULL");
        let neighbor = |predicate: &str, boundary: &str| -> AppResult<Option<String>> {
            let sql = format!(
                "SELECT sent_at_utc FROM msg WHERE {scope} AND sent_at_utc {predicate} LIMIT 1"
            );
            let stamp = conn
                .query_row(&sql, (account, group, boundary), |r| r.get::<_, String>(0))
                .optional()?;
            Ok(stamp
                .as_deref()
                .and_then(local_date_of)
                .map(|d| d.format("%Y-%m").to_string()))
        };
        let earlier = neighbor("<?3 ORDER BY sent_at_utc DESC", &from)?;
        let later = neighbor(">=?3 ORDER BY sent_at_utc", &to)?;
        let sql = format!(
            "SELECT date(sent_at_utc,'localtime'),id FROM msg WHERE {scope}
            AND sent_at_utc>=?3 AND sent_at_utc<?4 ORDER BY sent_at_utc,id"
        );
        let mut statement = conn.prepare(&sql)?;
        let mut rows = statement.query((account, group, from, to))?;
        let mut days = BTreeMap::new();
        while let Some(row) = rows.next()? {
            if let Some(day) = row.get::<_, Option<String>>(0)? {
                days.entry(day)
                    .or_insert(Day {
                        count: 0,
                        first: row.get(1)?,
                    })
                    .count += 1;
            }
        }
        Ok(Calendar {
            days,
            earlier,
            later,
        })
    })
}
