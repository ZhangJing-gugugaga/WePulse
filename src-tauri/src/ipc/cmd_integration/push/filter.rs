use super::*;
use crate::ipc::cmd_preferences;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    tag = "mode",
    content = "groups",
    deny_unknown_fields
)]
pub enum Filter {
    #[default]
    All,
    Only(BTreeSet<String>),
    Except(BTreeSet<String>),
}

impl Filter {
    pub(super) fn allows(&self, id: &str) -> bool {
        match self {
            Self::All => true,
            Self::Only(set) => set.contains(id),
            Self::Except(set) => !set.contains(id),
        }
    }

    fn restrict(&mut self, state: &AppState, account: &str) -> AppResult<bool> {
        let groups = match self {
            Self::All => return Ok(false),
            Self::Only(set) | Self::Except(set) => set,
        };
        let allowed: BTreeSet<_> = group_repo::selected_for(&state.db, account)?
            .into_iter()
            .map(|g| g.id)
            .collect();
        let count = groups.len();
        groups.retain(|id| allowed.contains(id));
        Ok(count != groups.len())
    }

    pub(in crate::ipc::cmd_integration) fn load(
        state: &AppState,
        account: &str,
    ) -> AppResult<Self> {
        let key = format!("push.filter.{}", cmd_preferences::token(account));
        let Some(raw) = settings_repo::get(&state.db, &key)? else {
            return Ok(Self::All);
        };
        let mut filter: Self = serde_json::from_str(&raw)?;
        filter.restrict(state, account)?;
        Ok(filter)
    }

    pub(in crate::ipc::cmd_integration) fn save(
        &mut self,
        state: &AppState,
        current: Option<&str>,
        service: Option<&Service>,
    ) -> AppResult<()> {
        let account = state.account();
        let profile = cmd_preferences::token(&account);
        if account.is_empty()
            || current != Some(profile.as_str())
            || self.restrict(state, &account)?
            || service.is_some_and(|s| s.account != account)
        {
            return Err(invalid("账号或可用会话已变化，请重新打开订阅范围"));
        }
        let mut guard = service
            .map(|s| s.filter.lock())
            .transpose()
            .map_err(|_| invalid("订阅状态不可用"))?;
        settings_repo::set(
            &state.db,
            &format!("push.filter.{profile}"),
            &serde_json::to_string(self)?,
        )?;
        if let Some(active) = guard.as_mut() {
            if active.as_ref() != self {
                **active = Arc::new(self.clone());
            }
        }
        Ok(())
    }
}
