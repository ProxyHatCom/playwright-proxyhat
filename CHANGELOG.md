# Changelog

All notable changes to this project are documented here.

## 0.2.0 - 2026-12-16

Minor bump: behaviour changes (a city without a region, or with region `any`, now errors).


- Region `any` / empty is treated as missing when `city` is set (the gateway drops `any`, which would emit a bare `-city-`)
- README: use a real region+city pair (`california` / `los_angeles`), country count 195+, deep link to the docs, new "Parallel use" section (one sid per worker)
- `city` without `region` now throws a clear error
- Sub-user auto-pick only chooses `lifecycle_status: active`, non-provisioning, non-suspended sub-users; `traffic_limit` only caps when `is_traffic_limited` is set (limit 0 on a limited sub-user = no traffic)
- Upper-bound the upstream peer range(s): `playwright >=1.30 <2` (verified against the current latest majors)
- Add AGENTS.md; compat workflow keeps itself enabled (re-enabled on every weekly run) so GitHub's 60-day inactivity auto-disable no longer silences it
