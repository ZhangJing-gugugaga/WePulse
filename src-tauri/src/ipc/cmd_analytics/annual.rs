//! 月度联系与朋友圈统计仅用于桌面年报，沿用本次私聊分析的会话范围。
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Month {
    month: u32,
    name: String,
    messages: u64,
    first_id: i64,
}

#[derive(Serialize)]
pub(super) struct Review {
    months: Vec<Month>,
    posts: u64,
    likes: u64,
    comments: u64,
}

pub(super) struct Year {
    counts: BTreeMap<u32, HashMap<String, (u64, i64)>>,
}

impl Year {
    pub fn new(query: &AnalyticsQuery) -> AppResult<Self> {
        let year = query
            .from
            .as_deref()
            .and_then(|date| date.strip_suffix("-01-01"))
            .ok_or_else(|| invalid("请选择完整的自然年。"))?;
        if query.to.as_deref() != Some(&format!("{year}-12-31"))
            || !matches!(query.scope, Scope::Private | Scope::Footprint)
        {
            return Err(invalid("请选择年度报告或双人报告的会话和年份。"));
        }
        Ok(Self {
            counts: BTreeMap::new(),
        })
    }

    pub fn observe(&mut self, month: u32, id: &str, message: i64) {
        let people = self.counts.entry(month).or_default();
        if let Some((count, _)) = people.get_mut(id) {
            *count += 1;
        } else {
            people.insert(id.to_owned(), (1, message));
        }
    }

    pub fn finish(
        self,
        conn: &Connection,
        account: &str,
        start: &str,
        end: &str,
        people: &HashMap<String, Contact>,
    ) -> AppResult<Review> {
        let mut months = Vec::new();
        for (month, counts) in self.counts {
            // 并列时使用固定次序，复核导出签名时不受哈希表迭代顺序影响。
            if let Some((id, (messages, first_id))) = counts
                .into_iter()
                .max_by(|(a, (left, _)), (b, (right, _))| {
                    left.cmp(right).then_with(|| b.cmp(a))
                })
            {
                months.push(Month {
                    month,
                    name: people[&id].name.clone(),
                    messages,
                    first_id,
                });
            }
        }
        let mut review = Review {
            months,
            posts: 0,
            likes: 0,
            comments: 0,
        };
        if review.months.is_empty() {
            return Ok(review);
        }
        let stamp = |date| {
            util::parse_iso_utc(date)
                .map(|t| t.timestamp())
                .ok_or_else(|| invalid("年报时间无效。"))
        };
        // 不按昵称匹配，旧档案中作者和标识相同时也无法证明有独立的来源账号。
        let mut stmt = conn.prepare(
            "SELECT username, COUNT(*), SUM(json_array_length(record,'$.likes')),
                SUM(json_array_length(record,'$.comments'))
             FROM library_archive WHERE account_id=?1 AND section='moments'
                AND stamp>=?2 AND stamp<?3 AND username<>author
                AND COALESCE(json_extract(record,'$.usernameFromName'),0)=0
             GROUP BY username",
        )?;
        let mut rows = stmt.query(rusqlite::params![account, stamp(start)?, stamp(end)?])?;
        while let Some(row) = rows.next()? {
            let user = row.get_ref(0)?.as_str().unwrap_or("");
            if !people.get(user).is_some_and(|person| !person.is_group) {
                continue;
            }
            review.posts += row.get::<_, u64>(1)?;
            review.likes += row.get::<_, Option<u64>>(2)?.unwrap_or(0);
            review.comments += row.get::<_, Option<u64>>(3)?.unwrap_or(0);
        }
        Ok(review)
    }
}
